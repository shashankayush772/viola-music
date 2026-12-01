const { AttachmentBuilder, MessageFlags, PermissionFlagsBits } = require('discord.js');
const { AUDIO_QUALITIES, FILTERS } = require('../config/constants');
const { getGuildSettings, updateGuildSettings } = require('../db/database');
const { getSyncedLyricView, romanizeDevanagari } = require('../services/LyricsService');
const { renderLyricShareCard } = require('../ui/LyricCard');
const {
  buildHelpPayload,
  buildQueuePayload,
  buildSettingsPayload,
} = require('../ui/PlayerComponents');
const {
  buildLyricsEmbedAndComponents,
  checkDjPermission,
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

async function handleButtonInteraction(interaction) {
  const id = interaction.customId;

  // Queue buttons
  if (id.startsWith('queue_')) {
    const player = getPlayer(interaction.guildId);
    if (!player) return interaction.reply({ content: '❌ Queue is empty.', flags: MessageFlags.Ephemeral });

    if (id === 'queue_shuffle') {
      const vc = ensureVoice(interaction);
      if (!vc.ok) return interaction.reply({ content: vc.reason, ephemeral: true });
      player.shuffleQueue();
      return interaction.update(buildQueuePayload(player, 0));
    }
    if (id === 'queue_clear') {
      const vc = ensureVoice(interaction);
      if (!vc.ok) return interaction.reply({ content: vc.reason, ephemeral: true });
      player.queue = [];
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
      await interaction.deferUpdate().catch(() => {});
      return interaction.message.delete().catch(() => {});
    }
    if (action === 'sync') {
      if (session.liveActive) {
        stopLyricsTicker(session);
        return interaction.update(toSafeDiscordPayload(buildLyricsEmbedAndComponents(session, player)));
      } else if (player?.current) {
        await interaction.update(toSafeDiscordPayload(buildLyricsEmbedAndComponents(session, player)));
        startLyricsTicker(session, player, interaction.message);
        return interaction.message
          .edit(toSafeDiscordPayload(buildLyricsEmbedAndComponents(session, player)))
          .catch(() => {});
      }
    }
    if (action === 'mode') {
      stopLyricsTicker(session);
      session.mode = session.mode === 'synced' ? 'plain' : 'synced';
      return interaction.update(toSafeDiscordPayload(buildLyricsEmbedAndComponents(session, player)));
    }
    if (action === 'rom') {
      session.romanize = !session.romanize;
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
      return interaction.update(toSafeDiscordPayload(buildLyricsEmbedAndComponents(session, player)));
    }
    if (action === 'next') {
      session.page += 1;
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
        return interaction.editReply(buildSettingsPayload(interaction.guildId, player));
      }
      updateGuildSettings(interaction.guildId, { quality: nextMode });
    } else if (id === 'cfg_announce') {
      updateGuildSettings(interaction.guildId, { announceSongs: !settings.announceSongs });
    }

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

    return interaction.editReply({
      content: started
        ? `🎶 Now playing **${chosen.title}**`
        : `➕ Added to queue (#${player.queue.length}): **${chosen.title}**`,
      embeds: [],
      components: [],
    });
  }
}

module.exports = {
  handleButtonInteraction,
  handleSelectMenuInteraction,
};
