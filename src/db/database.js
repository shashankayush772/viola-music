const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { MongoClient } = require('mongodb');

const DATA_DIR = path.join(process.cwd(), 'data');
const DB_PATH = path.join(DATA_DIR, 'viola.db');

const DEFAULT_PREFIX = process.env.DEFAULT_PREFIX || '!';
const DEFAULT_QUALITY = ['lossless', 'hifi', 'balanced'].includes(process.env.AUDIO_QUALITY)
  ? process.env.AUDIO_QUALITY
  : 'hifi';
const DEFAULT_NO_PREFIX_IDS = ['814328153513525308'];

let sqliteDb = null;
let mongoClient = null;
let mongoGuildCol = null;
let mongoNoPrefixCol = null;
let mongoMetaCol = null;
let backend = null; // 'mongodb' | 'sqlite'
let initPromise = null;

const settingsCache = new Map();
const noPrefixMap = new Map(); // userId -> { userId, addedBy, addedAt }
const pendingWrites = new Set();

function _trackWrite(promise) {
  if (!promise || typeof promise.then !== 'function') return;
  const wrapped = Promise.resolve(promise)
    .catch((err) => {
      console.error('[DB Write Error]', err?.message || err);
    })
    .finally(() => {
      pendingWrites.delete(wrapped);
    });
  pendingWrites.add(wrapped);
}

function getEnvSeedIds() {
  return (process.env.NO_PREFIX_USERS || '')
    .split(',')
    .map((id) => id.trim())
    .filter((id) => /^\d{17,20}$/.test(id));
}

function resolveMongoDbName(uri) {
  if (process.env.MONGODB_DB) return process.env.MONGODB_DB.trim();
  try {
    const parsed = new URL(uri);
    const dbFromPath = parsed.pathname.replace(/^\/+/, '').split('/')[0];
    return dbFromPath || 'viola_music';
  } catch {
    return 'viola_music';
  }
}

function normalizeGuildDoc(guildId, doc) {
  if (!doc) {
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
      controlChannelId: null,
      controlMessageId: null,
    };
  }
  return {
    guildId: doc.guild_id || doc.guildId || doc._id || guildId,
    prefix: doc.prefix || DEFAULT_PREFIX,
    quality: doc.quality || DEFAULT_QUALITY,
    defaultVolume: doc.default_volume ?? doc.defaultVolume ?? 100,
    autoplay: Boolean(doc.autoplay),
    vcStatusEnabled:
      doc.vc_status_enabled !== undefined
        ? Boolean(doc.vc_status_enabled)
        : doc.vcStatusEnabled !== undefined
          ? Boolean(doc.vcStatusEnabled)
          : true,
    vcStatusFormat: doc.vc_status_format || doc.vcStatusFormat || '{emoji} {title} — {artist}',
    stay247: Boolean(doc.stay_247 ?? doc.stay247),
    voiceChannelId: doc.voice_channel_id ?? doc.voiceChannelId ?? null,
    textChannelId: doc.text_channel_id ?? doc.textChannelId ?? null,
    djRoleId: doc.dj_role_id ?? doc.djRoleId ?? null,
    announceSongs:
      doc.announce_songs !== undefined
        ? Boolean(doc.announce_songs)
        : doc.announceSongs !== undefined
          ? Boolean(doc.announceSongs)
          : true,
    controlChannelId: doc.control_channel_id ?? doc.controlChannelId ?? null,
    controlMessageId: doc.control_message_id ?? doc.controlMessageId ?? null,
  };
}

