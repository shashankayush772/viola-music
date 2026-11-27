const {
  joinVoiceChannel,
  createAudioPlayer,
  AudioPlayerStatus,
  VoiceConnectionStatus,
  NoSubscriberBehavior,
  entersState,
} = require('@discordjs/voice');
const { getGuildSettings, updateGuildSettings } = require('../db/database');
const { resolvePlayableStream, getAutoplayTrack } = require('./Resolver');
const { createFfmpegAudioResource } = require('./AudioEngine');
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

    this.connection = null;
    this.voiceChannelId = null;
    this.textChannelId = null;

    this.audioPlayer = createAudioPlayer({
      behaviors: {
        noSubscriber: NoSubscriberBehavior.Play,
        maxMissedFrames: 100,
      },
    });

    this.queue = [];
    this.history = [];
    this.current = null;
    this.loop = 'off'; // 'off' | 'track' | 'queue'

    // Active audio DSP state
    this.filterId = 'off';
    this.speed = 1.0;
    this.pitch = 1.0;
    this.bassGain = 0;

    // Playback timing state for accurate seek & live lyrics sync
    this.baseOffsetMs = 0;
    this.startedAtMs = 0;
    this.pausedAtMs = null;
    this.paused = false;

    this.currentStreamCleanup = null;
    this.currentResource = null;
    this.isTransitioning = false;
    this.idleLeaveTimer = null;
    this.sleepTimer = null;
    this.sleepEndsAt = null;

    this.nowPlayingMessage = null;
    this.liveLyricsStop = null;
    this.onNowPlayingRender = null; // injected from UI layer to avoid circular dependency

    this._bindPlayerEvents();
  }

  _bindPlayerEvents() {
    this.audioPlayer.on('stateChange', (oldState, newState) => {
      console.log(`[AudioPlayer:${this.guildId}] ${oldState.status} -> ${newState.status}`);
    });

    this.audioPlayer.on(AudioPlayerStatus.Idle, () => {
      if (this.isTransitioning) return;
      this._cleanupStream();
      this._stopLiveLyrics();
      this._handleTrackFinish().catch((err) => {
        console.error(`[GuildPlayer:${this.guildId}] Track finish error:`, err);
      });
    });

    this.audioPlayer.on('error', (error) => {
      console.error(`[GuildPlayer:${this.guildId}] AudioPlayer error:`, error.message);
      if (this.isTransitioning) return;
      this._cleanupStream();
      this._handleTrackFinish().catch(() => { });
    });
  }

  _cleanupStream() {
    if (this.currentStreamCleanup) {
      try {
        this.currentStreamCleanup();
      } catch {
        // ignore
      }
      this.currentStreamCleanup = null;
    }
    this.currentResource = null;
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
    const rate = this.getEffectivePlaybackRate();
    if (this.paused && this.pausedAtMs !== null) {
      return Math.max(0, this.baseOffsetMs + (this.pausedAtMs - this.startedAtMs) * rate);
    }
    if (!this.startedAtMs) return this.baseOffsetMs;
    return Math.max(0, this.baseOffsetMs + (Date.now() - this.startedAtMs) * rate);
  }

  getEffectivePlaybackRate() {
    let rate = this.speed || 1.0;
    if (this.filterId === 'nightcore') rate *= 1.25;
    if (this.filterId === 'slowedreverb') rate *= 0.85;
    if (this.filterId === 'vaporwave') rate *= 0.80;
    return rate;
  }

  async connect(voiceChannel, textChannelId = null) {
    if (textChannelId) this.textChannelId = textChannelId;

    if (
      this.connection &&
      this.voiceChannelId === voiceChannel.id &&
      this.connection.state.status !== VoiceConnectionStatus.Destroyed
    ) {
      return this.connection;
    }

    if (this.connection && this.connection.state.status !== VoiceConnectionStatus.Destroyed) {
      try {
        this.connection.destroy();
      } catch {
        // ignore
      }
    }

    this.voiceChannelId = voiceChannel.id;
    const connection = joinVoiceChannel({
      channelId: voiceChannel.id,
      guildId: voiceChannel.guild.id,
      adapterCreator: voiceChannel.guild.voiceAdapterCreator,
      selfDeaf: true,
      selfMute: false,
      debug: true,
    });

    this.connection = connection;
    connection.subscribe(this.audioPlayer);

    connection.on('error', (err) => {
      console.warn(`[GuildPlayer:${this.guildId}] Voice connection error:`, err.message);
    });

    connection.on('debug', (msg) => {
      if (/\bclose\b|\b40(?:0\d|1\d)\b|\berror\b|\bfail/i.test(msg) && !/secret_?key/i.test(msg)) {
        console.warn(`[VoiceDebug:${this.guildId}]`, msg);
      }
    });

    connection.on(VoiceConnectionStatus.Disconnected, async () => {
      try {
        await Promise.race([
          entersState(connection, VoiceConnectionStatus.Signalling, 5000),
          entersState(connection, VoiceConnectionStatus.Connecting, 5000),
        ]);
      } catch {
        // Truly disconnected / kicked from VC
        this.destroy(true);
      }
    });

    try {
      await entersState(connection, VoiceConnectionStatus.Ready, 20000);
    } catch (err) {
      try {
        connection.destroy();
      } catch {
        // ignore
      }
      if (this.connection === connection) {
        this.connection = null;
      }
      throw err;
    }
    return connection;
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
    this._stopLiveLyrics();

    this.isTransitioning = true;
    this._cleanupStream();

    this.current = track;
    this.paused = false;
    this.pausedAtMs = null;
    this.baseOffsetMs = seekSeconds * 1000;

    let streamInfo;
    try {
      streamInfo = await resolvePlayableStream(track);
    } catch (err) {
      this.isTransitioning = false;
      throw err;
    }

    const guild = this.client.guilds.cache.get(this.guildId);
    const vc = guild?.channels.cache.get(this.voiceChannelId);
    const channelBitrate = vc?.bitrate || 96000;

    let engineResult = createFfmpegAudioResource(streamInfo, {
      seekSeconds,
      quality: this.quality,
      filterId: this.filterId,
      speed: this.speed,
      pitch: this.pitch,
      bassGain: this.bassGain,
      volume: this.volume,
      channelBitrate,
      isLive: track.isLive,
    });

    // Log FFmpeg exit and retry once via fallback if stream failed early
    engineResult.process.once('exit', (code, signal) => {
      const errOut = engineResult.getStderr();
      if (!signal && !this.isTransitioning) {
        console.warn(`[FFmpeg:${this.guildId}] exit code=${code} elapsedMs=${Math.round(this.getElapsedMs())} err=${errOut || 'none'}`);
        if (code !== 0 && this.current?.id === track.id && this.getElapsedMs() < 3000) {
          if (/403|Forbidden/i.test(errOut)) {
            markYouTubeBlocked();
          }
          this._retryFreshStream(track, seekSeconds).catch(() => {});
        }
      }
    });

    this.currentResource = engineResult.resource;
    this.currentStreamCleanup = engineResult.cleanup;
    this.startedAtMs = Date.now();

    if (this.connection) {
      this.connection.subscribe(this.audioPlayer);
    }
    this.audioPlayer.play(engineResult.resource);
    this.isTransitioning = false;

    setTimeout(() => {
      if (!this.current || this.current.id !== track.id) return;
      const net = this.connection?.state?.networking?.state;
      console.log(
        `[AudioCheck:${this.guildId}] player=${this.audioPlayer.state.status} conn=${this.connection?.state?.status} netCode=${net?.code} pkts=${net?.connectionData?.packetsPlayed ?? 0} speaking=${net?.connectionData?.speaking ?? false} daveV=${net?.dave?.protocolVersion ?? 0} ffErr=${engineResult.getStderr() || 'none'}`
      );
    }, 3500).unref?.();

    if (!this.current || this.current.id !== track.id) return;
    await this.syncVoiceStatus();
    if (!this.current || this.current.id !== track.id) return;
    await this.refreshNowPlayingMessage(true);
  }

  async _retryFreshStream(track, seekSeconds) {
    if (!this.current || this.current.id !== track.id) return;
    try {
      const fresh = await resolvePlayableStream(track, true);
      if (!this.current || this.current.id !== track.id) return;
      this.isTransitioning = true;
      this._cleanupStream();
      const guild = this.client.guilds.cache.get(this.guildId);
      const vc = guild?.channels.cache.get(this.voiceChannelId);
      const engineResult = createFfmpegAudioResource(fresh, {
        seekSeconds,
        quality: this.quality,
        filterId: this.filterId,
        speed: this.speed,
        pitch: this.pitch,
        bassGain: this.bassGain,
        volume: this.volume,
        channelBitrate: vc?.bitrate || 96000,
        isLive: track.isLive,
      });
      this.currentResource = engineResult.resource;
      this.currentStreamCleanup = engineResult.cleanup;
      this.startedAtMs = Date.now();
      this.audioPlayer.play(engineResult.resource);
      this.isTransitioning = false;
    } catch {
      this.isTransitioning = false;
    }
  }

  async _handleTrackFinish() {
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
        await this._sendNotice(`Skipped **${nextTrack.title}**: ${err.message}`);
        await this._handleTrackFinish();
      }
      return;
    }

    // Autoplay if enabled
    if (this.autoplay && finished && !finished.isLive) {
      try {
        const exclude = new Set([finished.id, ...this.history.map((t) => t.id)].filter(Boolean));
        const related = await getAutoplayTrack(finished, exclude);
        if (related) {
          await this.startTrack(related, 0);
          return;
        }
      } catch {
        // Proceed to idle state
      }
    }

    this.current = null;
    this.startedAtMs = 0;
    this.baseOffsetMs = 0;
    this.paused = false;
    await clearVoiceStatus(this.client, this.voiceChannelId);
    await this._deleteNowPlayingMessage();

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
    this.isTransitioning = true;
    this._cleanupStream();
    this.audioPlayer.stop(true);
    this.isTransitioning = false;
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
    if (this.paused) {
      this.audioPlayer.unpause();
      if (this.pausedAtMs !== null) {
        const pauseDuration = Date.now() - this.pausedAtMs;
        this.startedAtMs += pauseDuration;
      }
      this.pausedAtMs = null;
      this.paused = false;
    } else {
      this.audioPlayer.pause();
      this.pausedAtMs = Date.now();
      this.paused = true;
    }
    await this.syncVoiceStatus();
    await this.refreshNowPlayingMessage(false);
    return this.paused;
  }

  async seek(seconds) {
    if (!this.current || this.current.isLive) return false;
    const clamped = Math.max(
      0,
      this.current.durationSec ? Math.min(this.current.durationSec - 1, seconds) : seconds
    );
    await this.startTrack(this.current, clamped);
    return true;
  }

  async applyFilter(filterId) {
    if (!FILTERS[filterId]) return false;
    this.filterId = filterId;
    if (this.current && !this.current.isLive) {
      const elapsedSec = this.getElapsedMs() / 1000;
      await this.startTrack(this.current, elapsedSec);
    } else if (this.current) {
      await this.startTrack(this.current, 0);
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
    }
    if (this.current) {
      const elapsedSec = this.current.isLive ? 0 : this.getElapsedMs() / 1000;
      await this.startTrack(this.current, elapsedSec);
    }
  }

  setVolume(newVolume) {
    const clamped = Math.max(0, Math.min(200, Math.round(newVolume)));
    this.volume = clamped;
    if (this.current) {
      if (this._volumeDebounce) clearTimeout(this._volumeDebounce);
      this._volumeDebounce = setTimeout(() => {
        if (this.current) {
          const elapsedSec = this.current.isLive ? 0 : this.getElapsedMs() / 1000;
          this.startTrack(this.current, elapsedSec).catch(() => { });
        }
      }, 250);
      this._volumeDebounce.unref?.();
    }
    return clamped;
  }

  cycleLoop() {
    const order = ['off', 'track', 'queue'];
    this.loop = order[(order.indexOf(this.loop) + 1) % order.length];
    return this.loop;
  }

  shuffleQueue() {
    for (let i = this.queue.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [this.queue[i], this.queue[j]] = [this.queue[j], this.queue[i]];
    }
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
    this.queue = [];
    this.current = null;
    this.paused = false;
    this.baseOffsetMs = 0;
    this.startedAtMs = 0;
    this._stopLiveLyrics();
    this.isTransitioning = true;
    this._cleanupStream();
    this.audioPlayer.stop(true);
    this.isTransitioning = false;

    await clearVoiceStatus(this.client, this.voiceChannelId);
    await this._deleteNowPlayingMessage();

    const settings = getGuildSettings(this.guildId);
    if (disconnectIfNot247 && !settings.stay247) {
      this.destroy(false);
    }
  }

  destroy(fromDisconnectEvent = false) {
    this._clearIdleLeaveTimer();
    this._stopLiveLyrics();
    if (this.sleepTimer) {
      clearTimeout(this.sleepTimer);
      this.sleepTimer = null;
    }
    this.isTransitioning = true;
    this._cleanupStream();
    try {
      this.audioPlayer.stop(true);
    } catch {
      // ignore
    }
    if (this.voiceChannelId) {
      clearVoiceStatus(this.client, this.voiceChannelId).catch(() => { });
    }
    if (!fromDisconnectEvent && this.connection && this.connection.state.status !== VoiceConnectionStatus.Destroyed) {
      try {
        this.connection.destroy();
      } catch {
        // ignore
      }
    }
    this.connection = null;
    this.current = null;
    this.queue = [];
    this.history = [];
    this._deleteNowPlayingMessage().catch(() => { });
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
      // Fallback: clear stale reference
      this.nowPlayingMessage = null;
    }
  }

  async _deleteNowPlayingMessage() {
    if (this.nowPlayingMessage) {
      try {
        await this.nowPlayingMessage.delete();
      } catch {
        // ignore missing permissions or already deleted
      }
      this.nowPlayingMessage = null;
    }
  }

  async _sendNotice(text) {
    if (!this.textChannelId) return;
    const ch = this.client.channels.cache.get(this.textChannelId);
    if (ch && ch.isTextBased()) {
      await ch.send({ content: text }).catch(() => { });
    }
  }
}

module.exports = GuildPlayer;
