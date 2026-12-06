const { EventEmitter } = require('node:events');
const WebSocket = require('ws');

const DEFAULT_NODES = [
  {
    name: 'serenetia-v4',
    host: 'lavalinkv4.serenetia.com',
    port: 80,
    password: 'https://seretia.link/discord',
    secure: false,
  },
  {
    name: 'jirayu-v4',
    host: 'lavalink.jirayu.net',
    port: 13592,
    password: 'youshallnotpass',
    secure: false,
  },
];

function buildInitialNodes() {
  const nodes = [];
  if (process.env.LAVALINK_HOST) {
    nodes.push({
      name: 'custom-node',
      host: process.env.LAVALINK_HOST,
      port: Number(process.env.LAVALINK_PORT) || 2333,
      password: process.env.LAVALINK_PASSWORD || 'youshallnotpass',
      secure: process.env.LAVALINK_SECURE === 'true',
    });
  }
  nodes.push(...DEFAULT_NODES);
  return nodes;
}

const HEARTBEAT_INTERVAL_MS = 45000;
const MAX_MISSED_HEARTBEATS = 2;
const RESUME_TIMEOUT_SEC = 90;

class LavalinkNode extends EventEmitter {
  constructor(config, userId) {
    super();
    this.name = config.name || config.host;
    this.host = config.host;
    this.port = Number(config.port);
    this.password = config.password;
    this.secure = Boolean(config.secure);
    this.isBackup = Boolean(config.isBackup);
    this.userId = userId;

    this.sessionId = null;
    this.resumeSessionId = null;
    this.connected = false;
    this.ws = null;
    this.reconnectTimer = null;
    this.heartbeatTimer = null;
    this.isAlive = false;
    this.missedHeartbeats = 0;
    this.destroyed = false;
    this.failures = 0;
    this.cooldownUntil = 0;
    this.readyWaiters = [];
  }

  get restBase() {
    const proto = this.secure ? 'https' : 'http';
    return `${proto}://${this.host}:${this.port}`;
  }

  get wsUrl() {
    const proto = this.secure ? 'wss' : 'ws';
    return `${proto}://${this.host}:${this.port}/v4/websocket`;
  }

  _startHeartbeat(ws) {
    this._clearHeartbeat();
    this.isAlive = true;
    this.missedHeartbeats = 0;
    this.heartbeatTimer = setInterval(() => {
      if (this.ws !== ws || this.destroyed) {
        this._clearHeartbeat();
        return;
      }
      if (!this.isAlive) {
        this.missedHeartbeats += 1;
        if (this.missedHeartbeats >= MAX_MISSED_HEARTBEATS) {
          console.warn(`⚠️ Lavalink heartbeat timed out: ${this.name} — reconnecting session`);
          this.invalidateSessionAndReconnect({ cooldownMs: 30000, immediate: true, clearResume: false });
          return;
        }
      } else {
        this.missedHeartbeats = 0;
      }
      this.isAlive = false;
      try {
        ws.ping();
      } catch {
        this.invalidateSessionAndReconnect({ cooldownMs: 30000, immediate: true, clearResume: false });
      }
    }, HEARTBEAT_INTERVAL_MS);
    this.heartbeatTimer.unref?.();
  }

  _clearHeartbeat() {
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
  }

  _resolveReadyWaiters(value) {
    const waiters = this.readyWaiters.splice(0, this.readyWaiters.length);
    for (const resolve of waiters) {
      resolve(value);
    }
  }

