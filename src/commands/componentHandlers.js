const {
  ActionRowBuilder,
  AttachmentBuilder,
  MessageFlags,
  ModalBuilder,
  PermissionFlagsBits,
  TextInputBuilder,
  TextInputStyle,
} = require('discord.js');
const { AUDIO_QUALITIES, COLORS, FILTERS } = require('../config/constants');
const { getGuildSettings, updateGuildSettings } = require('../db/database');
const { getSyncedLyricView, romanizeDevanagari } = require('../services/LyricsService');
const {
  buildAudioSettingsDrawer,
  buildBotConfigDrawer,
  syncControlCenter,
} = require('../ui/ControlCenter');
const { renderLyricShareCard } = require('../ui/LyricCard');
const {
  buildHelpPayload,
  buildQueuePayload,
  buildSettingsPayload,
} = require('../ui/PlayerComponents');
const {
  buildLyricsEmbedAndComponents,
  buildStatusCard,
  checkDjPermission,
  configureControlCenterChannel,
  disableControlCenter,
  ensureVoice,
  getOrCreatePlayer,
  getPlayer,
  lyricsSessions,
  sendLyricsPanel,
  startLyricsTicker,
  stopLyricsTicker,
  takePendingSearch,
  toSafeDiscordPayload,
} = require('./helpers');

function stripEphemeralForUpdate(payload) {
  const copy = { ...payload };
  delete copy.ephemeral;
  return copy;
}

function toReplyPayload(payload) {
  const copy = { ...payload };
  if (copy.ephemeral) {
    copy.flags = (copy.flags || 0) | MessageFlags.Ephemeral;
  }
  delete copy.ephemeral;
  return copy;
}

