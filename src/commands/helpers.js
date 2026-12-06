const {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ContainerBuilder,
  MessageFlags,
  PermissionFlagsBits,
  SectionBuilder,
  SeparatorBuilder,
  SeparatorSpacingSize,
  TextDisplayBuilder,
  ThumbnailBuilder,
} = require('discord.js');
const GuildPlayer = require('../audio/GuildPlayer');
const { buildNowPlayingPayload } = require('../ui/PlayerComponents');
const {
  CONTROL_CHANNEL_TOPIC,
  buildControlCenterPayload,
  setPlayerResolver,
  syncControlCenter,
} = require('../ui/ControlCenter');
const { getGuildSettings, updateGuildSettings } = require('../db/database');
const { COLORS } = require('../config/constants');
const {
  buildProgressBar,
  fetchLyrics,
  getSyncedLyricView,
  hasDevanagari,
  paginatePlainLyrics,
  romanizeDevanagari,
} = require('../services/LyricsService');
const { ChannelType } = require('discord.js');

const players = new Map();
// Short-lived search result cache (auto-evicted after 2 minutes)
const pendingSearches = new Map();
// Short-lived lyrics state per messageId (auto-evicted when stopped/expired)
const lyricsSessions = new Map();

function getPlayer(guildId) {
  return players.get(guildId) || null;
}

setPlayerResolver(getPlayer);