  waitForReady(timeoutMs = 5000) {
    if (this.destroyed) return Promise.resolve(null);
    if (this.connected && this.sessionId) return Promise.resolve(this);

    if (!this.ws) {
      if (this.reconnectTimer) {
        clearTimeout(this.reconnectTimer);
        this.reconnectTimer = null;
      }
      this.connect();
    }

    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        const idx = this.readyWaiters.indexOf(onReady);
        if (idx !== -1) this.readyWaiters.splice(idx, 1);
        resolve(null);
      }, timeoutMs);
      timer.unref?.();

      const onReady = (node) => {
        clearTimeout(timer);
        resolve(node);
      };
      this.readyWaiters.push(onReady);
    });
  }

  connect() {
    if (this.destroyed || this.ws) return;

    const headers = {
      Authorization: this.password,
      'User-Id': String(this.userId),
      'Client-Name': 'ViolaMusic/2.0',
    };
    if (this.resumeSessionId) {
      headers['Session-Id'] = this.resumeSessionId;
    }

    const ws = new WebSocket(this.wsUrl, {
      headers,
      handshakeTimeout: 8000,
    });

    this.ws = ws;

    ws.on('open', () => {
      if (this.ws !== ws) return;
      this._startHeartbeat(ws);
    });

    ws.on('pong', () => {
      if (this.ws !== ws) return;
      this.isAlive = true;
      this.missedHeartbeats = 0;
    });

    ws.on('message', (raw) => {
      if (this.ws !== ws) return;
      this.isAlive = true;
      this.missedHeartbeats = 0;
      try {
        const payload = JSON.parse(raw.toString());
        if (payload.op === 'ready') {
          const resumed = Boolean(payload.resumed);
          this.sessionId = payload.sessionId;
          this.resumeSessionId = payload.sessionId;
          this.connected = true;
          this.failures = 0;
          console.log(
            `🎧 Lavalink connected: ${this.name} (${this.host}:${this.port})${resumed ? ' [session resumed]' : ''}`
          );
          this.enableResuming().catch(() => {});
          this._resolveReadyWaiters(this);
          this.emit('ready', payload);
        } else {
          this.emit('dispatch', payload);
        }
      } catch {
        // Ignore malformed frame
      }
    });

    ws.on('close', (code) => {
      if (this.ws !== ws) return;
      this.ws = null;
      this._clearHeartbeat();
      const wasConnected = this.connected;
      this.connected = false;
      this.sessionId = null;
      if (wasConnected) {
        console.warn(`⚠️ Lavalink disconnected: ${this.name} (code ${code})`);
        this.cooldownUntil = Math.max(this.cooldownUntil || 0, Date.now() + 20000);
        this.emit('disconnected', { code, resumable: Boolean(this.resumeSessionId) });
      }
      if (!this.destroyed) {
        if (this.isBackup && this.failures >= 4) {
          this.destroyed = true;
          this._resolveReadyWaiters(null);
          return;
        }
        if (!wasConnected && this.failures === 0) {
          this.failures = 1;
        }
        this._scheduleReconnect(wasConnected ? 500 : undefined);
      } else {
        this._resolveReadyWaiters(null);
      }
    });

    ws.on('error', () => {
      if (this.ws !== ws) return;
      this.failures += 1;
      // Handled via close event
    });
  }

  enableResuming() {
    if (!this.sessionId) return Promise.resolve(null);
    return this.rest(
      'PATCH',
      `/v4/sessions/${this.sessionId}`,
      { resuming: true, timeout: RESUME_TIMEOUT_SEC },
      5000
    );
  }

  invalidateSessionAndReconnect({ cooldownMs = 60000, immediate = true, clearResume = false } = {}) {
    this.cooldownUntil = Math.max(this.cooldownUntil || 0, Date.now() + cooldownMs);
    const wasConnected = this.connected;
    this.connected = false;
    this.sessionId = null;
    if (clearResume) {
      this.resumeSessionId = null;
    }
    this._clearHeartbeat();

    const oldWs = this.ws;
    this.ws = null;
    if (oldWs) {
      try {
        oldWs.terminate();
      } catch {
        // ignore
      }
    }

    if (wasConnected) {
      this.emit('disconnected', { code: 1006, resumable: Boolean(this.resumeSessionId) });
    }

    if (this.destroyed) {
      this._resolveReadyWaiters(null);
      return;
    }

    this._scheduleReconnect(immediate ? 500 : undefined);
  }

  _scheduleReconnect(explicitDelayMs = undefined) {
    if (this.destroyed) return;
    if (this.reconnectTimer) {
      if (explicitDelayMs === undefined) return;
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    const delayMs =
      explicitDelayMs !== undefined
        ? explicitDelayMs
        : Math.min(60000, 5000 * Math.max(1, this.failures));
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      this.connect();
    }, delayMs);
    this.reconnectTimer.unref?.();
  }

  destroy() {
    this.destroyed = true;
    this.connected = false;
    this.sessionId = null;
    this.resumeSessionId = null;
    this._clearHeartbeat();
    this._resolveReadyWaiters(null);
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.ws) {
      const ws = this.ws;
      this.ws = null;
      try {
        ws.close();
      } catch {
        // ignore
      }
    }
  }

  async rest(method, path, body = undefined, timeoutMs = 10000) {
    const res = await fetch(`${this.restBase}${path}`, {
      method,
      headers: {
        Authorization: this.password,
        ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(timeoutMs),
    });

    if (res.status === 204) return null;
    const text = await res.text();
    let json = null;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      json = null;
    }
    if (!res.ok) {
      const err = new Error(json?.message || `Lavalink HTTP ${res.status}`);
      err.status = res.status;
      if (res.status === 404 && /session not found/i.test(err.message)) {
        err.isSessionNotFound = true;
      }
      throw err;
    }
    return json;
  }

  async loadTracks(identifier) {
    return this.rest(
      'GET',
      `/v4/loadtracks?identifier=${encodeURIComponent(identifier)}`,
      undefined,
      12000
    );
  }

  async updatePlayer(guildId, body) {
    if (!this.connected || !this.sessionId) {
      const err = new Error(`Lavalink node ${this.name} is not ready`);
      err.isNodeNotReady = true;
      throw err;
    }
    try {
      return await this.rest('PATCH', `/v4/sessions/${this.sessionId}/players/${guildId}`, body, 10000);
    } catch (err) {
      if (err?.isSessionNotFound) {
        console.warn(`⚠️ Lavalink session expired on ${this.name} (${err.message}) — refreshing session`);
        this.invalidateSessionAndReconnect({ cooldownMs: 60000, immediate: true, clearResume: true });
      }
      throw err;
    }
  }

  async destroyPlayer(guildId) {
    if (!this.sessionId) return null;
    return this.rest('DELETE', `/v4/sessions/${this.sessionId}/players/${guildId}`, undefined, 5000).catch(
      (err) => {
        if (err?.isSessionNotFound) {
          this.invalidateSessionAndReconnect({ cooldownMs: 60000, immediate: true, clearResume: true });
        }
        return null;
      }
    );
  }
}

