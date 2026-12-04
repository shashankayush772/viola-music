const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');

const DATA_DIR = path.join(process.cwd(), 'data');
const DB_PATH = path.join(DATA_DIR, 'viola.db');

const DEFAULT_PREFIX = process.env.DEFAULT_PREFIX || '!';
const DEFAULT_QUALITY = ['lossless', 'hifi', 'balanced'].includes(process.env.AUDIO_QUALITY)
  ? process.env.AUDIO_QUALITY
  : 'hifi';

let db = null;
const settingsCache = new Map();
const noPrefixCache = new Set();

function initDatabase() {
  if (db) return db;
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  }

  db = new DatabaseSync(DB_PATH);
  db.exec(`
    PRAGMA journal_mode = WAL;
    CREATE TABLE IF NOT EXISTS guild_settings (
      guild_id TEXT PRIMARY KEY,
      prefix TEXT NOT NULL DEFAULT '${DEFAULT_PREFIX.replace(/'/g, "''")}',
      quality TEXT NOT NULL DEFAULT '${DEFAULT_QUALITY}',
      default_volume INTEGER NOT NULL DEFAULT 100,
      autoplay INTEGER NOT NULL DEFAULT 0,
      vc_status_enabled INTEGER NOT NULL DEFAULT 1,
      vc_status_format TEXT NOT NULL DEFAULT '{emoji} {title} — {artist}',
      stay_247 INTEGER NOT NULL DEFAULT 0,
      voice_channel_id TEXT,
      text_channel_id TEXT,
      dj_role_id TEXT,
      announce_songs INTEGER NOT NULL DEFAULT 1
    );
    CREATE TABLE IF NOT EXISTS no_prefix_users (
      user_id TEXT PRIMARY KEY,
      added_by TEXT,
      added_at INTEGER NOT NULL
    );
  `);

  const envSeedIds = (process.env.NO_PREFIX_USERS || '')
    .split(',')
    .map((id) => id.trim())
    .filter((id) => /^\d{17,20}$/.test(id));
  if (envSeedIds.length > 0) {
    const insertSeed = db.prepare(
      'INSERT OR IGNORE INTO no_prefix_users (user_id, added_by, added_at) VALUES (?, ?, ?)'
    );
    const now = Date.now();
    for (const uid of envSeedIds) {
      insertSeed.run(uid, 'env', now);
    }
  }

  noPrefixCache.clear();
  const npRows = db.prepare('SELECT user_id FROM no_prefix_users').all();
  for (const row of npRows) {
    noPrefixCache.add(row.user_id);
  }

  return db;
}

function normalizeRow(guildId, row) {
  if (!row) {
    return {
      guildId,
      prefix: DEFAULT_PREFIX,
      quality: DEFAULT_QUALITY,
      defaultVolume: 100,
      autoplay: false,
      vcStatusEnabled: true,
      vcStatusFormat: '{emoji} {title} — {artist}',
      stay247: false,
      voiceChannelId: null,
      textChannelId: null,
      djRoleId: null,
      announceSongs: true,
    };
  }
  return {
    guildId: row.guild_id,
    prefix: row.prefix,
    quality: row.quality,
    defaultVolume: row.default_volume,
    autoplay: Boolean(row.autoplay),
    vcStatusEnabled: Boolean(row.vc_status_enabled),
    vcStatusFormat: row.vc_status_format,
    stay247: Boolean(row.stay_247),
    voiceChannelId: row.voice_channel_id || null,
    textChannelId: row.text_channel_id || null,
    djRoleId: row.dj_role_id || null,
    announceSongs: Boolean(row.announce_songs),
  };
}

function getGuildSettings(guildId) {
  if (settingsCache.has(guildId)) {
    return settingsCache.get(guildId);
  }
  const database = initDatabase();
  const row = database.prepare('SELECT * FROM guild_settings WHERE guild_id = ?').get(guildId);
  const normalized = normalizeRow(guildId, row);
  settingsCache.set(guildId, normalized);
  return normalized;
}

function updateGuildSettings(guildId, patch) {
  const database = initDatabase();
  const current = getGuildSettings(guildId);
  const next = { ...current, ...patch, guildId };

  database
    .prepare(
      `INSERT INTO guild_settings (
        guild_id, prefix, quality, default_volume, autoplay,
        vc_status_enabled, vc_status_format, stay_247,
        voice_channel_id, text_channel_id, dj_role_id, announce_songs
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(guild_id) DO UPDATE SET
        prefix = excluded.prefix,
        quality = excluded.quality,
        default_volume = excluded.default_volume,
        autoplay = excluded.autoplay,
        vc_status_enabled = excluded.vc_status_enabled,
        vc_status_format = excluded.vc_status_format,
        stay_247 = excluded.stay_247,
        voice_channel_id = excluded.voice_channel_id,
        text_channel_id = excluded.text_channel_id,
        dj_role_id = excluded.dj_role_id,
        announce_songs = excluded.announce_songs`
    )
    .run(
      next.guildId,
      next.prefix,
      next.quality,
      next.defaultVolume,
      next.autoplay ? 1 : 0,
      next.vcStatusEnabled ? 1 : 0,
      next.vcStatusFormat,
      next.stay247 ? 1 : 0,
      next.voiceChannelId,
      next.textChannelId,
      next.djRoleId,
      next.announceSongs ? 1 : 0
    );

  settingsCache.set(guildId, next);
  return next;
}

function getAll247Guilds() {
  const database = initDatabase();
  const rows = database
    .prepare('SELECT * FROM guild_settings WHERE stay_247 = 1 AND voice_channel_id IS NOT NULL')
    .all();
  return rows.map((row) => normalizeRow(row.guild_id, row));
}

function hasNoPrefix(userId) {
  if (!userId) return false;
  initDatabase();
  return noPrefixCache.has(String(userId));
}

function addNoPrefixUser(userId, addedBy = null) {
  const uid = String(userId);
  const database = initDatabase();
  if (noPrefixCache.has(uid)) {
    return { added: false, userId: uid };
  }
  const addedAt = Date.now();
  database
    .prepare('INSERT OR REPLACE INTO no_prefix_users (user_id, added_by, added_at) VALUES (?, ?, ?)')
    .run(uid, addedBy ? String(addedBy) : null, addedAt);
  noPrefixCache.add(uid);
  return { added: true, userId: uid, addedAt };
}

function removeNoPrefixUser(userId) {
  const uid = String(userId);
  const database = initDatabase();
  const existed = noPrefixCache.has(uid);
  database.prepare('DELETE FROM no_prefix_users WHERE user_id = ?').run(uid);
  noPrefixCache.delete(uid);
  return { removed: existed, userId: uid };
}

function getNoPrefixUsers() {
  const database = initDatabase();
  return database
    .prepare('SELECT user_id AS userId, added_by AS addedBy, added_at AS addedAt FROM no_prefix_users ORDER BY added_at DESC')
    .all();
}

module.exports = {
  initDatabase,
  getGuildSettings,
  updateGuildSettings,
  getAll247Guilds,
  hasNoPrefix,
  addNoPrefixUser,
  removeNoPrefixUser,
  getNoPrefixUsers,
};