async function handleControlCenterButton(interaction) {
  const id = interaction.customId;
  const guildId = interaction.guildId;

  // Setup card buttons (admin only)
  if (id === 'cc_setup_create' || id === 'cc_setup_disable') {
    if (
      !interaction.member.permissions.has(PermissionFlagsBits.ManageGuild) &&
      !interaction.member.permissions.has(PermissionFlagsBits.ManageChannels)
    ) {
      return interaction.reply(
        toReplyPayload(
          buildStatusCard('🔒 Requires **Manage Server** or **Manage Channels** permission.', COLORS.ERROR, {
            ephemeral: true,
          })
        )
      );
    }

    await interaction.deferUpdate();
    if (id === 'cc_setup_create') {
      const res = await configureControlCenterChannel(interaction.guild, null, {
        createName: 'viola-control-centre',
      });
      if (!res.ok) {
        return interaction.editReply(stripEphemeralForUpdate(buildStatusCard(res.reason, COLORS.ERROR)));
      }
      return interaction.editReply(
        stripEphemeralForUpdate(
          buildStatusCard(
            `✅ Created <#${res.channel.id}> and launched **Viola Control Centre**!\n-# description auto-written • type any song there to play`,
            COLORS.SUCCESS
          )
        )
      );
    }

    await disableControlCenter(interaction.guild);
    return interaction.editReply(
      stripEphemeralForUpdate(
        buildStatusCard('🗑️ Viola Control Centre has been disabled.', COLORS.WARNING)
      )
    );
  }

  // Bot Configuration drawer & actions (admin only)
  if (id === 'cc_bot_config' || id.startsWith('cc_cfg_')) {
    if (
      !interaction.member.permissions.has(PermissionFlagsBits.ManageGuild) &&
      !interaction.member.permissions.has(PermissionFlagsBits.ManageChannels)
    ) {
      return interaction.reply(
        toReplyPayload(
          buildStatusCard('🔒 Bot Configuration requires **Manage Server** permission.', COLORS.ERROR, {
            ephemeral: true,
          })
        )
      );
    }

    const player = getPlayer(guildId);
    if (id === 'cc_bot_config') {
      return interaction.reply(toReplyPayload(buildBotConfigDrawer(guildId, player)));
    }

    if (id === 'cc_cfg_prefix_modal') {
      const settings = getGuildSettings(guildId);
      const modal = new ModalBuilder()
        .setCustomId('cc_modal_prefix')
        .setTitle('Change Server Prefix')
        .addComponents(
          new ActionRowBuilder().addComponents(
            new TextInputBuilder()
              .setCustomId('prefix_symbol')
              .setLabel('New Prefix (1–5 characters)')
              .setStyle(TextInputStyle.Short)
              .setMinLength(1)
              .setMaxLength(5)
              .setValue(settings.prefix || '!')
              .setRequired(true)
          )
        );
      return interaction.showModal(modal);
    }

    if (id === 'cc_cfg_reanchor') {
      await interaction.deferUpdate();
      await syncControlCenter(interaction.client, guildId, getPlayer, { recreate: true });
      return interaction.followUp(
        toReplyPayload(
          buildStatusCard('🔄 Re-anchored the Control Centre panel cleanly at the bottom!', COLORS.SUCCESS, {
            ephemeral: true,
          })
        )
      );
    }

    const cur = getGuildSettings(guildId);
    if (id === 'cc_cfg_vcstatus') {
      updateGuildSettings(guildId, { vcStatusEnabled: !cur.vcStatusEnabled });
      if (player) await player.syncVoiceStatus();
    } else if (id === 'cc_cfg_announce') {
      updateGuildSettings(guildId, { announceSongs: !cur.announceSongs });
    } else if (id === 'cc_cfg_dj_clear') {
      updateGuildSettings(guildId, { djRoleId: null });
    }

    syncControlCenter(interaction.client, guildId, getPlayer).catch(() => {});
    return interaction.update(stripEphemeralForUpdate(buildBotConfigDrawer(guildId, player)));
  }

  // Queue & Lyrics from Control Centre (ephemeral, no VC lock required)
  if (id === 'cc_queue') {
    const player = getPlayer(guildId);
    if (!player || (!player.current && player.queue.length === 0)) {
      return interaction.reply({ content: '❌ Queue is empty.', flags: MessageFlags.Ephemeral });
    }
    return interaction.reply({ ...buildQueuePayload(player, 0), flags: MessageFlags.Ephemeral });
  }

  if (id === 'cc_lyrics') {
    const player = getPlayer(guildId);
    if (!player?.current) {
      return interaction.reply({ content: '❌ Nothing is currently playing.', flags: MessageFlags.Ephemeral });
    }
    const ctx = {
      guildId,
      isEphemeral: true,
      defer: () => interaction.deferReply({ flags: MessageFlags.Ephemeral }),
      reply: (p) => interaction.reply(toReplyPayload({ ...p, ephemeral: true })),
      editReply: (p) => interaction.editReply(stripEphemeralForUpdate(p)),
      updatePanel: (p) => interaction.editReply(stripEphemeralForUpdate(p)),
      deletePanel: () => interaction.deleteReply().catch(() => {}),
    };
    return sendLyricsPanel(ctx, player, null);
  }

  // Allow disabling 24/7 even outside VC, or verify VC/DJ for playback controls
  const settings = getGuildSettings(guildId);
  if (id === 'cc_247' && settings.stay247 && !interaction.member?.voice?.channel) {
    if (!checkDjPermission(interaction.member, interaction.guild)) {
      return interaction.reply({ content: '🎛️ You need the DJ role to toggle 24/7 mode.', flags: MessageFlags.Ephemeral });
    }
    await interaction.deferUpdate();
    updateGuildSettings(guildId, { stay247: false, voiceChannelId: null, textChannelId: null });
    const player = getPlayer(guildId);
    if (player) player.stay247 = false;
    await syncControlCenter(interaction.client, guildId, getPlayer);
    return;
  }

  const vcCheck = ensureVoice(interaction);
  if (!vcCheck.ok) {
    return interaction.reply({ content: vcCheck.reason, flags: MessageFlags.Ephemeral });
  }
  if (!checkDjPermission(interaction.member, interaction.guild)) {
    return interaction.reply({ content: '🎛️ You need the DJ role to use player controls.', flags: MessageFlags.Ephemeral });
  }

  const player = getPlayer(guildId);

  // Audio FX drawer & quick tweaks
  if (id === 'cc_audio_fx' || id.startsWith('cc_fx_')) {
    if (id === 'cc_audio_fx') {
      return interaction.reply(toReplyPayload(buildAudioSettingsDrawer(guildId, player)));
    }
    if (!player) {
      return interaction.reply({ content: '🔊 Play a song first to adjust live Audio FX.', flags: MessageFlags.Ephemeral });
    }
    if (id === 'cc_fx_modal') {
      const modal = new ModalBuilder()
        .setCustomId('cc_modal_fx')
        .setTitle('Custom Audio Settings')
        .addComponents(
          new ActionRowBuilder().addComponents(
            new TextInputBuilder()
              .setCustomId('fx_speed')
              .setLabel('Speed multiplier (0.5 to 2.0)')
              .setStyle(TextInputStyle.Short)
              .setValue(String(player.speed))
              .setRequired(true)
          ),
          new ActionRowBuilder().addComponents(
            new TextInputBuilder()
              .setCustomId('fx_pitch')
              .setLabel('Pitch multiplier (0.5 to 2.0)')
              .setStyle(TextInputStyle.Short)
              .setValue(String(player.pitch))
              .setRequired(true)
          ),
          new ActionRowBuilder().addComponents(
            new TextInputBuilder()
              .setCustomId('fx_bass')
              .setLabel('Custom Bass Gain dB (-15 to 20)')
              .setStyle(TextInputStyle.Short)
              .setValue(String(player.bassGain))
              .setRequired(true)
          )
        );
      return interaction.showModal(modal);
    }

    if (id === 'cc_fx_bass_down') {
      await player.applyCustomAudio({ bassGain: Math.max(-15, player.bassGain - 3) });
    } else if (id === 'cc_fx_bass_up') {
      await player.applyCustomAudio({ bassGain: Math.min(20, player.bassGain + 3) });
    } else if (id === 'cc_fx_speed_down') {
      await player.applyCustomAudio({ speed: Number(Math.max(0.5, player.speed - 0.1).toFixed(2)) });
    } else if (id === 'cc_fx_speed_up') {
      await player.applyCustomAudio({ speed: Number(Math.min(2.0, player.speed + 0.1).toFixed(2)) });
    } else if (id === 'cc_fx_reset') {
      player.speed = 1.0;
      player.pitch = 1.0;
      player.bassGain = 0;
      await player.applyFilter('off');
    }

    syncControlCenter(interaction.client, guildId, getPlayer).catch(() => {});
    return interaction.update(stripEphemeralForUpdate(buildAudioSettingsDrawer(guildId, player)));
  }

  // Settings & idle-safe controls on main Control Centre card
  if (id === 'cc_voldown' || id === 'cc_volup') {
    await interaction.deferUpdate();
    const delta = id === 'cc_voldown' ? -10 : 10;
    const nextVol = player
      ? player.setVolume(player.volume + delta)
      : Math.max(0, Math.min(200, (settings.defaultVolume ?? 100) + delta));
    updateGuildSettings(guildId, { defaultVolume: nextVol });
    await syncControlCenter(interaction.client, guildId, getPlayer);
    return;
  }

  if (id === 'cc_autoplay') {
    await interaction.deferUpdate();
    const next = !(player ? player.autoplay : settings.autoplay);
    updateGuildSettings(guildId, { autoplay: next });
    if (player) player.autoplay = next;
    await syncControlCenter(interaction.client, guildId, getPlayer);
    return;
  }

  if (id === 'cc_247') {
    await interaction.deferUpdate();
    const next = !settings.stay247;
    if (next) {
      const p = getOrCreatePlayer(interaction.client, guildId);
      await p.connect(vcCheck.voiceChannel, settings.controlChannelId || interaction.channelId);
      p.stay247 = true;
    } else if (player) {
      player.stay247 = false;
    }
    updateGuildSettings(guildId, {
      stay247: next,
      voiceChannelId: next ? vcCheck.voiceChannel.id : null,
      textChannelId: next ? settings.controlChannelId || interaction.channelId : null,
    });
    await syncControlCenter(interaction.client, guildId, getPlayer);
    return;
  }

  if (id === 'cc_quality') {
    await interaction.deferUpdate();
    const order = Object.keys(AUDIO_QUALITIES);
    const curMode = player?.quality || settings.quality || 'hifi';
    const nextMode = order[(order.indexOf(curMode) + 1) % order.length];
    if (player) {
      await player.applyCustomAudio({ quality: nextMode });
    } else {
      updateGuildSettings(guildId, { quality: nextMode });
    }
    await syncControlCenter(interaction.client, guildId, getPlayer);
    return;
  }

  // Active playback transport controls
  if (!player) {
    return interaction.reply({ content: '❌ Nothing is currently playing.', flags: MessageFlags.Ephemeral });
  }

  await interaction.deferUpdate();

  switch (id) {
    case 'cc_prev':
      await player.previous();
      break;
    case 'cc_pause':
      await player.togglePause();
      break;
    case 'cc_skip':
      await player.skip();
      break;
    case 'cc_stop':
      await player.stop({ disconnectIfNot247: true });
      break;
    case 'cc_loop':
      player.cycleLoop();
      await player.refreshNowPlayingMessage(false);
      break;
    case 'cc_shuffle':
      player.shuffleQueue();
      await player.refreshNowPlayingMessage(false);
      break;
    default:
      break;
  }

  await syncControlCenter(interaction.client, guildId, getPlayer);
}

