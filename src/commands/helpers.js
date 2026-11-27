const {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  EmbedBuilder,
  MessageFlags,
  PermissionFlagsBits,
} = require('discord.js');
const GuildPlayer = require('../audio/GuildPlayer');
const { buildNowPlayingPayload } = require('../ui/PlayerComponents');
const { getGuildSettings } = require('../db/database');
const { COLORS } = require('../config/constants');
const {
  fetchLyrics,
  formatSyncedWindow,
  paginatePlainLyrics,
} = require('../services/LyricsService');

const players = new Map();
// Short-lived search result cache (auto-evicted after 2 minutes)
const pendingSearches = new Map();
// Short-lived lyrics state per messageId (auto-evicted when stopped/expired)
const lyricsSessions = new Map();

function getPlayer(guildId) {
  return players.get(guildId) || null;
}

function getOrCreatePlayer(client, guildId) {
  let player = players.get(guildId);
  if (!player) {
    player = new GuildPlayer(client, guildId);
    player.onNowPlayingRender = buildNowPlayingPayload;
    players.set(guildId, player);
  }
  return player;
}

function checkDjPermission(member, guild) {
  const settings = getGuildSettings(guild.id);
  if (!settings.djRoleId) return true;
  if (member.permissions.has(PermissionFlagsBits.ManageGuild) || member.permissions.has(PermissionFlagsBits.Administrator)) {
    return true;
  }
  if (member.roles.cache.has(settings.djRoleId)) return true;
  const botVc = guild.members.me?.voice?.channel;
  if (botVc && botVc.members.filter((m) => !m.user.bot).size <= 1) {
    return true;
  }
  return false;
}

function ensureVoice(ctx, { requireSameVc = true } = {}) {
  const vc = ctx.member?.voice?.channel;
  if (!vc) {
    return { ok: false, reason: '🔊 Join a voice channel first!' };
  }
  const botVc = ctx.guild.members.me?.voice?.channel;
  if (requireSameVc && botVc && botVc.id !== vc.id) {
    return { ok: false, reason: `🔊 You must be in <#${botVc.id}> to control the player.` };
  }
  return { ok: true, voiceChannel: vc };
}

function savePendingSearch(userId, tracks) {
  const key = `${userId}:${Date.now()}`;
  pendingSearches.set(key, tracks);
  setTimeout(() => pendingSearches.delete(key), 2 * 60 * 1000).unref();
  return key;
}

function takePendingSearch(key) {
  const tracks = pendingSearches.get(key) || null;
  if (tracks) pendingSearches.delete(key);
  return tracks;
}

function buildLyricsEmbedAndComponents(session, player) {
  const { data, mode, page, liveActive } = session;
  const pages = paginatePlainLyrics(data.plain || 'No plain lyrics available.');
  const safePage = Math.max(0, Math.min(pages.length - 1, page));

  const embed = new EmbedBuilder()
    .setColor(COLORS.ACCENT)
    .setTitle(`📜 ${data.title} — ${data.artist}`);

  if (mode === 'synced' && data.synced.length > 0 && player?.current) {
    const elapsedMs = player.getElapsedMs();
    const windowText = formatSyncedWindow(data.synced, elapsedMs);
    embed
      .setDescription(windowText || 'Waiting for vocals...')
      .setFooter({
        text: `${data.source} • ${liveActive ? '🟢 Live Sync Active' : 'Paused Sync'}`,
      });
  } else {
    embed
      .setDescription(pages[safePage] || 'Lyrics unavailable.')
      .setFooter({
        text: `${data.source} • Page ${safePage + 1}/${Math.max(1, pages.length)}`,
      });
  }

  const row = new ActionRowBuilder();
  if (data.synced.length > 0 && player?.current) {
    row.addComponents(
      new ButtonBuilder()
        .setCustomId(`lyr_sync_${session.id}`)
        .setEmoji(liveActive ? '⏸️' : '🔄')
        .setLabel(liveActive ? 'Stop Live Sync' : 'Live Sync')
        .setStyle(liveActive ? ButtonStyle.Success : ButtonStyle.Primary)
    );
  }
  row.addComponents(
    new ButtonBuilder()
      .setCustomId(`lyr_mode_${session.id}`)
      .setEmoji('📄')
      .setLabel(mode === 'synced' ? 'Full Lyrics' : 'Synced View')
      .setStyle(ButtonStyle.Secondary)
      .setDisabled(data.synced.length === 0 || !player?.current)
  );
  if (mode === 'plain' && pages.length > 1) {
    row.addComponents(
      new ButtonBuilder()
        .setCustomId(`lyr_prev_${session.id}`)
        .setEmoji('⬅️')
        .setStyle(ButtonStyle.Secondary)
        .setDisabled(safePage === 0),
      new ButtonBuilder()
        .setCustomId(`lyr_next_${session.id}`)
        .setEmoji('➡️')
        .setStyle(ButtonStyle.Secondary)
        .setDisabled(safePage >= pages.length - 1)
    );
  }

  return { embeds: [embed], components: [row] };
}