function getOrCreatePlayer(client, guildId) {
  let player = players.get(guildId);
  if (!player) {
    player = new GuildPlayer(client, guildId);
    player.onNowPlayingRender = buildNowPlayingPayload;
    player.onControlCenterSync = () => syncControlCenter(client, guildId, getPlayer);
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

const DEFAULT_OWNER_IDS = ['814328153513525308'];

async function isBotOwner(client, userId) {
  if (!userId) return false;
  const uid = String(userId);
  if (DEFAULT_OWNER_IDS.includes(uid)) return true;

  const envOwners = (process.env.OWNER_IDS || process.env.OWNER_ID || '')
    .split(',')
    .map((id) => id.trim())
    .filter(Boolean);
  if (envOwners.includes(uid)) return true;

  try {
    if (client?.application && !client.application.owner) {
      await client.application.fetch();
    }
    const owner = client?.application?.owner;
    if (!owner) return false;
    if (owner.members) {
      return owner.members.has(uid) || String(owner.ownerId) === uid;
    }
    return String(owner.id) === uid;
  } catch {
    return false;
  }
}

function buildStatusCard(text, accentColor = COLORS.SUCCESS, { ephemeral = false } = {}) {
  const container = new ContainerBuilder()
    .setAccentColor(accentColor)
    .addTextDisplayComponents(new TextDisplayBuilder().setContent(text));

  return {
    components: [container],
    flags: MessageFlags.IsComponentsV2,
    allowedMentions: { parse: [] },
    ...(ephemeral ? { ephemeral: true } : {}),
  };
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
  const { data, mode, page, liveActive, romanize, thumbnail } = session;
  const rawPlain = data.plain || 'No plain lyrics available.';
  const displayPlain = romanize ? romanizeDevanagari(rawPlain) : rawPlain;
  const pages = paginatePlainLyrics(displayPlain);
  const safePage = Math.max(0, Math.min(pages.length - 1, page));

  const container = new ContainerBuilder().setAccentColor(liveActive ? 0x38bdf8 : COLORS.PRIMARY);

  const isSynced = mode === 'synced' && data.synced.length > 0 && Boolean(player?.current);
  const subtitle = isSynced
    ? `-# viola lyrics • ${liveActive ? '<a:waddle_duck:1075709016040288266> live sync' : '⏸️ paused sync'}${romanize ? ' • hinglish' : ''}`
    : `-# viola lyrics • page ${safePage + 1}/${Math.max(1, pages.length)}${romanize ? ' • hinglish' : ''}`;

  const headerText = new TextDisplayBuilder().setContent(
    `### ${data.title} • ${data.artist}\n${subtitle}`
  );

  const validThumb = thumbnail && /^https?:\/\//i.test(thumbnail) ? thumbnail : null;
  if (validThumb) {
    container.addSectionComponents(
      new SectionBuilder()
        .addTextDisplayComponents(headerText)
        .setThumbnailAccessory(new ThumbnailBuilder().setURL(validThumb))
    );
  } else {
    container.addTextDisplayComponents(headerText);
  }

  container.addSeparatorComponents(
    new SeparatorBuilder().setSpacing(SeparatorSpacingSize.Small).setDivider(true)
  );

  let nextChangeMs = 2500;
  if (isSynced) {
    const elapsedMs = player.getElapsedMs();
    const view = getSyncedLyricView(data.synced, elapsedMs, { romanize });
    nextChangeMs = view.nextChangeMs;
    const progress = buildProgressBar(elapsedMs, player.current.durationSec || data.durationSec || 0);
    container.addTextDisplayComponents(
      new TextDisplayBuilder().setContent(
        `${view.markdown || '-# waiting for vocals...'}\n\n${progress}`
      )
    );
  } else {
    container.addTextDisplayComponents(
      new TextDisplayBuilder().setContent(pages[safePage] || '-# lyrics unavailable.')
    );
  }

  container.addSeparatorComponents(
    new SeparatorBuilder().setSpacing(SeparatorSpacingSize.Small).setDivider(true)
  );

  const row = new ActionRowBuilder();
  if (data.synced.length > 0 && player?.current) {
    row.addComponents(
      new ButtonBuilder()
        .setCustomId(`lyr_sync_${session.id}`)
        .setEmoji(liveActive ? '⏸️' : '▶️')
        .setLabel(liveActive ? 'Live' : 'Sync')
        .setStyle(liveActive ? ButtonStyle.Success : ButtonStyle.Primary)
    );
  }

  row.addComponents(
    new ButtonBuilder()
      .setCustomId(`lyr_mode_${session.id}`)
      .setEmoji(mode === 'synced' ? '📄' : '🎤')
      .setLabel(mode === 'synced' ? 'Full' : 'Synced')
      .setStyle(ButtonStyle.Secondary)
      .setDisabled(data.synced.length === 0 || !player?.current)
  );

  if (session.hasHindi) {
    row.addComponents(
      new ButtonBuilder()
        .setCustomId(`lyr_rom_${session.id}`)
        .setEmoji('🔤')
        .setLabel(romanize ? 'Original' : 'Hinglish')
        .setStyle(romanize ? ButtonStyle.Primary : ButtonStyle.Secondary)
    );
  }

  if (mode === 'plain' && pages.length > 1) {
    row.addComponents(
      new ButtonBuilder()
        .setCustomId(`lyr_prev_${session.id}`)
        .setEmoji('◀️')
        .setStyle(ButtonStyle.Secondary)
        .setDisabled(safePage === 0),
      new ButtonBuilder()
        .setCustomId(`lyr_next_${session.id}`)
        .setEmoji('▶️')
        .setStyle(ButtonStyle.Secondary)
        .setDisabled(safePage >= pages.length - 1)
    );
  } else {
    row.addComponents(
      new ButtonBuilder()
        .setCustomId(`lyr_card_${session.id}`)
        .setEmoji('📸')
        .setLabel('Card')
        .setStyle(ButtonStyle.Secondary)
    );
  }

  row.addComponents(
    new ButtonBuilder()
      .setCustomId(`lyr_close_${session.id}`)
      .setEmoji('✖️')
      .setStyle(ButtonStyle.Secondary)
  );

  container.addActionRowComponents(row);

  return {
    flags: MessageFlags.IsComponentsV2,
    components: [container],
    _nextChangeMs: nextChangeMs,
  };
}

function toSafeDiscordPayload(built) {
  const { _nextChangeMs, ...rest } = built;
  return rest;
}

function stopLyricsTicker(session) {
  if (session?.timer) {
    clearTimeout(session.timer);
    session.timer = null;
  }
  if (session) session.liveActive = false;
}

function startLyricsTicker(session, player, message = null, { immediate = true } = {}) {
  stopLyricsTicker(session);
  session.liveActive = true;
  session.mode = 'synced';
  let ticks = 0;

  const applyEdit = async (payload) => {
    if (typeof session.updateFn === 'function') {
      return session.updateFn(payload);
    }
    if (message && typeof message.edit === 'function') {
      return message.edit(payload);
    }
    throw new Error('No editable target for lyrics panel');
  };

  const pauseTicker = () => {
    stopLyricsTicker(session);
    if (player.onLyricSyncNeeded === session._syncHandler) {
      player.onLyricSyncNeeded = null;
    }
  };

  const stopFn = () => {
    pauseTicker();
    lyricsSessions.delete(session.id);
  };
  player.liveLyricsStop = stopFn;

  const renderAndSchedule = async () => {
    if (!session.liveActive) return;
    if (!player.paused) ticks += 1;
    if (ticks > 250 || !player.current || player.current.id !== session.trackId) {
      stopFn();
      return;
    }
    try {
      const built = buildLyricsEmbedAndComponents(session, player);
      await applyEdit(toSafeDiscordPayload(built));
      if (!session.liveActive) return;
      const delay = player.paused
        ? 3500
        : Math.max(1150, Math.min(3600, (built._nextChangeMs || 2500) - 120));
      session.timer = setTimeout(renderAndSchedule, delay);
      session.timer.unref?.();
    } catch {
      // Stop background ticker without deleting session so button interactions keep working
      pauseTicker();
    }
  };

  session._syncHandler = () => {
    if (!session.liveActive) return;
    if (session.timer) clearTimeout(session.timer);
    session.timer = setTimeout(renderAndSchedule, 150);
    session.timer.unref?.();
  };
  player.onLyricSyncNeeded = session._syncHandler;

  const initialDelay = immediate ? 1200 : 1800;
  session.timer = setTimeout(renderAndSchedule, initialDelay);
  session.timer.unref?.();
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
  const sampleText = `${data.plain || ''}\n${(data.synced || []).map((l) => l.text).join('\n')}`;
  const session = {
    id: sessionId,
    guildId: ctx.guildId,
    trackId: track?.id || null,
    thumbnail: customQuery ? null : track?.thumbnail || null,
    hasHindi: hasDevanagari(sampleText),
    romanize: false,
    data,
    mode: useSynced ? 'synced' : 'plain',
    page: 0,
    liveActive: useSynced,
    isEphemeral: Boolean(ctx.isEphemeral),
    updateFn: typeof ctx.updatePanel === 'function' ? ctx.updatePanel : null,
    deleteFn: typeof ctx.deletePanel === 'function' ? ctx.deletePanel : null,
    timer: null,
    message: null,
  };

  lyricsSessions.set(sessionId, session);
  setTimeout(() => {
    stopLyricsTicker(session);
    lyricsSessions.delete(sessionId);
  }, 5 * 60 * 1000).unref();

  const built = buildLyricsEmbedAndComponents(session, player);
  const sent = await ctx.editReply(toSafeDiscordPayload(built));
  session.message = sent;
  if (!session.updateFn && sent && typeof sent.edit === 'function' && !session.isEphemeral) {
    session.updateFn = (payload) => sent.edit(payload);
  }

  if (useSynced && player && (session.updateFn || sent)) {
    startLyricsTicker(session, player, sent, { immediate: false });
  }
  return sent;
}

function toInteractionPayload(payload) {
  if (!payload || typeof payload !== 'object') return payload;
  const copy = { ...payload };
  if (copy.ephemeral) {
    copy.flags = (copy.flags || 0) | MessageFlags.Ephemeral;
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
        if ((clean.flags & MessageFlags.IsComponentsV2) === MessageFlags.IsComponentsV2) {
          await pendingStatusMsg.delete().catch(() => {});
          pendingStatusMsg = null;
          return message.reply(clean);
        }
        return pendingStatusMsg.edit(clean).catch(() => message.channel.send(clean));
      }
      return message.reply(clean);
    },
  };
}