async function handleButtonInteraction(interaction) {
  const id = interaction.customId;

  if (id.startsWith('cc_')) {
    return handleControlCenterButton(interaction);
  }

  // Queue buttons
  if (id.startsWith('queue_')) {
    const player = getPlayer(interaction.guildId);
    if (!player) return interaction.reply({ content: '❌ Queue is empty.', flags: MessageFlags.Ephemeral });

    if (id === 'queue_shuffle') {
      const vc = ensureVoice(interaction);
      if (!vc.ok) return interaction.reply({ content: vc.reason, ephemeral: true });
      player.shuffleQueue();
      syncControlCenter(interaction.client, interaction.guildId, getPlayer).catch(() => {});
      return interaction.update(buildQueuePayload(player, 0));
    }
    if (id === 'queue_clear') {
      const vc = ensureVoice(interaction);
      if (!vc.ok) return interaction.reply({ content: vc.reason, ephemeral: true });
      player.queue = [];
      syncControlCenter(interaction.client, interaction.guildId, getPlayer).catch(() => {});
      return interaction.update(buildQueuePayload(player, 0));
    }
    if (id.startsWith('queue_page_')) {
      const page = Number.parseInt(id.replace('queue_page_', ''), 10) || 0;
      return interaction.update(buildQueuePayload(player, page));
    }
  }

  // Lyrics buttons
  if (id.startsWith('lyr_')) {
    const parts = id.split('_');
    const action = parts[1];
    const sessionId = parts.slice(2).join('_');
    const session = lyricsSessions.get(sessionId);
    if (!session) {
      return interaction.reply({
        content: '📜 Lyrics panel expired — run `/lyrics` again.',
        flags: MessageFlags.Ephemeral,
      });
    }
    const player = getPlayer(interaction.guildId);

    if (action === 'close') {
      stopLyricsTicker(session);
      if (player) player.onLyricSyncNeeded = null;
      lyricsSessions.delete(sessionId);
      if (session.isEphemeral) {
        await interaction.deferUpdate().catch(() => {});
        const deleted = await interaction.deleteReply().then(() => true).catch(() => false);
        if (!deleted && session.deleteFn) {
          const origDeleted = await session.deleteFn().then(() => true).catch(() => false);
          if (!origDeleted) {
            await interaction
              .editReply(
                stripEphemeralForUpdate(
                  buildStatusCard('-# 📜 lyrics closed — click **Dismiss message** below', COLORS.DARK)
                )
              )
              .catch(() => {});
          }
        }
        return;
      }
      await interaction.deferUpdate().catch(() => {});
      return interaction.message.delete().catch(() => {});
    }
    if (action === 'sync') {
      if (session.isEphemeral) {
        session.updateFn = (p) => interaction.editReply(stripEphemeralForUpdate(p));
      }
      if (session.liveActive) {
        stopLyricsTicker(session);
        return interaction.update(toSafeDiscordPayload(buildLyricsEmbedAndComponents(session, player)));
      }
      if (player?.current) {
        session.liveActive = true;
        session.mode = 'synced';
        const res = await interaction.update(
          toSafeDiscordPayload(buildLyricsEmbedAndComponents(session, player))
        );
        startLyricsTicker(session, player, session.message || interaction.message, { immediate: false });
        return res;
      }
    }
    if (action === 'mode') {
      stopLyricsTicker(session);
      session.mode = session.mode === 'synced' ? 'plain' : 'synced';
      if (session.isEphemeral) {
        session.updateFn = (p) => interaction.editReply(stripEphemeralForUpdate(p));
      }
      return interaction.update(toSafeDiscordPayload(buildLyricsEmbedAndComponents(session, player)));
    }
    if (action === 'rom') {
      session.romanize = !session.romanize;
      if (session.isEphemeral) {
        session.updateFn = (p) => interaction.editReply(stripEphemeralForUpdate(p));
      }
      return interaction.update(toSafeDiscordPayload(buildLyricsEmbedAndComponents(session, player)));
    }
    if (action === 'card') {
      await interaction.deferReply({ flags: MessageFlags.Ephemeral });
      let cardLines = [];
      if (session.data.synced.length > 0 && player?.current) {
        const view = getSyncedLyricView(session.data.synced, player.getElapsedMs(), {
          romanize: session.romanize,
        });
        cardLines = view.cardLines;
      } else {
        const src = session.romanize
          ? romanizeDevanagari(session.data.plain || '')
          : session.data.plain || '';
        cardLines = src
          .split(/\r?\n/)
          .filter(Boolean)
          .slice(0, 4)
          .map((t, i) => ({ text: t, active: i === 0, past: false }));
      }
      const buf = await renderLyricShareCard({
        title: session.data.title,
        artist: session.data.artist,
        thumbnail: session.thumbnail,
        lines: cardLines,
      });
      return interaction.editReply({
        files: [new AttachmentBuilder(buf, { name: 'viola-lyrics.png' })],
      });
    }
    if (action === 'prev') {
      session.page = Math.max(0, session.page - 1);
      if (session.isEphemeral) {
        session.updateFn = (p) => interaction.editReply(stripEphemeralForUpdate(p));
      }
      return interaction.update(toSafeDiscordPayload(buildLyricsEmbedAndComponents(session, player)));
    }
    if (action === 'next') {
      session.page += 1;
      if (session.isEphemeral) {
        session.updateFn = (p) => interaction.editReply(stripEphemeralForUpdate(p));
      }
      return interaction.update(toSafeDiscordPayload(buildLyricsEmbedAndComponents(session, player)));
    }
  }

  // Settings panel buttons
  if (id.startsWith('cfg_')) {
    if (!interaction.member.permissions.has(PermissionFlagsBits.ManageGuild)) {
      return interaction.reply({ content: '❌ Requires **Manage Server** permission.', ephemeral: true });
    }
    const settings = getGuildSettings(interaction.guildId);
    const player = getPlayer(interaction.guildId);

    if (id === 'cfg_247') {
      const next = !settings.stay247;
      const vc = interaction.member.voice?.channel;
      if (next && !vc) {
        return interaction.reply({ content: '🔊 Join a voice channel first to lock 24/7 mode.', ephemeral: true });
      }
      if (next && vc) {
        const p = getOrCreatePlayer(interaction.client, interaction.guildId);
        await p.connect(vc, interaction.channelId);
        p.stay247 = true;
      } else if (player) {
        player.stay247 = false;
      }
      updateGuildSettings(interaction.guildId, {
        stay247: next,
        voiceChannelId: next ? vc.id : null,
        textChannelId: next ? interaction.channelId : null,
      });
    } else if (id === 'cfg_vcstatus') {
      updateGuildSettings(interaction.guildId, { vcStatusEnabled: !settings.vcStatusEnabled });
      if (player) await player.syncVoiceStatus();
    } else if (id === 'cfg_autoplay') {
      const next = !settings.autoplay;
      updateGuildSettings(interaction.guildId, { autoplay: next });
      if (player) player.autoplay = next;
    } else if (id === 'cfg_quality') {
      const order = Object.keys(AUDIO_QUALITIES);
      const nextMode = order[(order.indexOf(settings.quality) + 1) % order.length];
      if (player) {
        await interaction.deferUpdate();
        await player.applyCustomAudio({ quality: nextMode });
        syncControlCenter(interaction.client, interaction.guildId, getPlayer).catch(() => {});
        return interaction.editReply(buildSettingsPayload(interaction.guildId, player));
      }
      updateGuildSettings(interaction.guildId, { quality: nextMode });
    } else if (id === 'cfg_announce') {
      updateGuildSettings(interaction.guildId, { announceSongs: !settings.announceSongs });
    }

    syncControlCenter(interaction.client, interaction.guildId, getPlayer).catch(() => {});
    return interaction.update(buildSettingsPayload(interaction.guildId, getPlayer(interaction.guildId)));
  }

  // Now Playing transport & player buttons
  if (id.startsWith('np_')) {
    const player = getPlayer(interaction.guildId);
    if (!player?.current) {
      return interaction.reply({ content: '❌ Nothing is currently playing.', flags: MessageFlags.Ephemeral });
    }

    // Queue & Lyrics can be viewed without DJ lock
    if (id === 'np_queue') {
      return interaction.reply({ ...buildQueuePayload(player, 0), ephemeral: true });
    }
    if (id === 'np_lyrics') {
      const ctx = {
        guildId: interaction.guildId,
        defer: () => interaction.deferReply({ ephemeral: false }),
        reply: (p) => interaction.reply(p),
        editReply: (p) => interaction.editReply(p),
      };
      return sendLyricsPanel(ctx, player, null);
    }

    const vcCheck = ensureVoice(interaction);
    if (!vcCheck.ok) return interaction.reply({ content: vcCheck.reason, ephemeral: true });
    if (!checkDjPermission(interaction.member, interaction.guild)) {
      return interaction.reply({ content: '🎛️ You need the DJ role to use player controls.', ephemeral: true });
    }

    await interaction.deferUpdate();

    switch (id) {
      case 'np_prev':
        await player.previous();
        break;
      case 'np_pause':
        await player.togglePause();
        break;
      case 'np_skip':
        await player.skip();
        break;
      case 'np_forward':
        await player.seek(player.getElapsedMs() / 1000 + 10);
        break;
      case 'np_loop':
        player.cycleLoop();
        await player.refreshNowPlayingMessage(false);
        break;
      case 'np_stop':
        await player.stop({ disconnectIfNot247: true });
        break;
      case 'np_shuffle':
        player.shuffleQueue();
        await player.refreshNowPlayingMessage(false);
        break;
      case 'np_voldown':
        player.setVolume(player.volume - 10);
        await player.refreshNowPlayingMessage(false);
        break;
      case 'np_volup':
        player.setVolume(player.volume + 10);
        await player.refreshNowPlayingMessage(false);
        break;
      case 'np_autoplay':
        player.autoplay = !player.autoplay;
        updateGuildSettings(interaction.guildId, { autoplay: player.autoplay });
        await player.refreshNowPlayingMessage(false);
        break;
      case 'np_vcstatus': {
        const cur = getGuildSettings(interaction.guildId);
        updateGuildSettings(interaction.guildId, { vcStatusEnabled: !cur.vcStatusEnabled });
        await player.syncVoiceStatus();
        await player.refreshNowPlayingMessage(false);
        break;
      }
      case 'np_filter_reset':
        player.speed = 1.0;
        player.pitch = 1.0;
        player.bassGain = 0;
        await player.applyFilter('off');
        break;
      default:
        break;
    }
  }
}