function initSqliteSync() {
  if (sqliteDb && backend === 'sqlite') return sqliteDb;
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  }

  sqliteDb = new DatabaseSync(DB_PATH);
  sqliteDb.exec(`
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
      announce_songs INTEGER NOT NULL DEFAULT 1,
      control_channel_id TEXT,
      control_message_id TEXT
    );
    CREATE TABLE IF NOT EXISTS no_prefix_users (
      user_id TEXT PRIMARY KEY,
      added_by TEXT,
      added_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS bot_meta (
      key TEXT PRIMARY KEY,
      value TEXT
    );
  `);

  // Ensure new columns exist on older SQLite DBs
  const cols = sqliteDb.prepare('PRAGMA table_info(guild_settings)').all().map((c) => c.name);
  if (!cols.includes('control_channel_id')) {
    sqliteDb.exec('ALTER TABLE guild_settings ADD COLUMN control_channel_id TEXT');
  }
  if (!cols.includes('control_message_id')) {
    sqliteDb.exec('ALTER TABLE guild_settings ADD COLUMN control_message_id TEXT');
  }

  settingsCache.clear();
  const guildRows = sqliteDb.prepare('SELECT * FROM guild_settings').all();
  for (const row of guildRows) {
    settingsCache.set(row.guild_id, normalizeGuildDoc(row.guild_id, row));
  }

  const seededMeta = sqliteDb.prepare('SELECT value FROM bot_meta WHERE key = ?').get('default_np_seeded');
  const insertSeed = sqliteDb.prepare(
    'INSERT OR IGNORE INTO no_prefix_users (user_id, added_by, added_at) VALUES (?, ?, ?)'
  );
  const now = Date.now();

  if (!seededMeta) {
    for (const uid of DEFAULT_NO_PREFIX_IDS) {
      insertSeed.run(uid, 'default', now);
    }
    sqliteDb.prepare('INSERT OR REPLACE INTO bot_meta (key, value) VALUES (?, ?)').run('default_np_seeded', '1');
  }

  for (const uid of getEnvSeedIds()) {
    insertSeed.run(uid, 'env', now);
  }

  noPrefixMap.clear();
  const npRows = sqliteDb.prepare('SELECT user_id, added_by, added_at FROM no_prefix_users').all();
  for (const row of npRows) {
    noPrefixMap.set(row.user_id, {
      userId: row.user_id,
      addedBy: row.added_by || null,
      addedAt: row.added_at,
    });
  }

  backend = 'sqlite';
  return sqliteDb;
}

async function initMongo(uri) {
  const client = new MongoClient(uri, {
    maxPoolSize: 3,
    serverSelectionTimeoutMS: 8000,
  });
  await client.connect();

  const dbName = resolveMongoDbName(uri);
  const mdb = client.db(dbName);
  mongoClient = client;
  mongoGuildCol = mdb.collection('guild_settings');
  mongoNoPrefixCol = mdb.collection('no_prefix_users');
  mongoMetaCol = mdb.collection('bot_meta');

  settingsCache.clear();
  const guildDocs = await mongoGuildCol.find({}).toArray();
  for (const doc of guildDocs) {
    const normalized = normalizeGuildDoc(doc._id, doc);
    settingsCache.set(normalized.guildId, normalized);
  }

  const seededMeta = await mongoMetaCol.findOne({ _id: 'default_np_seeded' });
  const now = Date.now();
  if (!seededMeta) {
    for (const uid of DEFAULT_NO_PREFIX_IDS) {
      await mongoNoPrefixCol.updateOne(
        { _id: uid },
        { $setOnInsert: { _id: uid, userId: uid, addedBy: 'default', addedAt: now } },
        { upsert: true }
      );
    }
    await mongoMetaCol.updateOne(
      { _id: 'default_np_seeded' },
      { $set: { value: true, updatedAt: now } },
      { upsert: true }
    );
  }

  for (const uid of getEnvSeedIds()) {
    await mongoNoPrefixCol.updateOne(
      { _id: uid },
      { $setOnInsert: { _id: uid, userId: uid, addedBy: 'env', addedAt: now } },
      { upsert: true }
    );
  }

  noPrefixMap.clear();
  const npDocs = await mongoNoPrefixCol.find({}).toArray();
  for (const doc of npDocs) {
    const uid = String(doc.userId || doc._id);
    noPrefixMap.set(uid, {
      userId: uid,
      addedBy: doc.addedBy || null,
      addedAt: doc.addedAt || now,
    });
  }

  backend = 'mongodb';
  console.log(`🍃 Connected to MongoDB (${dbName}) — ${settingsCache.size} guilds, ${noPrefixMap.size} no-prefix users`);
}

async function initDatabase() {
  if (backend) return backend;
  if (initPromise) return initPromise;

  initPromise = (async () => {
    const mongoUri = (process.env.MONGODB_URI || process.env.MONGO_URI || '').trim();
    if (mongoUri) {
      try {
        await initMongo(mongoUri);
        return backend;
      } catch (err) {
        console.error(`⚠️ MongoDB connection failed (${err.message}) — falling back to local SQLite.`);
        if (mongoClient) {
          await mongoClient.close().catch(() => {});
          mongoClient = null;
        }
      }
    }

    initSqliteSync();
    console.log(`💾 Using local SQLite database (${DB_PATH})`);
    return backend;
  })();

  try {
    return await initPromise;
  } finally {
    initPromise = null;
  }
}