class LavalinkManager extends EventEmitter {
  constructor() {
    super();
    this.userId = null;
    this.nodes = [];
    this.guildNodes = new Map(); // guildId -> nodeName
    this.voiceStates = new Map(); // guildId -> { sessionId, channelId, token, endpoint, waiters }
    this.anyReadyWaiters = [];
    this._discoveryPromise = null;
    this._lastDiscoveryAt = 0;
    this.destroyed = false;
  }

  async init(userId) {
    this.destroyed = false;
    this.userId = userId;
    const configs = buildInitialNodes();
    for (const cfg of configs) {
      this._addNode(cfg);
    }

    // Proactively discover backup v4 nodes if fewer than 2 healthy nodes connect within 6s
    const timer = setTimeout(() => {
      if (!this.destroyed && this._getHealthyNodes().length < 2) {
        this.discoverBackupNodes().catch(() => {});
      }
    }, 6000);
    timer.unref?.();
  }

  _addNode(cfg) {
    const existing = this.nodes.find((n) => n.host === cfg.host && n.port === Number(cfg.port));
    if (existing) return existing;

    const node = new LavalinkNode(cfg, this.userId);
    node.on('dispatch', (payload) => {
      this.emit('dispatch', node, payload);
    });
    node.on('ready', (payload) => {
      this._notifyAnyReadyWaiters(node);
      this.emit('nodeReady', node, payload);
    });
    node.on('disconnected', (info) => {
      this.emit('nodeDisconnected', node, info);
      if (!this.destroyed && this._getHealthyNodes().length < 2) {
        this.discoverBackupNodes().catch(() => {});
      }
    });
    this.nodes.push(node);
    node.connect();
    return node;
  }