async function handleSelectMenuInteraction(interaction) {
  const id = interaction.customId;

  if (id === 'cc_setup_pick_channel') {
    if (
      !interaction.member.permissions.has(PermissionFlagsBits.ManageGuild) &&
      !interaction.member.permissions.has(PermissionFlagsBits.ManageChannels)
    ) {
      return interaction.reply(
        toReplyPayload(
          buildStatusCard('🔒 Requires **Manage Server** or **Manage Channels** permission.', COLORS.ERROR, {
            ephemeral: true,
          })
        )
      );
    }

    const channel = interaction.channels?.first() || interaction.guild.channels.cache.get(interaction.values[0]);
    await interaction.deferUpdate();
    const res = await configureControlCenterChannel(interaction.guild, channel);
    if (!res.ok) {
      return interaction.editReply(stripEphemeralForUpdate(buildStatusCard(res.reason, COLORS.ERROR)));
    }
    const note = res.topicUpdated
      ? '-# channel description auto-written • drop any song there to play'
      : '-# panel live (grant Manage Channels to auto-write the channel description)';
    return interaction.editReply(
      stripEphemeralForUpdate(
        buildStatusCard(
          `✅ **Viola Control Centre** configured in <#${res.channel.id}>!\n${note}`,
          COLORS.SUCCESS
        )
      )
    );
  }

  if (id === 'cc_filter_select') {
    const vcCheck = ensureVoice(interaction);
    if (!vcCheck.ok) return interaction.reply({ content: vcCheck.reason, flags: MessageFlags.Ephemeral });
    if (!checkDjPermission(interaction.member, interaction.guild)) {
      return interaction.reply({ content: '🎛️ You need the DJ role to switch filters.', flags: MessageFlags.Ephemeral });
    }
    const filterId = interaction.values[0];
    if (!FILTERS[filterId]) {
      return interaction.reply({ content: '❌ Unknown filter.', flags: MessageFlags.Ephemeral });
    }
    const player = getPlayer(interaction.guildId);
    if (!player?.current) {
      return interaction.reply({ content: '🔊 Play a song first, then switch filters live!', flags: MessageFlags.Ephemeral });
    }
    await interaction.deferUpdate();
    await player.applyFilter(filterId);
    await syncControlCenter(interaction.client, interaction.guildId, getPlayer);
    return interaction.followUp({
      content: `${FILTERS[filterId].emoji} Applied **${FILTERS[filterId].name}** filter!`,
      flags: MessageFlags.Ephemeral,
    });
  }

  if (id === 'help_category') {
    const settings = getGuildSettings(interaction.guildId);
    return interaction.update(buildHelpPayload(settings.prefix, interaction.values[0]));
  }

  if (id === 'np_filter_select') {
    const vcCheck = ensureVoice(interaction);
    if (!vcCheck.ok) return interaction.reply({ content: vcCheck.reason, ephemeral: true });
    if (!checkDjPermission(interaction.member, interaction.guild)) {
      return interaction.reply({ content: '🎛️ You need the DJ role to switch filters.', ephemeral: true });
    }
    const player = getPlayer(interaction.guildId);
    if (!player?.current) return interaction.reply({ content: '❌ Nothing is playing.', ephemeral: true });

    const filterId = interaction.values[0];
    if (!FILTERS[filterId]) return interaction.reply({ content: '❌ Unknown filter.', ephemeral: true });

    await interaction.deferUpdate();
    await player.applyFilter(filterId);
    return interaction.followUp({
      content: `${FILTERS[filterId].emoji} Applied **${FILTERS[filterId].name}** filter!`,
      ephemeral: true,
    });
  }

  if (id.startsWith('search_pick_')) {
    const vcCheck = ensureVoice(interaction);
    if (!vcCheck.ok) return interaction.reply({ content: vcCheck.reason, ephemeral: true });

    const searchKey = id.replace('search_pick_', '');
    const results = takePendingSearch(searchKey);
    if (!results) {
      return interaction.reply({ content: '⌛ Search results expired — please run `/search` again.', ephemeral: true });
    }

    const idx = Number.parseInt(interaction.values[0], 10);
    const chosen = results[idx];
    if (!chosen) return interaction.reply({ content: '❌ Invalid selection.', ephemeral: true });

    await interaction.deferUpdate();
    const player = getOrCreatePlayer(interaction.client, interaction.guildId);
    await player.connect(vcCheck.voiceChannel, interaction.channelId);
    player.enqueue([chosen]);
    const started = await player.playNextIfIdle();
    if (!started) {
      syncControlCenter(interaction.client, interaction.guildId, getPlayer).catch(() => {});
    }

    return interaction.editReply({
      content: started
        ? `🎶 Now playing **${chosen.title}**`
        : `➕ Added to queue (#${player.queue.length}): **${chosen.title}**`,
      embeds: [],
      components: [],
    });
  }
}