function ensureSyncFallback() {
  if (!backend) {
    initSqliteSync();
  }
}

function getDatabaseBackend() {
  return backend || 'uninitialized';
}

function getGuildSettings(guildId) {
  if (settingsCache.has(guildId)) {
    return settingsCache.get(guildId);
  }
  ensureSyncFallback();
  const normalized = normalizeGuildDoc(guildId, null);
  settingsCache.set(guildId, normalized);
  return normalized;
}

function updateGuildSettings(guildId, patch) {
  ensureSyncFallback();
  const current = getGuildSettings(guildId);
  const next = { ...current, ...patch, guildId };
  settingsCache.set(guildId, next);

  if (backend === 'mongodb' && mongoGuildCol) {
    _trackWrite(
      mongoGuildCol.updateOne(
        { _id: guildId },
        { $set: next },
        { upsert: true }
      )
    );
  } else if (sqliteDb) {
    sqliteDb
      .prepare(
        `INSERT INTO guild_settings (
          guild_id, prefix, quality, default_volume, autoplay,
          vc_status_enabled, vc_status_format, stay_247,
          voice_channel_id, text_channel_id, dj_role_id, announce_songs,
          control_channel_id, control_message_id
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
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
          announce_songs = excluded.announce_songs,
          control_channel_id = excluded.control_channel_id,
          control_message_id = excluded.control_message_id`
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
        next.announceSongs ? 1 : 0,
        next.controlChannelId,
        next.controlMessageId
      );
  }

  return next;
}

function getAll247Guilds() {
  ensureSyncFallback();
  const list = [];
  for (const cfg of settingsCache.values()) {
    if (cfg.stay247 && cfg.voiceChannelId) {
      list.push(cfg);
    }
  }
  return list;
}

function hasNoPrefix(userId) {
  if (!userId) return false;
  ensureSyncFallback();
  return noPrefixMap.has(String(userId));
}

function addNoPrefixUser(userId, addedBy = null) {
  ensureSyncFallback();
  const uid = String(userId);
  if (noPrefixMap.has(uid)) {
    return { added: false, userId: uid };
  }
  const addedAt = Date.now();
  const record = { userId: uid, addedBy: addedBy ? String(addedBy) : null, addedAt };
  noPrefixMap.set(uid, record);

  if (backend === 'mongodb' && mongoNoPrefixCol) {
    _trackWrite(
      mongoNoPrefixCol.updateOne(
        { _id: uid },
        { $set: { _id: uid, ...record } },
        { upsert: true }
      )
    );
  } else if (sqliteDb) {
    sqliteDb
      .prepare('INSERT OR REPLACE INTO no_prefix_users (user_id, added_by, added_at) VALUES (?, ?, ?)')
      .run(record.userId, record.addedBy, record.addedAt);
  }

  return { added: true, userId: uid, addedAt };
}

function removeNoPrefixUser(userId) {
  ensureSyncFallback();
  const uid = String(userId);
  const existed = noPrefixMap.has(uid);
  noPrefixMap.delete(uid);

  if (backend === 'mongodb' && mongoNoPrefixCol) {
    _trackWrite(mongoNoPrefixCol.deleteOne({ _id: uid }));
  } else if (sqliteDb) {
    sqliteDb.prepare('DELETE FROM no_prefix_users WHERE user_id = ?').run(uid);
  }

  return { removed: existed, userId: uid };
}

function getNoPrefixUsers() {
  ensureSyncFallback();
  return [...noPrefixMap.values()].sort((a, b) => (b.addedAt || 0) - (a.addedAt || 0));
}

async function closeDatabase() {
  if (pendingWrites.size > 0) {
    await Promise.allSettled([...pendingWrites]);
  }
  if (mongoClient) {
    await mongoClient.close().catch(() => {});
    mongoClient = null;
    mongoGuildCol = null;
    mongoNoPrefixCol = null;
    mongoMetaCol = null;
  }
  if (sqliteDb) {
    try {
      sqliteDb.close();
    } catch {
      // ignore
    }
    sqliteDb = null;
  }
  backend = null;
  initPromise = null;
}

module.exports = {
  initDatabase,
  closeDatabase,
  getDatabaseBackend,
  getGuildSettings,
  updateGuildSettings,
  getAll247Guilds,
  hasNoPrefix,
  addNoPrefixUser,
  removeNoPrefixUser,
  getNoPrefixUsers,
};