  _notifyAnyReadyWaiters(node) {
    if (!node.connected || !node.sessionId) return;
    const remaining = [];
    for (const waiter of this.anyReadyWaiters) {
      if (!waiter.excludeNames || !waiter.excludeNames.has(node.name)) {
        waiter.resolve(node);
      } else {
        remaining.push(waiter);
      }
    }
    this.anyReadyWaiters = remaining;
  }

  _waitForAnyNode(excludeNames = new Set(), timeoutMs = 5000) {
    const immediate = this.getBestNode(null, excludeNames);
    if (immediate) return Promise.resolve(immediate);

    return new Promise((resolve) => {
      const entry = {
        excludeNames,
        resolve: (node) => {
          clearTimeout(timer);
          resolve(node);
        },
      };

      const timer = setTimeout(() => {
        const idx = this.anyReadyWaiters.indexOf(entry);
        if (idx !== -1) this.anyReadyWaiters.splice(idx, 1);
        resolve(this.getBestNode(null, excludeNames));
      }, timeoutMs);
      timer.unref?.();

      this.anyReadyWaiters.push(entry);
    });
  }

  async discoverBackupNodes(force = false) {
    if (this.destroyed) return;
    if (this._discoveryPromise) return this._discoveryPromise;
    if (!force && Date.now() - this._lastDiscoveryAt < 30000) return;

    // Prune dead backup nodes so fresh backups can replace stale ones
    this.nodes = this.nodes.filter((n) => !(n.isBackup && n.destroyed));
    if (this.nodes.length >= 10) return;

    this._discoveryPromise = (async () => {
      this._lastDiscoveryAt = Date.now();
      try {
        const res = await fetch('https://lavalink-list.ajieblogs.eu.org/All', {
          signal: AbortSignal.timeout(7000),
        });
        if (!res.ok) return;
        const list = await res.json();
        if (!Array.isArray(list)) return;

        const slotsLeft = Math.max(0, 10 - this.nodes.length);
        const v4Candidates = list
          .filter(
            (n) =>
              n &&
              n.version === 'v4' &&
              n.host &&
              n.port &&
              n.password &&
              !this.nodes.some((existing) => existing.host === n.host && existing.port === Number(n.port))
          )
          // Prefer TLS/WSS nodes over plain HTTP port-80 proxies when selecting backups
          .sort((a, b) => Number(Boolean(b.secure)) - Number(Boolean(a.secure)))
          .slice(0, Math.min(6, slotsLeft));

        for (const item of v4Candidates) {
          this._addNode({
            name: item.identifier || item.host,
            host: item.host,
            port: Number(item.port),
            password: item.password,
            secure: Boolean(item.secure),
            isBackup: true,
          });
        }
      } catch {
        // Ignore directory fetch error
      } finally {
        this._discoveryPromise = null;
      }
    })();

    return this._discoveryPromise;
  }

  _getHealthyNodes(excludeNames = new Set()) {
    const now = Date.now();
    return this.nodes.filter(
      (n) =>
        n.connected &&
        n.sessionId &&
        !excludeNames.has(n.name) &&
        (n.cooldownUntil || 0) <= now
    );
  }

