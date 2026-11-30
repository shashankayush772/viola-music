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

class LavalinkNode extends EventEmitter {
  constructor(config, userId) {
    super();
    this.name = config.name || config.host;
    this.host = config.host;
    this.port = Number(config.port);
    this.password = config.password;
    this.secure = Boolean(config.secure);
    this.userId = userId;

    this.sessionId = null;
    this.connected = false;
    this.ws = null;
    this.reconnectTimer = null;
    this.destroyed = false;
    this.failures = 0;
  }

  get restBase() {
    const proto = this.secure ? 'https' : 'http';
    return `${proto}://${this.host}:${this.port}`;
  }

  get wsUrl() {
    const proto = this.secure ? 'wss' : 'ws';
    return `${proto}://${this.host}:${this.port}/v4/websocket`;
  }

  connect() {
    if (this.destroyed || this.ws) return;

    const ws = new WebSocket(this.wsUrl, {
      headers: {
        Authorization: this.password,
        'User-Id': String(this.userId),
        'Client-Name': 'ViolaMusic/2.0',
      },
      handshakeTimeout: 8000,
    });

    this.ws = ws;

    ws.on('open', () => {
      this.failures = 0;
    });

    ws.on('message', (raw) => {
      try {
        const payload = JSON.parse(raw.toString());
        if (payload.op === 'ready') {
          this.sessionId = payload.sessionId;
          this.connected = true;
          console.log(`🎧 Lavalink connected: ${this.name} (${this.host}:${this.port})`);
          this.emit('ready', payload);
        } else {
          this.emit('dispatch', payload);
        }
      } catch {
        // Ignore malformed frame
      }
    });

    ws.on('close', (code) => {
      this.ws = null;
      const wasConnected = this.connected;
      this.connected = false;
      this.sessionId = null;
      if (wasConnected) {
        console.warn(`⚠️ Lavalink disconnected: ${this.name} (code ${code})`);
      }
      if (!this.destroyed) {
        this._scheduleReconnect();
      }
    });

    ws.on('error', () => {
      this.failures += 1;
      // Handled via close event
    });
  }

  _scheduleReconnect() {
    if (this.reconnectTimer || this.destroyed) return;
    const delayMs = Math.min(60000, 5000 * Math.max(1, this.failures));
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      this.connect();
    }, delayMs);
    this.reconnectTimer.unref?.();
  }

  destroy() {
    this.destroyed = true;
    this.connected = false;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.ws) {
      try {
        this.ws.close();
      } catch {
        // ignore
      }
      this.ws = null;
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
      throw new Error(json?.message || `Lavalink HTTP ${res.status}`);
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
    if (!this.sessionId) throw new Error(`Lavalink node ${this.name} is not ready`);
    return this.rest('PATCH', `/v4/sessions/${this.sessionId}/players/${guildId}`, body, 10000);
  }

  async destroyPlayer(guildId) {
    if (!this.sessionId) return null;
    return this.rest('DELETE', `/v4/sessions/${this.sessionId}/players/${guildId}`, undefined, 5000).catch(
      () => null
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
  }

  async init(userId) {
    this.userId = userId;
    const configs = buildInitialNodes();
    for (const cfg of configs) {
      this._addNode(cfg);
    }

    // Try fetching fresh backup v4 nodes in background if none connect within 6s
    const timer = setTimeout(() => {
      if (!this.getBestNode()) {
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
    this.nodes.push(node);
    node.connect();
    return node;
  }

  async discoverBackupNodes() {
    try {
      const res = await fetch('https://lavalink-list.ajieblogs.eu.org/All', {
        signal: AbortSignal.timeout(7000),
      });
      if (!res.ok) return;
      const list = await res.json();
      if (!Array.isArray(list)) return;

      const v4Candidates = list
        .filter((n) => n && n.version === 'v4' && n.host && n.port && n.password)
        .slice(0, 6);

      for (const item of v4Candidates) {
        this._addNode({
          name: item.identifier || item.host,
          host: item.host,
          port: Number(item.port),
          password: item.password,
          secure: Boolean(item.secure),
        });
      }
    } catch {
      // Ignore directory fetch error
    }
  }

  getBestNode(preferredName = null) {
    if (preferredName) {
      const preferred = this.nodes.find((n) => n.name === preferredName && n.connected);
      if (preferred) return preferred;
    }
    return this.nodes.find((n) => n.connected) || null;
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

  getAlternativeNode(excludeName) {
    return this.nodes.find((n) => n.connected && n.name !== excludeName) || null;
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
    const connectedNodes = this.nodes.filter((n) => n.connected);
    if (connectedNodes.length === 0) {
      await this.discoverBackupNodes();
      throw new Error('No Lavalink audio nodes connected yet. Please try again in a few seconds.');
    }

    // Put preferred node first
    const ordered = preferredNodeName
      ? [
          ...connectedNodes.filter((n) => n.name === preferredNodeName),
          ...connectedNodes.filter((n) => n.name !== preferredNodeName),
        ]
      : connectedNodes;

    let lastErr = null;
    for (const node of ordered) {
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
    for (const node of this.nodes) {
      node.destroy();
    }
    this.nodes = [];
    this.guildNodes.clear();
    this.voiceStates.clear();
  }
}

module.exports = {
  LavalinkManager,
  lavalinkManager: new LavalinkManager(),
};
