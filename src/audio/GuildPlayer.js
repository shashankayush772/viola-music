const { getGuildSettings, updateGuildSettings } = require('../db/database');
const { getAutoplayTrack, normalizeTitle, resolveEncodedTrack } = require('./Resolver');
const { buildLavalinkFilters } = require('./AudioEngine');
const { lavalinkManager } = require('./LavalinkManager');
const { updateVoiceStatus, clearVoiceStatus } = require('../services/VoiceStatusService');
const { FILTERS } = require('../config/constants');

const MAX_HISTORY = 20;

class GuildPlayer {
  constructor(client, guildId) {
    this.client = client;
    this.guildId = guildId;

    const settings = getGuildSettings(guildId);
    this.volume = settings.defaultVolume ?? 100;
    this.quality = settings.quality || 'hifi';
    this.autoplay = Boolean(settings.autoplay);
    this.stay247 = Boolean(settings.stay247);

    this.voiceChannelId = null;
    this.textChannelId = null;
    this.connected = false;

    this.queue = [];
    this.history = [];
    this.current = null;
    this.loop = 'off'; // 'off' | 'track' | 'queue'

    // Active audio DSP state (default to flagship Hi-Fi Crystal when guild quality is hifi)
    this.filterId = this.quality === 'hifi' ? 'hifi' : 'off';
    this.speed = 1.0;
    this.pitch = 1.0;
    this.bassGain = 0;

    // Live position tracking from Lavalink playerUpdate
    this.positionMs = 0;
    this.positionUpdatedAt = 0;
    this.paused = false;

    this.idleLeaveTimer = null;
    this.sleepTimer = null;
    this.sleepEndsAt = null;
    this.fallbackRetriedForId = null;

    this.nowPlayingMessage = null;
    this.liveLyricsStop = null;
    this.onNowPlayingRender = null;
    this.onControlCenterSync = null;
    this._voiceBoundSessionKey = null;
    this._recoveryPromise = null;
    this._recoveryTimestamps = [];
    this._recoveringVoice = false;
    this._disconnectFailoverTimer = null;
  }

  clearDisconnectFailoverTimer() {
    if (this._disconnectFailoverTimer) {
      clearTimeout(this._disconnectFailoverTimer);
      this._disconnectFailoverTimer = null;
    }
  }

  _stopLiveLyrics() {
    if (this.liveLyricsStop) {
      try {
        this.liveLyricsStop();
      } catch {
        // ignore
      }
      this.liveLyricsStop = null;
    }
  }

  getElapsedMs() {
    if (!this.current) return 0;
    if (this.current.isLive) return 0;
    if (this.paused || !this.positionUpdatedAt) return this.positionMs;
    const rate = this.getEffectivePlaybackRate();
    return Math.max(0, this.positionMs + (Date.now() - this.positionUpdatedAt) * rate);
  }

  getEffectivePlaybackRate() {
    const presetSpeed = FILTERS[this.filterId]?.lavalink?.timescale?.speed || 1.0;
    return (this.speed || 1.0) * presetSpeed;
  }

  _getNode() {
    const node = lavalinkManager.getNodeForGuild(this.guildId);
    if (!node) {
      throw new Error('No Lavalink audio node is currently connected. Retrying automatically...');
    }
    return node;
  }

  _isRecoverableNodeError(err) {
    if (!err) return false;
    if (err.isSessionNotFound || err.isNodeNotReady) return true;
    if (err.status && err.status >= 500) return true;
    if (/session not found|is not ready/i.test(err.message || '')) return true;
    if (err.name === 'TimeoutError' || err.name === 'AbortError' || err.code === 'ECONNRESET') {
      return true;
    }
    return false;
  }

  _buildVoicePayload() {
    const voiceData = lavalinkManager.voiceStates.get(this.guildId);
    if (!voiceData?.sessionId || !voiceData?.token || !voiceData?.endpoint) return null;
    return {
      token: voiceData.token,
      endpoint: voiceData.endpoint,
      sessionId: voiceData.sessionId,
      channelId: voiceData.channelId || this.voiceChannelId,
    };
  }