  getBestNode(preferredName = null, excludeNames = new Set()) {
    const now = Date.now();
    const candidates = this.nodes.filter(
      (n) => n.connected && n.sessionId && !excludeNames.has(n.name)
    );
    if (candidates.length === 0) return null;

    const isHealthy = (n) => (n.cooldownUntil || 0) <= now;

    if (preferredName && !excludeNames.has(preferredName)) {
      const preferred = candidates.find((n) => n.name === preferredName && isHealthy(n));
      if (preferred) return preferred;
    }

    const healthy = candidates.filter(isHealthy);
    if (healthy.length > 0) {
      healthy.sort((a, b) => {
        const aCustom = a.name === 'custom-node' ? 1 : 0;
        const bCustom = b.name === 'custom-node' ? 1 : 0;
        if (aCustom !== bCustom) return bCustom - aCustom;
        return Number(Boolean(b.secure)) - Number(Boolean(a.secure));
      });
      return healthy[0];
    }

    // Last resort: pick the connected node whose cooldown expires soonest
    candidates.sort((a, b) => (a.cooldownUntil || 0) - (b.cooldownUntil || 0));
    return candidates[0];
  }

  getNodeForGuild(guildId) {
    const assigned = this.guildNodes.get(guildId);
    const node = this.getBestNode(assigned);
    if (node) {
      this.guildNodes.set(guildId, node.name);
      return node;
    }
    return null;
  }

  async ensureNodeForGuild(guildId, timeoutMs = 5000) {
    const existing = this.getNodeForGuild(guildId);
    if (existing) return existing;

    for (const node of this.nodes) {
      if (!node.destroyed && !node.ws && !node.isBackup) {
        node.connect();
      }
    }
    this.discoverBackupNodes().catch(() => {});

    const ready = await this._waitForAnyNode(new Set(), timeoutMs);
    if (ready) {
      this.guildNodes.set(guildId, ready.name);
      return ready;
    }
    return null;
  }

  async recoverGuildNode(guildId, failedNode, excludeNames = new Set(), waitMs = 5000) {
    if (failedNode) {
      excludeNames.add(failedNode.name);
      if (this.guildNodes.get(guildId) === failedNode.name) {
        this.guildNodes.delete(guildId);
      }
      if (!failedNode.cooldownUntil || failedNode.cooldownUntil <= Date.now()) {
        failedNode.cooldownUntil = Date.now() + 30000;
      }
    }

    // 1. Prefer an already-connected healthy alternative node
    const alt = this.getBestNode(null, excludeNames);
    if (alt) {
      this.guildNodes.set(guildId, alt.name);
      return alt;
    }

    // 2. Discover backups (capped wait so a slow directory never stalls single-node reconnect)
    await Promise.race([
      this.discoverBackupNodes().catch(() => {}),
      new Promise((r) => setTimeout(r, 1500).unref?.()),
    ]);
    const hasAltConnecting = this.nodes.some(
      (n) => !n.destroyed && !excludeNames.has(n.name) && (n.ws || n.reconnectTimer || n.connected)
    );
    if (hasAltConnecting) {
      const waitedAlt = await this._waitForAnyNode(excludeNames, Math.min(waitMs, 3000));
      if (waitedAlt) {
        this.guildNodes.set(guildId, waitedAlt.name);
        return waitedAlt;
      }
    }

    // 3. Last resort: wait for failedNode to finish reconnecting with a fresh session
    if (failedNode && !failedNode.destroyed) {
      const reconnected = await failedNode.waitForReady(waitMs);
      if (reconnected && reconnected.connected && reconnected.sessionId) {
        this.guildNodes.set(guildId, reconnected.name);
        return reconnected;
      }
    }

    return null;
  }

  getAlternativeNode(excludeName) {
    const exclude = excludeName ? new Set([excludeName]) : new Set();
    return this.getBestNode(null, exclude);
  }

  handleRawPacket(packet) {
    if (!packet || !packet.t || !packet.d) return;

    if (packet.t === 'VOICE_STATE_UPDATE') {
      const d = packet.d;
      if (!d.guild_id || String(d.user_id) !== String(this.userId)) return;

      const entry = this._ensureVoiceEntry(d.guild_id);
      if (!d.channel_id) {
        entry.sessionId = null;
        entry.channelId = null;
        entry.token = null;
        entry.endpoint = null;
      } else {
        entry.sessionId = d.session_id;
        entry.channelId = d.channel_id;
      }
      this._checkVoiceWaiters(d.guild_id);
    } else if (packet.t === 'VOICE_SERVER_UPDATE') {
      const d = packet.d;
      if (!d.guild_id) return;
      const entry = this._ensureVoiceEntry(d.guild_id);
      entry.token = d.token;
      entry.endpoint = d.endpoint;
      this._checkVoiceWaiters(d.guild_id);
      this.emit('voiceServerUpdate', d.guild_id, entry);
    }
  }