function createControlCenterMessageContext(message) {
  let deferred = false;
  const scheduleDelete = (msg, delayMs) => {
    if (!msg) return;
    setTimeout(() => msg.delete().catch(() => {}), delayMs).unref?.();
  };

  scheduleDelete(message, 1500);

  const sendToast = async (payload, ttlMs = 4500) => {
    const clean = { ...payload };
    delete clean.ephemeral;
    const sent = await message.channel.send(clean).catch(() => null);
    scheduleDelete(sent, ttlMs);
    return sent;
  };

  return {
    isSlash: false,
    isControlCenter: true,
    args: [],
    client: message.client,
    guild: message.guild,
    guildId: message.guildId,
    channel: message.channel,
    member: message.member,
    user: message.author,
    attachments: [...message.attachments.values()],
    async defer() {
      if (!deferred) {
        deferred = true;
        await message.channel.sendTyping().catch(() => {});
      }
    },
    async reply(payload) {
      return sendToast(payload, 4500);
    },
    async editReply(payload) {
      return sendToast(payload, 4500);
    },
  };
}

async function configureControlCenterChannel(guild, targetChannel = null, { createName = null } = {}) {
  const me = guild.members.me || (await guild.members.fetchMe().catch(() => null));
  if (!me) {
    return { ok: false, reason: '❌ Could not verify my server permissions.' };
  }

  let channel = targetChannel;
  let created = false;
  let topicUpdated = false;

  if (createName) {
    if (!me.permissions.has(PermissionFlagsBits.ManageChannels)) {
      return {
        ok: false,
        reason: '❌ I need **Manage Channels** permission to create a new Control Centre channel.',
      };
    }
    const cleanName = createName
      .toLowerCase()
      .replace(/[^a-z0-9-_]/g, '-')
      .replace(/-+/g, '-')
      .replace(/^-|-$/g, '')
      .slice(0, 80) || 'viola-control-centre';

    channel = await guild.channels.create({
      name: cleanName,
      type: ChannelType.GuildText,
      topic: CONTROL_CHANNEL_TOPIC,
      reason: 'Viola Control Centre setup',
    });
    created = true;
    topicUpdated = true;
  } else {
    if (!channel || channel.type !== ChannelType.GuildText) {
      return { ok: false, reason: '❌ Please choose a standard text channel.' };
    }
    const perms = channel.permissionsFor(me);
    if (
      !perms?.has([
        PermissionFlagsBits.ViewChannel,
        PermissionFlagsBits.SendMessages,
        PermissionFlagsBits.EmbedLinks,
        PermissionFlagsBits.AttachFiles,
      ])
    ) {
      return {
        ok: false,
        reason: `❌ I need **View Channel**, **Send Messages**, **Embed Links**, and **Attach Files** in <#${channel.id}>.`,
      };
    }
    if (perms.has(PermissionFlagsBits.ManageChannels)) {
      await channel.setTopic(CONTROL_CHANNEL_TOPIC).then(() => {
        topicUpdated = true;
      }).catch(() => {});
    }
  }

  // Delete previous panel if present
  const prev = getGuildSettings(guild.id);
  if (prev.controlChannelId && prev.controlMessageId) {
    const oldCh =
      guild.channels.cache.get(prev.controlChannelId) ||
      (await guild.channels.fetch(prev.controlChannelId).catch(() => null));
    if (oldCh?.isTextBased()) {
      const oldMsg = await oldCh.messages.fetch(prev.controlMessageId).catch(() => null);
      if (oldMsg) await oldMsg.delete().catch(() => {});
    }
  }

  const player = getPlayer(guild.id);
  updateGuildSettings(guild.id, { controlChannelId: channel.id, controlMessageId: null });
  const payload = buildControlCenterPayload(guild.id, player);
  const sent = await channel.send(payload);
  updateGuildSettings(guild.id, { controlChannelId: channel.id, controlMessageId: sent.id });

  return { ok: true, channel, message: sent, created, topicUpdated };
}

async function disableControlCenter(guild) {
  const prev = getGuildSettings(guild.id);
  if (prev.controlChannelId && prev.controlMessageId) {
    const ch =
      guild.channels.cache.get(prev.controlChannelId) ||
      (await guild.channels.fetch(prev.controlChannelId).catch(() => null));
    if (ch?.isTextBased()) {
      const msg = await ch.messages.fetch(prev.controlMessageId).catch(() => null);
      if (msg) await msg.delete().catch(() => {});
    }
  }
  updateGuildSettings(guild.id, { controlChannelId: null, controlMessageId: null });
}

module.exports = {
  players,
  lyricsSessions,
  getPlayer,
  getOrCreatePlayer,
  checkDjPermission,
  ensureVoice,
  isBotOwner,
  buildStatusCard,
  savePendingSearch,
  takePendingSearch,
  buildLyricsEmbedAndComponents,
  toSafeDiscordPayload,
  stopLyricsTicker,
  startLyricsTicker,
  sendLyricsPanel,
  createInteractionContext,
  createMessageContext,
  createControlCenterMessageContext,
  configureControlCenterChannel,
  disableControlCenter,
};