  async _updatePlayer(body, { ensureVoice = false, maxAttempts = 3 } = {}) {
    let node = await lavalinkManager.ensureNodeForGuild(this.guildId, 5000);
    if (!node) {
      throw new Error('No Lavalink audio node is currently connected. Retrying automatically...');
    }

    const triedNodes = new Set();
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      let payload = body;
      const sessionKey = `${node.name}:${node.sessionId}`;
      const needsVoice =
        !payload.voice &&
        (attempt > 1 || ensureVoice || this._voiceBoundSessionKey !== sessionKey);
      if (needsVoice) {
        const voice = this._buildVoicePayload();
        if (voice) {
          payload = { ...payload, voice };
        }
      }

      try {
        const result = await node.updatePlayer(this.guildId, payload);
        if (payload.voice) {
          this._voiceBoundSessionKey = sessionKey;
        }
        return result;
      } catch (err) {
        if (attempt >= maxAttempts || !this._isRecoverableNodeError(err)) {
          throw err;
        }
        const nextNode = await lavalinkManager.recoverGuildNode(
          this.guildId,
          node,
          triedNodes,
          5000
        );
        if (!nextNode) throw err;
        node = nextNode;
      }
    }
  }

  async connect(voiceChannel, textChannelId = null) {
    if (textChannelId) this.textChannelId = textChannelId;

    const guild = voiceChannel.guild;
    const node = await lavalinkManager.ensureNodeForGuild(this.guildId, 5000);
    if (!node) {
      throw new Error('No Lavalink audio node is currently connected. Retrying automatically...');
    }

    if (this.connected && this.voiceChannelId === voiceChannel.id) {
      const existingVoice = lavalinkManager.voiceStates.get(this.guildId);
      if (existingVoice?.sessionId && existingVoice?.token && existingVoice?.endpoint) {
        const currentKey = `${node.name}:${node.sessionId}`;
        if (this._voiceBoundSessionKey === currentKey) {
          return existingVoice;
        }
        await this._updatePlayer({
          voice: {
            token: existingVoice.token,
            endpoint: existingVoice.endpoint,
            sessionId: existingVoice.sessionId,
            channelId: existingVoice.channelId || voiceChannel.id,
          },
        });
        return existingVoice;
      }
    }

    this.voiceChannelId = voiceChannel.id;

    // Join Discord VC via Gateway Opcode 4
    guild.shard.send({
      op: 4,
      d: {
        guild_id: guild.id,
        channel_id: voiceChannel.id,
        self_mute: false,
        self_deaf: true,
      },
    });

    const voiceData = await lavalinkManager.waitForVoiceReady(guild.id, voiceChannel.id, 12000);
    await this._updatePlayer({
      voice: {
        token: voiceData.token,
        endpoint: voiceData.endpoint,
        sessionId: voiceData.sessionId,
        channelId: voiceData.channelId,
      },
    });

    this.connected = true;
    return voiceData;
  }

  async sendVoiceUpdateToLavalink(voiceEntry) {
    if (!this.connected || !voiceEntry?.sessionId || !voiceEntry?.token || !voiceEntry?.endpoint) {
      return;
    }
    await this._updatePlayer({
      voice: {
        token: voiceEntry.token,
        endpoint: voiceEntry.endpoint,
        sessionId: voiceEntry.sessionId,
        channelId: voiceEntry.channelId || this.voiceChannelId,
      },
    }).catch(() => {});
  }

  enqueue(tracks, { insertNext = false } = {}) {
    if (insertNext) {
      this.queue.unshift(...tracks);
    } else {
      this.queue.push(...tracks);
    }
  }

  async startTrack(track, seekSeconds = 0) {
    this._clearIdleLeaveTimer();
    this.clearDisconnectFailoverTimer();
    this._stopLiveLyrics();

    const node = await lavalinkManager.ensureNodeForGuild(this.guildId, 5000);
    if (!node) {
      throw new Error('No Lavalink audio node is currently connected. Retrying automatically...');
    }
    this.current = track;
    this.paused = false;
    this.positionMs = Math.max(0, Math.round(seekSeconds * 1000));
    this.positionUpdatedAt = Date.now();
    this.fallbackRetriedForId = null;

    const encoded = await resolveEncodedTrack(track, node.name);

    const filters = buildLavalinkFilters({
      quality: this.quality,
      filterId: this.filterId,
      speed: this.speed,
      pitch: this.pitch,
      bassGain: this.bassGain,
    });

    await this._updatePlayer({
      track: { encoded },
      position: this.positionMs,
      volume: this.volume,
      paused: false,
      filters,
    });
    this.positionUpdatedAt = Date.now();

    if (!this.current || this.current.id !== track.id) return;
    await this.syncVoiceStatus();
    if (!this.current || this.current.id !== track.id) return;
    await this.refreshNowPlayingMessage(true);
    await this.onControlCenterSync?.().catch(() => {});
  }

  async handleLavalinkDispatch(node, payload) {
    if (payload.op === 'playerUpdate') {
      const state = payload.state;
      if (state) {
        this.positionMs = state.position ?? this.positionMs;
        this.positionUpdatedAt = Date.now();
        this.connected = Boolean(state.connected);
      }
      return;
    }

    if (payload.op !== 'event') return;

    switch (payload.type) {
      case 'TrackStartEvent': {
        this.positionUpdatedAt = Date.now();
        break;
      }
      case 'TrackEndEvent': {
        const reason = payload.reason;
        if (reason === 'replaced' || reason === 'stopped' || reason === 'cleanup') {
          return;
        }
        if (reason === 'loadFailed') {
          await this._tryFallbackOrAdvance('Track stream failed on node');
          return;
        }
        await this._handleTrackFinish();
        break;
      }
      case 'TrackExceptionEvent': {
        const msg = payload.exception?.message || 'Playback exception';
        console.warn(`[Lavalink:${this.guildId}] TrackException: ${msg}`);
        await this._tryFallbackOrAdvance(msg);
        break;
      }
      case 'TrackStuckEvent': {
        console.warn(`[Lavalink:${this.guildId}] TrackStuck (${payload.thresholdMs}ms) — advancing`);
        await this._handleTrackFinish();
        break;
      }
      case 'WebSocketClosedEvent': {
        console.warn(`[Lavalink:${this.guildId}] Voice WS closed (${payload.code}: ${payload.reason})`);
        if (payload.code === 4014) {
          if (!this._recoveringVoice) {
            this.destroy(true);
          }
          break;
        }
        if (this.current && !this.paused && payload.code !== 1000) {
          const forceRejoin =
            payload.code === 4006 || payload.code === 4009 || payload.code === 4015;
          this.recoverPlayback({
            reason: `voice WS ${payload.code}`,
            forceVoiceRejoin: forceRejoin,
            preferAlternateNode: !forceRejoin,
          }).catch((err) => {
            console.warn(`[Recovery:${this.guildId}] Failed after voice WS ${payload.code}: ${err.message}`);
          });
        }
        break;
      }
      default:
        break;
    }
  }

  async recoverPlayback({
    reason = 'session recovery',
    forceVoiceRejoin = false,
    preferAlternateNode = false,
  } = {}) {
    if (this._recoveryPromise) return this._recoveryPromise;
    if (!this.current || !this.voiceChannelId) return false;

    const now = Date.now();
    this._recoveryTimestamps = this._recoveryTimestamps.filter((ts) => now - ts < 30000);
    if (this._recoveryTimestamps.length >= 3) {
      console.warn(`[Recovery:${this.guildId}] Rate limit reached (${reason}) — skipping`);
      return false;
    }
    this._recoveryTimestamps.push(now);

    this._recoveryPromise = (async () => {
      this.clearDisconnectFailoverTimer();
      const track = this.current;
      if (!track || !this.voiceChannelId) return false;

      const trackId = track.id;
      const durationMs = track.durationSec ? track.durationSec * 1000 : 0;
      const rawPosMs = this.getElapsedMs();
      const savedPositionMs = track.isLive
        ? 0
        : Math.max(
            0,
            Math.round(durationMs ? Math.min(Math.max(0, durationMs - 1000), rawPosMs) : rawPosMs)
          );
      this.positionMs = savedPositionMs;
      this.positionUpdatedAt = Date.now();

      const currentNodeName = lavalinkManager.guildNodes.get(this.guildId);
      if (preferAlternateNode) {
        const alt = lavalinkManager.getAlternativeNode(currentNodeName);
        if (alt) {
          lavalinkManager.guildNodes.set(this.guildId, alt.name);
        }
      }

      const targetNode = await lavalinkManager.ensureNodeForGuild(this.guildId, 8000);
      if (!targetNode || !this.current || this.current.id !== trackId) return false;

      const guild = this.client?.guilds?.cache?.get(this.guildId);
      const targetVcId = guild?.members?.me?.voice?.channelId || this.voiceChannelId;
      if (!targetVcId) return false;

      const voiceEntry = lavalinkManager.voiceStates.get(this.guildId);
      const hasVoiceCreds = Boolean(
        voiceEntry?.sessionId && voiceEntry?.token && voiceEntry?.endpoint
      );

      if ((forceVoiceRejoin || !hasVoiceCreds) && guild?.shard) {
        this._recoveringVoice = true;
        try {
          if (voiceEntry) {
            voiceEntry.sessionId = null;
            voiceEntry.token = null;
            voiceEntry.endpoint = null;
          }
          if (guild.members?.me?.voice?.channelId) {
            guild.shard.send({
              op: 4,
              d: { guild_id: this.guildId, channel_id: null, self_mute: false, self_deaf: false },
            });
            await new Promise((r) => setTimeout(r, 250));
          }
          if (!this.current || this.current.id !== trackId) return false;
          guild.shard.send({
            op: 4,
            d: {
              guild_id: this.guildId,
              channel_id: targetVcId,
              self_mute: false,
              self_deaf: true,
            },
          });
          await lavalinkManager.waitForVoiceReady(this.guildId, targetVcId, 10000);
        } catch (voiceErr) {
          console.warn(`[Recovery:${this.guildId}] Voice rejoin warning: ${voiceErr.message}`);
          const latest = lavalinkManager.voiceStates.get(this.guildId);
          if (!latest?.sessionId || !latest?.token || !latest?.endpoint) return false;
        } finally {
          this._recoveringVoice = false;
        }
      }

      if (!this.current || this.current.id !== trackId) return false;

      const encoded = await resolveEncodedTrack(track, targetNode.name);
      if (!this.current || this.current.id !== trackId) return false;

      const filters = buildLavalinkFilters({
        quality: this.quality,
        filterId: this.filterId,
        speed: this.speed,
        pitch: this.pitch,
        bassGain: this.bassGain,
      });

      await this._updatePlayer(
        {
          track: { encoded },
          position: savedPositionMs,
          volume: this.volume,
          paused: this.paused,
          filters,
        },
        { ensureVoice: true }
      );

      if (!this.current || this.current.id !== trackId) return false;
      this.positionMs = savedPositionMs;
      this.positionUpdatedAt = Date.now();
      this.connected = true;
      console.log(
        `🔄 Recovered playback in ${this.guildId} (${reason}) on ${targetNode.name} at ${Math.round(savedPositionMs / 1000)}s`
      );
      return true;
    })().finally(() => {
      this._recoveryPromise = null;
    });

    return this._recoveryPromise;
  }

  async _tryFallbackOrAdvance(errMsg) {
    const failedTrack = this.current;
    if (!failedTrack) return;

    // Retry once via alternate source (SoundCloud/JioSaavn) or alternate Lavalink node
    if (this.fallbackRetriedForId !== failedTrack.id) {
      this.fallbackRetriedForId = failedTrack.id;
      try {
        const currentNode = lavalinkManager.getNodeForGuild(this.guildId);
        const altNode = lavalinkManager.getAlternativeNode(currentNode?.name);
        if (altNode) {
          lavalinkManager.guildNodes.set(this.guildId, altNode.name);
        }
        const encoded = await resolveEncodedTrack(
          failedTrack,
          altNode?.name || currentNode?.name,
          true
        );
        await this._updatePlayer({
          track: { encoded },
          position: 0,
          volume: this.volume,
          paused: false,
        });
        return;
      } catch {
        // Proceed to next track
      }
    }

    await this._sendNotice(`⏭️ Skipped **${failedTrack.title}**: ${errMsg}`);
    await this._handleTrackFinish();
  }

  async _handleTrackFinish() {
    this._stopLiveLyrics();
    const finished = this.current;
    if (finished) {
      if (this.loop === 'track') {
        await this.startTrack(finished, 0);
        return;
      }
      this._pushHistory(finished);
      if (this.loop === 'queue') {
        this.queue.push(finished);
      }
    }

    if (this.queue.length > 0) {
      const nextTrack = this.queue.shift();
      try {
        await this.startTrack(nextTrack, 0);
      } catch (err) {
        await this._sendNotice(`⏭️ Skipped **${nextTrack.title}**: ${err.message}`);
        await this._handleTrackFinish();
      }
      return;
    }

    if (this.autoplay && finished && !finished.isLive) {
      try {
        const exclude = new Set([finished.id, ...this.history.map((t) => t.id)].filter(Boolean));
        const excludeTitles = new Set(
          [finished.title, ...this.history.map((t) => t.title)].map((t) => normalizeTitle(t)).filter(Boolean)
        );
        const node = lavalinkManager.getNodeForGuild(this.guildId);
        const related = await getAutoplayTrack(finished, exclude, node?.name, excludeTitles);
        if (related) {
          await this.startTrack(related, 0);
          return;
        }
      } catch (err) {
        console.warn(`[Autoplay:${this.guildId}]`, err.message);
      }
    }

    this.current = null;
    this.positionMs = 0;
    this.positionUpdatedAt = 0;
    this.paused = false;
    await clearVoiceStatus(this.client, this.voiceChannelId);
    await this._deleteNowPlayingMessage();
    await this.onControlCenterSync?.().catch(() => {});

    const settings = getGuildSettings(this.guildId);
    if (!settings.stay247) {
      this._scheduleIdleLeave();
    }
  }

  _pushHistory(track) {
    if (!track) return;
    this.history.unshift(track);
    if (this.history.length > MAX_HISTORY) {
      this.history.length = MAX_HISTORY;
    }
  }

  async playNextIfIdle() {
    if (!this.current && this.queue.length > 0) {
      const next = this.queue.shift();
      await this.startTrack(next, 0);
      return true;
    }
    return false;
  }

  async skip() {
    if (!this.current) return null;
    const skipped = this.current;
    if (this.loop === 'track') {
      this.loop = 'off';
    }
    const node = lavalinkManager.getNodeForGuild(this.guildId);
    await node?.updatePlayer(this.guildId, { track: { encoded: null } }).catch(() => {});
    await this._handleTrackFinish();
    return skipped;
  }

  async previous() {
    if (this.history.length === 0) return null;
    const prev = this.history.shift();
    if (this.current) {
      this.queue.unshift(this.current);
    }
    await this.startTrack(prev, 0);
    return prev;
  }

  async togglePause() {
    if (!this.current) return false;
    this.positionMs = this.getElapsedMs();
    this.paused = !this.paused;
    this.positionUpdatedAt = Date.now();

    await this._updatePlayer({ paused: this.paused });
    this.onLyricSyncNeeded?.();
    await this.syncVoiceStatus();
    await this.refreshNowPlayingMessage(false);
    this.onControlCenterSync?.().catch(() => {});
    return this.paused;
  }

  async seek(seconds) {
    if (!this.current || this.current.isLive) return false;
    const clampedSec = Math.max(
      0,
      this.current.durationSec ? Math.min(this.current.durationSec - 1, seconds) : seconds
    );
    const posMs = Math.round(clampedSec * 1000);
    this.positionMs = posMs;
    this.positionUpdatedAt = Date.now();
    await this._updatePlayer({ position: posMs });
    this.onLyricSyncNeeded?.();
    this.onControlCenterSync?.().catch(() => {});
    return true;
  }

  async applyFilter(filterId) {
    if (!FILTERS[filterId]) return false;
    this.filterId = filterId;
    if (this.current) {
      const filters = buildLavalinkFilters({
        quality: this.quality,
        filterId: this.filterId,
        speed: this.speed,
        pitch: this.pitch,
        bassGain: this.bassGain,
      });
      await this._updatePlayer({ filters });
      await this.refreshNowPlayingMessage(false);
      this.onControlCenterSync?.().catch(() => {});
    }
    return true;
  }

  async applyCustomAudio({ speed, pitch, bassGain, quality }) {
    if (speed !== undefined) this.speed = speed;
    if (pitch !== undefined) this.pitch = pitch;
    if (bassGain !== undefined) this.bassGain = bassGain;
    if (quality !== undefined) {
      this.quality = quality;
      updateGuildSettings(this.guildId, { quality });
      if (quality === 'hifi' && this.filterId === 'off') {
        this.filterId = 'hifi';
      } else if (quality === 'lossless' && this.filterId === 'hifi') {
        this.filterId = 'off';
      }
    }
    if (this.current) {
      const filters = buildLavalinkFilters({
        quality: this.quality,
        filterId: this.filterId,
        speed: this.speed,
        pitch: this.pitch,
        bassGain: this.bassGain,
      });
      await this._updatePlayer({ filters });
      await this.refreshNowPlayingMessage(false);
    }
    this.onControlCenterSync?.().catch(() => {});
  }

  setVolume(newVolume) {
    const clamped = Math.max(0, Math.min(200, Math.round(newVolume)));
    this.volume = clamped;
    const node = lavalinkManager.getNodeForGuild(this.guildId);
    if (node && this.current) {
      node.updatePlayer(this.guildId, { volume: clamped }).catch(() => {});
    }
    this.onControlCenterSync?.().catch(() => {});
    return clamped;
  }

  cycleLoop() {
    const order = ['off', 'track', 'queue'];
    this.loop = order[(order.indexOf(this.loop) + 1) % order.length];
    this.onControlCenterSync?.().catch(() => {});
    return this.loop;
  }

  shuffleQueue() {
    for (let i = this.queue.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [this.queue[i], this.queue[j]] = [this.queue[j], this.queue[i]];
    }
    this.onControlCenterSync?.().catch(() => {});
    return this.queue.length;
  }

  setSleepTimer(minutes) {
    if (this.sleepTimer) {
      clearTimeout(this.sleepTimer);
      this.sleepTimer = null;
      this.sleepEndsAt = null;
    }
    if (!minutes || minutes <= 0) return null;
    this.sleepEndsAt = Date.now() + minutes * 60 * 1000;
    this.sleepTimer = setTimeout(async () => {
      this.sleepTimer = null;
      this.sleepEndsAt = null;
      await this._sendNotice('😴 Sleep timer finished — stopped playback and cleared queue.');
      await this.stop({ disconnectIfNot247: true });
    }, minutes * 60 * 1000);
    return this.sleepEndsAt;
  }

  async syncVoiceStatus() {
    if (!this.voiceChannelId) return;
    const settings = getGuildSettings(this.guildId);
    if (!settings.vcStatusEnabled || !this.current) {
      await clearVoiceStatus(this.client, this.voiceChannelId);
      return;
    }
    await updateVoiceStatus(this.client, this.voiceChannelId, this.current, {
      paused: this.paused,
      format: settings.vcStatusFormat,
    });
  }

  async stop({ disconnectIfNot247 = true } = {}) {
    this.clearDisconnectFailoverTimer();
    this.queue = [];
    this.current = null;
    this.paused = false;
    this.positionMs = 0;
    this.positionUpdatedAt = 0;
    this._stopLiveLyrics();

    const node = lavalinkManager.getNodeForGuild(this.guildId);
    await node?.updatePlayer(this.guildId, { track: { encoded: null } }).catch(() => {});

    await clearVoiceStatus(this.client, this.voiceChannelId);
    await this._deleteNowPlayingMessage();

    const settings = getGuildSettings(this.guildId);
    if (disconnectIfNot247 && !settings.stay247) {
      this.destroy(false);
    } else {
      await this.onControlCenterSync?.().catch(() => {});
    }
  }

  destroy(fromDisconnectEvent = false) {
    this._clearIdleLeaveTimer();
    this.clearDisconnectFailoverTimer();
    this._recoveringVoice = false;
    this._recoveryTimestamps = [];
    this._stopLiveLyrics();
    if (this.sleepTimer) {
      clearTimeout(this.sleepTimer);
      this.sleepTimer = null;
    }
    if (this.voiceChannelId) {
      clearVoiceStatus(this.client, this.voiceChannelId).catch(() => {});
    }
    const node = lavalinkManager.getNodeForGuild(this.guildId);
    node?.destroyPlayer(this.guildId).catch(() => {});

    if (!fromDisconnectEvent) {
      const guild = this.client.guilds.cache.get(this.guildId);
      guild?.shard?.send({
        op: 4,
        d: {
          guild_id: this.guildId,
          channel_id: null,
          self_mute: false,
          self_deaf: false,
        },
      });
    }

    lavalinkManager.clearVoiceState(this.guildId);
    this._voiceBoundSessionKey = null;
    this.connected = false;
    this.current = null;
    this.queue = [];
    this.history = [];
    this._deleteNowPlayingMessage().catch(() => {});
    this.onControlCenterSync?.().catch(() => {});
  }

  _scheduleIdleLeave() {
    this._clearIdleLeaveTimer();
    this.idleLeaveTimer = setTimeout(() => {
      if (!this.current && this.queue.length === 0) {
        const settings = getGuildSettings(this.guildId);
        if (!settings.stay247) {
          this.destroy(false);
        }
      }
    }, 3 * 60 * 1000);
  }

  _clearIdleLeaveTimer() {
    if (this.idleLeaveTimer) {
      clearTimeout(this.idleLeaveTimer);
      this.idleLeaveTimer = null;
    }
  }

  async refreshNowPlayingMessage(recreate = false) {
    if (!this.current || !this.textChannelId || !this.onNowPlayingRender) return;
    const settings = getGuildSettings(this.guildId);
    if (settings.controlChannelId && this.textChannelId === settings.controlChannelId) {
      return;
    }
    if (recreate && !settings.announceSongs && !this.nowPlayingMessage) return;

    const channel = this.client.channels.cache.get(this.textChannelId);
    if (!channel || !channel.isTextBased()) return;

    try {
      const payload = await this.onNowPlayingRender(this);
      if (recreate || !this.nowPlayingMessage) {
        await this._deleteNowPlayingMessage();
        this.nowPlayingMessage = await channel.send(payload);
      } else {
        await this.nowPlayingMessage.edit(payload);
      }
    } catch {
      this.nowPlayingMessage = null;
    }
  }

  async _deleteNowPlayingMessage() {
    if (this.nowPlayingMessage) {
      try {
        await this.nowPlayingMessage.delete();
      } catch {
        // ignore
      }
      this.nowPlayingMessage = null;
    }
  }

  async _sendNotice(text) {
    if (!this.textChannelId) return;
    const ch = this.client.channels.cache.get(this.textChannelId);
    if (ch && ch.isTextBased()) {
      const settings = getGuildSettings(this.guildId);
      const sent = await ch.send({ content: text }).catch(() => null);
      if (sent && settings.controlChannelId && this.textChannelId === settings.controlChannelId) {
        setTimeout(() => sent.delete().catch(() => {}), 5000).unref?.();
      }
    }
  }
}

module.exports = GuildPlayer;