function stopLyricsTicker(session) {
  if (session?.timer) {
    clearInterval(session.timer);
    session.timer = null;
  }
  if (session) session.liveActive = false;
}

function startLyricsTicker(session, player, message) {
  stopLyricsTicker(session);
  session.liveActive = true;
  session.mode = 'synced';
  let ticks = 0;

  const stopFn = () => {
    stopLyricsTicker(session);
    lyricsSessions.delete(session.id);
  };
  player.liveLyricsStop = stopFn;

  session.timer = setInterval(async () => {
    ticks += 1;
    // Cap live updates to ~3 minutes per session to avoid unnecessary API edits
    if (ticks > 72 || !player.current || player.current.id !== session.trackId) {
      stopFn();
      return;
    }
    try {
      const payload = buildLyricsEmbedAndComponents(session, player);
      await message.edit(payload);
    } catch {
      stopFn();
    }
  }, 2500);
  session.timer.unref();
}

async function sendLyricsPanel(ctx, player, customQuery = null) {
  const track = player?.current;
  const searchTitle = customQuery || track?.title;
  const searchArtist = customQuery ? '' : track?.artist || '';
  const durationSec = customQuery ? 0 : track?.durationSec || 0;

  if (!searchTitle) {
    return ctx.reply({ content: '❌ Play a track first or pass a song name: `/lyrics <song>`', ephemeral: true });
  }

  await ctx.defer();
  const data = await fetchLyrics(searchTitle, searchArtist, durationSec);
  if (!data) {
    return ctx.editReply({ content: `😔 Could not find lyrics for **${searchTitle}**.` });
  }

  const sessionId = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
  const useSynced = Boolean(!customQuery && track && data.synced.length > 0);
  const session = {
    id: sessionId,
    guildId: ctx.guildId,
    trackId: track?.id || null,
    data,
    mode: useSynced ? 'synced' : 'plain',
    page: 0,
    liveActive: false,
    timer: null,
    message: null,
  };

  lyricsSessions.set(sessionId, session);
  setTimeout(() => {
    stopLyricsTicker(session);
    lyricsSessions.delete(sessionId);
  }, 5 * 60 * 1000).unref();

  const payload = buildLyricsEmbedAndComponents(session, player);
  const sent = await ctx.editReply(payload);
  session.message = sent;

  if (useSynced && player && sent) {
    startLyricsTicker(session, player, sent);
    await sent.edit(buildLyricsEmbedAndComponents(session, player)).catch(() => {});
  }
  return sent;
}

function toInteractionPayload(payload) {
  if (!payload || typeof payload !== 'object') return payload;
  const copy = { ...payload };
  if (copy.ephemeral) {
    copy.flags = MessageFlags.Ephemeral;
  }
  delete copy.ephemeral;
  return copy;
}

function createInteractionContext(interaction) {
  return {
    isSlash: true,
    client: interaction.client,
    guild: interaction.guild,
    guildId: interaction.guildId,
    channel: interaction.channel,
    member: interaction.member,
    user: interaction.user,
    attachments: [],
    async defer(ephemeral = false) {
      if (!interaction.deferred && !interaction.replied) {
        await interaction.deferReply(ephemeral ? { flags: MessageFlags.Ephemeral } : {});
      }
    },
    async reply(payload) {
      const normalized = toInteractionPayload(payload);
      if (interaction.deferred || interaction.replied) {
        return interaction.followUp(normalized);
      }
      return interaction.reply(normalized);
    },
    async editReply(payload) {
      const normalized = toInteractionPayload(payload);
      if (interaction.deferred) {
        return interaction.editReply(normalized);
      }
      if (interaction.replied) {
        return interaction.followUp(normalized);
      }
      return interaction.reply(normalized);
    },
  };
}

function createMessageContext(message, args) {
  let pendingStatusMsg = null;
  return {
    isSlash: false,
    args,
    client: message.client,
    guild: message.guild,
    guildId: message.guildId,
    channel: message.channel,
    member: message.member,
    user: message.author,
    attachments: [...message.attachments.values()],
    async defer() {
      pendingStatusMsg = await message.reply('🔎 Searching...').catch(() => null);
    },
    async reply(payload) {
      const clean = { ...payload };
      delete clean.ephemeral;
      return message.reply(clean);
    },
    async editReply(payload) {
      const clean = { ...payload };
      delete clean.ephemeral;
      if (pendingStatusMsg) {
        return pendingStatusMsg.edit(clean).catch(() => message.channel.send(clean));
      }
      return message.reply(clean);
    },
  };
}

module.exports = {
  players,
  lyricsSessions,
  getPlayer,
  getOrCreatePlayer,
  checkDjPermission,
  ensureVoice,
  savePendingSearch,
  takePendingSearch,
  buildLyricsEmbedAndComponents,
  stopLyricsTicker,
  startLyricsTicker,
  sendLyricsPanel,
  createInteractionContext,
  createMessageContext,
};