  _ensureVoiceEntry(guildId) {
    let entry = this.voiceStates.get(guildId);
    if (!entry) {
      entry = { sessionId: null, channelId: null, token: null, endpoint: null, waiters: [] };
      this.voiceStates.set(guildId, entry);
    }
    return entry;
  }

  _checkVoiceWaiters(guildId) {
    const entry = this.voiceStates.get(guildId);
    if (!entry || !entry.sessionId || !entry.token || !entry.endpoint || !entry.channelId) return;
    const waiters = entry.waiters.splice(0, entry.waiters.length);
    for (const resolve of waiters) {
      resolve({
        sessionId: entry.sessionId,
        channelId: entry.channelId,
        token: entry.token,
        endpoint: entry.endpoint,
      });
    }
  }

  waitForVoiceReady(guildId, targetChannelId, timeoutMs = 12000) {
    const entry = this._ensureVoiceEntry(guildId);
    if (
      entry.sessionId &&
      entry.token &&
      entry.endpoint &&
      entry.channelId === targetChannelId
    ) {
      return Promise.resolve({
        sessionId: entry.sessionId,
        channelId: entry.channelId,
        token: entry.token,
        endpoint: entry.endpoint,
      });
    }

    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        const idx = entry.waiters.indexOf(onReady);
        if (idx !== -1) entry.waiters.splice(idx, 1);
        reject(new Error('Timed out waiting for Discord voice server handshake'));
      }, timeoutMs);

      const onReady = (voiceData) => {
        clearTimeout(timer);
        resolve(voiceData);
      };
      entry.waiters.push(onReady);
    });
  }

  clearVoiceState(guildId) {
    this.voiceStates.delete(guildId);
    this.guildNodes.delete(guildId);
  }

  async loadTracks(identifier, preferredNodeName = null) {
    let connectedNodes = this.nodes.filter((n) => n.connected && n.sessionId);
    if (connectedNodes.length === 0) {
      this.discoverBackupNodes().catch(() => {});
      await this._waitForAnyNode(new Set(), 5000);
      connectedNodes = this.nodes.filter((n) => n.connected && n.sessionId);
      if (connectedNodes.length === 0) {
        throw new Error('No Lavalink audio nodes connected yet. Please try again in a few seconds.');
      }
    }

    const now = Date.now();
    const sorted = [...connectedNodes].sort((a, b) => {
      const aPreferred = preferredNodeName && a.name === preferredNodeName ? 1 : 0;
      const bPreferred = preferredNodeName && b.name === preferredNodeName ? 1 : 0;
      const aHealthy = (a.cooldownUntil || 0) <= now ? 1 : 0;
      const bHealthy = (b.cooldownUntil || 0) <= now ? 1 : 0;
      if (aHealthy !== bHealthy) return bHealthy - aHealthy;
      if (aPreferred !== bPreferred) return bPreferred - aPreferred;
      return 0;
    });

    let lastErr = null;
    for (const node of sorted) {
      try {
        const res = await node.loadTracks(identifier);
        if (res && res.loadType !== 'error') {
          return { node, result: res };
        }
        lastErr = new Error(res?.data?.message || 'Track load failed');
      } catch (err) {
        lastErr = err;
      }
    }
    throw lastErr || new Error('Failed to load track from Lavalink nodes');
  }

  destroyAll() {
    this.destroyed = true;
    for (const node of this.nodes) {
      node.destroy();
    }
    this.nodes = [];
    this.anyReadyWaiters = [];
    this.guildNodes.clear();
    this.voiceStates.clear();
  }
}

module.exports = {
  LavalinkManager,
  LavalinkNode,
  lavalinkManager: new LavalinkManager(),
};