async function handleModalSubmitInteraction(interaction) {
  const id = interaction.customId;
  const guildId = interaction.guildId;

  if (id === 'cc_modal_prefix') {
    if (
      !interaction.member.permissions.has(PermissionFlagsBits.ManageGuild) &&
      !interaction.member.permissions.has(PermissionFlagsBits.ManageChannels)
    ) {
      return interaction.reply({ content: '🔒 Requires **Manage Server** permission.', flags: MessageFlags.Ephemeral });
    }
    const symbol = (interaction.fields.getTextInputValue('prefix_symbol') || '').trim();
    if (!symbol || symbol.length > 5) {
      return interaction.reply({ content: '❌ Provide a valid prefix (1–5 characters).', flags: MessageFlags.Ephemeral });
    }
    updateGuildSettings(guildId, { prefix: symbol });
    await syncControlCenter(interaction.client, guildId, getPlayer);
    return interaction.reply(
      toReplyPayload(
        buildStatusCard(`✅ Server prefix changed to \`${symbol}\`.`, COLORS.SUCCESS, { ephemeral: true })
      )
    );
  }

  if (id === 'cc_modal_fx') {
    const vcCheck = ensureVoice(interaction);
    if (!vcCheck.ok) return interaction.reply({ content: vcCheck.reason, flags: MessageFlags.Ephemeral });
    if (!checkDjPermission(interaction.member, interaction.guild)) {
      return interaction.reply({ content: '🎛️ You need the DJ role to adjust Audio FX.', flags: MessageFlags.Ephemeral });
    }
    const player = getPlayer(guildId);
    if (!player) {
      return interaction.reply({ content: '❌ Nothing is playing.', flags: MessageFlags.Ephemeral });
    }

    const rawSpeed = Number.parseFloat(interaction.fields.getTextInputValue('fx_speed'));
    const rawPitch = Number.parseFloat(interaction.fields.getTextInputValue('fx_pitch'));
    const rawBass = Number.parseInt(interaction.fields.getTextInputValue('fx_bass'), 10);

    const speed = Number.isFinite(rawSpeed) ? Math.max(0.5, Math.min(2.0, Number(rawSpeed.toFixed(2)))) : player.speed;
    const pitch = Number.isFinite(rawPitch) ? Math.max(0.5, Math.min(2.0, Number(rawPitch.toFixed(2)))) : player.pitch;
    const bassGain = Number.isFinite(rawBass) ? Math.max(-15, Math.min(20, rawBass)) : player.bassGain;

    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    await player.applyCustomAudio({ speed, pitch, bassGain });
    await syncControlCenter(interaction.client, guildId, getPlayer);
    return interaction.editReply(
      stripEphemeralForUpdate(
        buildStatusCard(
          `🎚️ Applied custom audio: speed **${speed}x** • pitch **${pitch}x** • bass **${bassGain >= 0 ? `+${bassGain}` : bassGain} dB**`,
          COLORS.ACCENT
        )
      )
    );
  }
}

module.exports = {
  handleButtonInteraction,
  handleSelectMenuInteraction,
  handleModalSubmitInteraction,
};
