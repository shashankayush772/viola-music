const {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  EmbedBuilder,
  OAuth2Scopes,
  PermissionFlagsBits,
  StringSelectMenuBuilder,
} = require('discord.js');
const {
  formatDuration,
  parseTimeToSeconds,
  resolveInput,
  searchTracks,
} = require('../audio/Resolver');
const { AUDIO_QUALITIES, COLORS, FILTERS } = require('../config/constants');
const {
  addNoPrefixUser,
  getGuildSettings,
  getNoPrefixUsers,
  removeNoPrefixUser,
  updateGuildSettings,
} = require('../db/database');
const {
  buildHelpPayload,
  buildNowPlayingPayload,
  buildQueuePayload,
  buildSettingsPayload,
} = require('../ui/PlayerComponents');
const {
  buildSetupPromptPayload,
  syncControlCenter,
} = require('../ui/ControlCenter');
const {
  buildStatusCard,
  checkDjPermission,
  configureControlCenterChannel,
  disableControlCenter,
  ensureVoice,
  getOrCreatePlayer,
  getPlayer,
  isBotOwner,
  players,
  savePendingSearch,
  sendLyricsPanel,
} = require('./helpers');

const PREFIX_ALIASES = {
  p: 'play',
  ins: 'insert',
  pt: 'playtop',
  find: 'search',
  s: 'skip',
  prev: 'previous',
  back: 'previous',
  np: 'nowplaying',
  q: 'queue',
  f: 'filter',
  filters: 'filter',
  bb: 'bassboost',
  vol: 'volume',
  v: 'volume',
  ly: 'lyrics',
  ap: 'autoplay',
  cfg: 'settings',
  cc: 'setup',
  controlcenter: 'setup',
  controlcentre: 'setup',
  botinfo: 'about',
  info: 'about',
  inv: 'invite',
  inviite: 'invite',
  h: 'help',
  nopre: 'noprefix',
};

function buildInviteUrl(client) {
  return client.generateInvite({
    scopes: [OAuth2Scopes.Bot, OAuth2Scopes.ApplicationsCommands],
    permissions: [
      PermissionFlagsBits.ViewChannel,
      PermissionFlagsBits.SendMessages,
      PermissionFlagsBits.ReadMessageHistory,
      PermissionFlagsBits.EmbedLinks,
      PermissionFlagsBits.AttachFiles,
      PermissionFlagsBits.UseExternalEmojis,
      PermissionFlagsBits.ManageChannels,
      PermissionFlagsBits.ManageMessages,
      PermissionFlagsBits.Connect,
      PermissionFlagsBits.Speak,
      PermissionFlagsBits.UseVAD,
      PermissionFlagsBits.SetVoiceChannelStatus,
    ],
  });
}

async function handleEnqueueFlow(ctx, query, attachment, { insertNext = false, playImmediately = false } = {}) {
  const vcCheck = ensureVoice(ctx);
  if (!vcCheck.ok) return ctx.reply({ content: vcCheck.reason, ephemeral: true });

  const settings = getGuildSettings(ctx.guildId);
  if (settings.djRoleId && !checkDjPermission(ctx.member, ctx.guild)) {
    return ctx.reply({ content: `🎛️ You need the <@&${settings.djRoleId}> role to use music commands.`, ephemeral: true });
  }

  await ctx.defer();

  let resolved;
  try {
    resolved = await resolveInput(query, ctx.user, attachment);
  } catch (err) {
    return ctx.editReply({ content: `❌ Failed to load track: \`${err.message}\`` });
  }

  if (!resolved.tracks || resolved.tracks.length === 0) {
    return ctx.editReply({ content: '😔 No matching tracks found.' });
  }

  const player = getOrCreatePlayer(ctx.client, ctx.guildId);
  await player.connect(vcCheck.voiceChannel, ctx.channel.id);

  if (playImmediately) {
    const first = resolved.tracks[0];
    if (resolved.tracks.length > 1) {
      player.enqueue(resolved.tracks.slice(1), { insertNext: true });
    }
    if (player.current) {
      player.queue.unshift(player.current);
    }
    await player.startTrack(first, 0);
    return ctx.editReply({
      content: `⚡ Playing immediately: **${first.title}**`,
    });
  }

  player.enqueue(resolved.tracks, { insertNext });
  const started = await player.playNextIfIdle();
  if (!started) {
    syncControlCenter(ctx.client, ctx.guildId, getPlayer).catch(() => {});
  }

  if (resolved.type === 'playlist') {
    return ctx.editReply({
      content: `📑 Queued **${resolved.tracks.length}** tracks from **${resolved.playlistTitle}**${started ? ' — starting playback!' : ''}`,
    });
  }

  const track = resolved.tracks[0];
  if (started) {
    return ctx.editReply({
      content: `🎶 Now playing **${track.title}** (\`${track.qualityLabel}\`)`,
    });
  }

  return ctx.editReply({
    content: insertNext
      ? `⏭️ Inserted next: **${track.title}** \`[${track.isLive ? 'LIVE' : formatDuration(track.durationSec)}]\``
      : `➕ Added to queue (#${player.queue.length}): **${track.title}** \`[${track.isLive ? 'LIVE' : formatDuration(track.durationSec)}]\``,
  });
}

const commandHandlers = {
  async play(ctx, opts) {
    const query = opts.getString('query') || opts.rest();
    if (!query) {
      return ctx.reply({ content: '❌ Provide a song name or URL!', ephemeral: true });
    }
    return handleEnqueueFlow(ctx, query, null);
  },

  async insert(ctx, opts) {
    const query = opts.getString('query') || opts.rest();
    if (!query) return ctx.reply({ content: '❌ Provide a song name or URL!', ephemeral: true });
    return handleEnqueueFlow(ctx, query, null, { insertNext: true });
  },

  async playtop(ctx, opts) {
    const query = opts.getString('query') || opts.rest();
    if (!query) return ctx.reply({ content: '❌ Provide a song name or URL!', ephemeral: true });
    return handleEnqueueFlow(ctx, query, null, { playImmediately: true });
  },

  async search(ctx, opts) {
    const vcCheck = ensureVoice(ctx);
    if (!vcCheck.ok) return ctx.reply({ content: vcCheck.reason, ephemeral: true });
    const query = opts.getString('query') || opts.rest();
    if (!query) return ctx.reply({ content: '❌ Provide something to search!', ephemeral: true });

    await ctx.defer();
    const results = await searchTracks(query, 5, ctx.user);
    if (results.length === 0) {
      return ctx.editReply({ content: `😔 No results found for **${query}**.` });
    }

    const searchKey = savePendingSearch(ctx.user.id, results);
    const embed = new EmbedBuilder()
      .setColor(COLORS.ACCENT)
      .setTitle(`🔎 Search results for "${query}"`)
      .setDescription(
        results
          .map(
            (t, i) =>
              `**${i + 1}.** ${t.title.slice(0, 60)} — *${t.artist.slice(0, 28)}* \`[${t.isLive ? 'LIVE' : formatDuration(t.durationSec)}]\``
          )
          .join('\n')
      );

    const menu = new StringSelectMenuBuilder()
      .setCustomId(`search_pick_${searchKey}`)
      .setPlaceholder('Choose a track to play...')
      .addOptions(
        results.map((t, i) => ({
          label: `${i + 1}. ${t.title}`.slice(0, 100),
          description: `${t.artist} • ${t.isLive ? 'LIVE' : formatDuration(t.durationSec)}`.slice(0, 100),
          value: String(i),
        }))
      );

    return ctx.editReply({
      embeds: [embed],
      components: [new ActionRowBuilder().addComponents(menu)],
    });
  },

  async pause(ctx) {
    const vcCheck = ensureVoice(ctx);
    if (!vcCheck.ok) return ctx.reply({ content: vcCheck.reason, ephemeral: true });
    const player = getPlayer(ctx.guildId);
    if (!player?.current) return ctx.reply({ content: '❌ Nothing is playing.', ephemeral: true });
    if (player.paused) return ctx.reply({ content: '⏸️ Already paused.', ephemeral: true });
    await player.togglePause();
    return ctx.reply({ content: `⏸️ Paused **${player.current.title}**` });
  },

  async resume(ctx) {
    const vcCheck = ensureVoice(ctx);
    if (!vcCheck.ok) return ctx.reply({ content: vcCheck.reason, ephemeral: true });
    const player = getPlayer(ctx.guildId);
    if (!player?.current) return ctx.reply({ content: '❌ Nothing is playing.', ephemeral: true });
    if (!player.paused) return ctx.reply({ content: '▶️ Playback is already active.', ephemeral: true });
    await player.togglePause();
    return ctx.reply({ content: `▶️ Resumed **${player.current.title}**` });
  },

  async skip(ctx) {
    const vcCheck = ensureVoice(ctx);
    if (!vcCheck.ok) return ctx.reply({ content: vcCheck.reason, ephemeral: true });
    const player = getPlayer(ctx.guildId);
    if (!player?.current) return ctx.reply({ content: '❌ Nothing is playing.', ephemeral: true });
    const skipped = await player.skip();
    return ctx.reply({ content: `⏭️ Skipped **${skipped.title}**` });
  },

  async previous(ctx) {
    const vcCheck = ensureVoice(ctx);
    if (!vcCheck.ok) return ctx.reply({ content: vcCheck.reason, ephemeral: true });
    const player = getPlayer(ctx.guildId);
    if (!player) return ctx.reply({ content: '❌ No active player.', ephemeral: true });
    const prev = await player.previous();
    if (!prev) return ctx.reply({ content: '❌ No previous track in history.', ephemeral: true });
    return ctx.reply({ content: `⏮️ Playing previous track: **${prev.title}**` });
  },

  async replay(ctx) {
    const vcCheck = ensureVoice(ctx);
    if (!vcCheck.ok) return ctx.reply({ content: vcCheck.reason, ephemeral: true });
    const player = getPlayer(ctx.guildId);
    if (!player?.current) return ctx.reply({ content: '❌ Nothing is playing.', ephemeral: true });
    await player.seek(0);
    return ctx.reply({ content: `🔁 Replaying **${player.current.title}** from 0:00` });
  },

  async stop(ctx) {
    const vcCheck = ensureVoice(ctx);
    if (!vcCheck.ok) return ctx.reply({ content: vcCheck.reason, ephemeral: true });
    const player = getPlayer(ctx.guildId);
    if (!player) return ctx.reply({ content: '❌ Nothing is playing.', ephemeral: true });
    await player.stop({ disconnectIfNot247: true });
    return ctx.reply({ content: '⏹️ Stopped music and cleared the queue.' });
  },

  async skipto(ctx, opts) {
    const vcCheck = ensureVoice(ctx);
    if (!vcCheck.ok) return ctx.reply({ content: vcCheck.reason, ephemeral: true });
    const player = getPlayer(ctx.guildId);
    const pos = opts.getInteger('position');
    if (!player || !pos || pos < 1 || pos > player.queue.length) {
      return ctx.reply({ content: '❌ Invalid queue position.', ephemeral: true });
    }
    const skipped = player.queue.splice(0, pos - 1);
    skipped.forEach((t) => player._pushHistory(t));
    if (player.current) player._pushHistory(player.current);
    const target = player.queue.shift();
    await player.startTrack(target, 0);
    return ctx.reply({ content: `⏭️ Jumped to **${target.title}**` });
  },

  async seek(ctx, opts) {
    const vcCheck = ensureVoice(ctx);
    if (!vcCheck.ok) return ctx.reply({ content: vcCheck.reason, ephemeral: true });
    const player = getPlayer(ctx.guildId);
    if (!player?.current || player.current.isLive) {
      return ctx.reply({ content: '❌ Cannot seek right now.', ephemeral: true });
    }
    const raw = opts.getString('time') || opts.rest();
    const sec = parseTimeToSeconds(raw);
    await player.seek(sec);
    return ctx.reply({ content: `⏩ Seeked to \`${formatDuration(sec)}\`` });
  },

  async forward(ctx, opts) {
    const vcCheck = ensureVoice(ctx);
    if (!vcCheck.ok) return ctx.reply({ content: vcCheck.reason, ephemeral: true });
    const player = getPlayer(ctx.guildId);
    if (!player?.current || player.current.isLive) {
      return ctx.reply({ content: '❌ Cannot seek right now.', ephemeral: true });
    }
    const delta = opts.getInteger('seconds') || 10;
    const target = player.getElapsedMs() / 1000 + delta;
    await player.seek(target);
    return ctx.reply({ content: `⏩ Forwarded +${delta}s to \`${formatDuration(target)}\`` });
  },

  async rewind(ctx, opts) {
    const vcCheck = ensureVoice(ctx);
    if (!vcCheck.ok) return ctx.reply({ content: vcCheck.reason, ephemeral: true });
    const player = getPlayer(ctx.guildId);
    if (!player?.current || player.current.isLive) {
      return ctx.reply({ content: '❌ Cannot seek right now.', ephemeral: true });
    }
    const delta = opts.getInteger('seconds') || 10;
    const target = Math.max(0, player.getElapsedMs() / 1000 - delta);
    await player.seek(target);
    return ctx.reply({ content: `⏪ Rewound -${delta}s to \`${formatDuration(target)}\`` });
  },

  async nowplaying(ctx) {
    const player = getPlayer(ctx.guildId);
    if (!player?.current) return ctx.reply({ content: '❌ Nothing is playing.', ephemeral: true });
    await ctx.defer();
    const payload = await buildNowPlayingPayload(player);
    const msg = await ctx.editReply(payload);
    player.nowPlayingMessage = msg;
    return msg;
  },

  async queue(ctx) {
    const player = getPlayer(ctx.guildId);
    if (!player || (!player.current && player.queue.length === 0)) {
      return ctx.reply({ content: '📋 Queue is empty.', ephemeral: true });
    }
    return ctx.reply(buildQueuePayload(player, 0));
  },

  async shuffle(ctx) {
    const vcCheck = ensureVoice(ctx);
    if (!vcCheck.ok) return ctx.reply({ content: vcCheck.reason, ephemeral: true });
    const player = getPlayer(ctx.guildId);
    if (!player || player.queue.length < 2) {
      return ctx.reply({ content: '❌ Need at least 2 tracks in queue to shuffle.', ephemeral: true });
    }
    const count = player.shuffleQueue();
    return ctx.reply({ content: `🔀 Shuffled **${count}** tracks in queue.` });
  },

  async clear(ctx) {
    const vcCheck = ensureVoice(ctx);
    if (!vcCheck.ok) return ctx.reply({ content: vcCheck.reason, ephemeral: true });
    const player = getPlayer(ctx.guildId);
    if (!player || player.queue.length === 0) {
      return ctx.reply({ content: '❌ Queue is already empty.', ephemeral: true });
    }
    const count = player.queue.length;
    player.queue = [];
    syncControlCenter(ctx.client, ctx.guildId, getPlayer).catch(() => {});
    return ctx.reply({ content: `🗑️ Cleared **${count}** upcoming tracks.` });
  },

  async history(ctx) {
    const player = getPlayer(ctx.guildId);
    if (!player || player.history.length === 0) {
      return ctx.reply({ content: '🕒 No track history yet.', ephemeral: true });
    }
    const lines = player.history
      .slice(0, 10)
      .map((t, i) => `\`${i + 1}.\` **${t.title.slice(0, 55)}** — ${t.artist.slice(0, 28)}`)
      .join('\n');
    const embed = new EmbedBuilder()
      .setColor(COLORS.PRIMARY)
      .setTitle('🕒 Recently Played')
      .setDescription(lines);
    return ctx.reply({ embeds: [embed] });
  },

  async grab(ctx) {
    const player = getPlayer(ctx.guildId);
    if (!player?.current) return ctx.reply({ content: '❌ Nothing is playing.', ephemeral: true });
    const t = player.current;
    const embed = new EmbedBuilder()
      .setColor(COLORS.ACCENT)
      .setTitle(`💾 ${t.title}`)
      .setURL(t.url)
      .setDescription(`**Artist:** ${t.artist}\n**Duration:** ${t.isLive ? 'LIVE' : formatDuration(t.durationSec)}\n**Source:** ${t.source} (${t.qualityLabel})`)
      .setThumbnail(t.thumbnail || null);

    try {
      await ctx.user.send({ embeds: [embed] });
      return ctx.reply({ content: '📩 Sent current song details to your DMs!', ephemeral: true });
    } catch {
      return ctx.reply({ content: '❌ Could not DM you — make sure your DMs are open.', ephemeral: true });
    }
  },

  async loop(ctx, opts) {
    const vcCheck = ensureVoice(ctx);
    if (!vcCheck.ok) return ctx.reply({ content: vcCheck.reason, ephemeral: true });
    const player = getPlayer(ctx.guildId);
    if (!player) return ctx.reply({ content: '❌ No active player.', ephemeral: true });
    const mode = (opts.getString('mode') || opts.rest() || '').toLowerCase();
    if (!['off', 'track', 'queue'].includes(mode)) {
      const next = player.cycleLoop();
      return ctx.reply({ content: `🔁 Loop mode set to **${next.toUpperCase()}**` });
    }
    player.loop = mode;
    await player.refreshNowPlayingMessage(false);
    syncControlCenter(ctx.client, ctx.guildId, getPlayer).catch(() => {});
    return ctx.reply({ content: `🔁 Loop mode set to **${mode.toUpperCase()}**` });
  },

  async remove(ctx, opts) {
    const vcCheck = ensureVoice(ctx);
    if (!vcCheck.ok) return ctx.reply({ content: vcCheck.reason, ephemeral: true });
    const player = getPlayer(ctx.guildId);
    const pos = opts.getInteger('position');
    if (!player || !pos || pos < 1 || pos > player.queue.length) {
      return ctx.reply({ content: '❌ Invalid queue position.', ephemeral: true });
    }
    const [removed] = player.queue.splice(pos - 1, 1);
    syncControlCenter(ctx.client, ctx.guildId, getPlayer).catch(() => {});
    return ctx.reply({ content: `🗑️ Removed **${removed.title}** from queue.` });
  },

  async move(ctx, opts) {
    const vcCheck = ensureVoice(ctx);
    if (!vcCheck.ok) return ctx.reply({ content: vcCheck.reason, ephemeral: true });
    const player = getPlayer(ctx.guildId);
    const from = opts.getInteger('from');
    const to = opts.getInteger('to');
    if (!player || !from || !to || from < 1 || to < 1 || from > player.queue.length || to > player.queue.length) {
      return ctx.reply({ content: '❌ Invalid positions.', ephemeral: true });
    }
    const [item] = player.queue.splice(from - 1, 1);
    player.queue.splice(to - 1, 0, item);
    syncControlCenter(ctx.client, ctx.guildId, getPlayer).catch(() => {});
    return ctx.reply({ content: `↕️ Moved **${item.title}** from #${from} to #${to}.` });
  },

  async filter(ctx, opts) {
    const vcCheck = ensureVoice(ctx);
    if (!vcCheck.ok) return ctx.reply({ content: vcCheck.reason, ephemeral: true });
    const player = getOrCreatePlayer(ctx.client, ctx.guildId);
    const preset = (opts.getString('preset') || opts.rest() || '').toLowerCase();
    if (!FILTERS[preset]) {
      const list = Object.values(FILTERS).map((f) => `\`${f.id}\` (${f.name})`).join(', ');
      return ctx.reply({ content: `🎛️ Available filters: ${list}`, ephemeral: true });
    }
    await ctx.defer();
    await player.applyFilter(preset);
    const info = FILTERS[preset];
    return ctx.editReply({ content: `${info.emoji} Audio filter set to **${info.name}**` });
  },

  async bassboost(ctx, opts) {
    const vcCheck = ensureVoice(ctx);
    if (!vcCheck.ok) return ctx.reply({ content: vcCheck.reason, ephemeral: true });
    const player = getOrCreatePlayer(ctx.client, ctx.guildId);
    const gain = opts.getInteger('gain');
    if (gain === null || Number.isNaN(gain) || gain < -15 || gain > 20) {
      return ctx.reply({ content: '❌ Bass gain must be between `-15` and `20` dB.', ephemeral: true });
    }
    await ctx.defer();
    await player.applyCustomAudio({ bassGain: gain });
    return ctx.editReply({ content: `🔊 Custom bass boost set to **${gain > 0 ? `+${gain}` : gain} dB**` });
  },

  async speed(ctx, opts) {
    const vcCheck = ensureVoice(ctx);
    if (!vcCheck.ok) return ctx.reply({ content: vcCheck.reason, ephemeral: true });
    const player = getOrCreatePlayer(ctx.client, ctx.guildId);
    const val = opts.getNumber('multiplier');
    if (!val || val < 0.5 || val > 2.0) {
      return ctx.reply({ content: '❌ Speed multiplier must be between `0.5` and `2.0`.', ephemeral: true });
    }
    await ctx.defer();
    await player.applyCustomAudio({ speed: val });
    return ctx.editReply({ content: `⚡ Playback speed set to **${val}x**` });
  },

  async pitch(ctx, opts) {
    const vcCheck = ensureVoice(ctx);
    if (!vcCheck.ok) return ctx.reply({ content: vcCheck.reason, ephemeral: true });
    const player = getOrCreatePlayer(ctx.client, ctx.guildId);
    const val = opts.getNumber('multiplier');
    if (!val || val < 0.5 || val > 2.0) {
      return ctx.reply({ content: '❌ Pitch multiplier must be between `0.5` and `2.0`.', ephemeral: true });
    }
    await ctx.defer();
    await player.applyCustomAudio({ pitch: val });
    return ctx.editReply({ content: `🎚️ Pitch set to **${val}x**` });
  },

  async volume(ctx, opts) {
    const vcCheck = ensureVoice(ctx);
    if (!vcCheck.ok) return ctx.reply({ content: vcCheck.reason, ephemeral: true });
    const player = getOrCreatePlayer(ctx.client, ctx.guildId);
    const pct = opts.getInteger('percent');
    if (pct === null || Number.isNaN(pct) || pct < 0 || pct > 200) {
      return ctx.reply({ content: `🔊 Current volume is **${player.volume}%** (valid: 0–200).` });
    }
    const applied = player.setVolume(pct);
    updateGuildSettings(ctx.guildId, { defaultVolume: applied });
    await player.refreshNowPlayingMessage(false);
    return ctx.reply({ content: `🔊 Volume set to **${applied}%**` });
  },

  async quality(ctx, opts) {
    const vcCheck = ensureVoice(ctx);
    if (!vcCheck.ok) return ctx.reply({ content: vcCheck.reason, ephemeral: true });
    const mode = (opts.getString('mode') || opts.rest() || '').toLowerCase();
    if (!AUDIO_QUALITIES[mode]) {
      return ctx.reply({ content: '❌ Choose `lossless`, `hifi`, or `balanced`.', ephemeral: true });
    }
    const player = getOrCreatePlayer(ctx.client, ctx.guildId);
    await ctx.defer();
    await player.applyCustomAudio({ quality: mode });
    return ctx.editReply({
      content: `💎 Audio quality mode switched to **${AUDIO_QUALITIES[mode].label}** — ${AUDIO_QUALITIES[mode].description}`,
    });
  },

  async lyrics(ctx, opts) {
    const player = getPlayer(ctx.guildId);
    const query = opts.getString('query') || opts.rest() || null;
    return sendLyricsPanel(ctx, player, query);
  },

  async vcstatus(ctx, opts) {
    const sub = opts.getSubcommand() || (opts.args?.[0]?.toLowerCase() === 'format' ? 'format' : 'toggle');
    const settings = getGuildSettings(ctx.guildId);
    const player = getPlayer(ctx.guildId);

    if (sub === 'format') {
      const template = opts.getString('template') || opts.args?.slice(1).join(' ');
      if (!template) {
        return ctx.reply({ content: `💠 Current format: \`${settings.vcStatusFormat}\`\nTokens: \`{emoji}\`, \`{title}\`, \`{artist}\`, \`{state}\`` });
      }
      updateGuildSettings(ctx.guildId, { vcStatusFormat: template.slice(0, 120) });
      if (player) await player.syncVoiceStatus();
      return ctx.reply({ content: `💠 VC Status format updated to: \`${template.slice(0, 120)}\`` });
    }

    const next = !settings.vcStatusEnabled;
    updateGuildSettings(ctx.guildId, { vcStatusEnabled: next });
    if (player) await player.syncVoiceStatus();
    syncControlCenter(ctx.client, ctx.guildId, getPlayer).catch(() => {});
    return ctx.reply({ content: `💠 Voice Channel Status updates are now **${next ? 'ON' : 'OFF'}**.` });
  },

  async '247'(ctx) {
    const vcCheck = ensureVoice(ctx);
    if (!vcCheck.ok) return ctx.reply({ content: vcCheck.reason, ephemeral: true });
    const settings = getGuildSettings(ctx.guildId);
    const next = !settings.stay247;
    const player = getOrCreatePlayer(ctx.client, ctx.guildId);
    if (next) {
      await player.connect(vcCheck.voiceChannel, ctx.channel.id);
    }
    player.stay247 = next;
    updateGuildSettings(ctx.guildId, {
      stay247: next,
      voiceChannelId: next ? vcCheck.voiceChannel.id : null,
      textChannelId: next ? ctx.channel.id : null,
    });
    syncControlCenter(ctx.client, ctx.guildId, getPlayer).catch(() => {});
    return ctx.reply({
      content: next
        ? `🌙 **24/7 Mode ENABLED** in <#${vcCheck.voiceChannel.id}> (persists across bot restarts).`
        : '🌙 **24/7 Mode DISABLED** — bot will leave after 3 minutes of inactivity.',
    });
  },

  async autoplay(ctx) {
    const vcCheck = ensureVoice(ctx);
    if (!vcCheck.ok) return ctx.reply({ content: vcCheck.reason, ephemeral: true });
    const player = getOrCreatePlayer(ctx.client, ctx.guildId);
    player.autoplay = !player.autoplay;
    updateGuildSettings(ctx.guildId, { autoplay: player.autoplay });
    await player.refreshNowPlayingMessage(false);
    syncControlCenter(ctx.client, ctx.guildId, getPlayer).catch(() => {});
    return ctx.reply({
      content: `📻 Autoplay is now **${player.autoplay ? 'ENABLED' : 'DISABLED'}**.`,
    });
  },

  async sleep(ctx, opts) {
    const vcCheck = ensureVoice(ctx);
    if (!vcCheck.ok) return ctx.reply({ content: vcCheck.reason, ephemeral: true });
    const player = getPlayer(ctx.guildId);
    if (!player) return ctx.reply({ content: '❌ No active player.', ephemeral: true });
    const mins = opts.getInteger('minutes');
    if (mins === null || Number.isNaN(mins) || mins < 0) {
      return ctx.reply({ content: '❌ Specify minutes (e.g. `/sleep 30`, or `0` to cancel).', ephemeral: true });
    }
    const endsAt = player.setSleepTimer(mins);
    if (!endsAt) return ctx.reply({ content: '⏰ Sleep timer cancelled.' });
    return ctx.reply({ content: `😴 Sleep timer set — music will stop <t:${Math.floor(endsAt / 1000)}:R>.` });
  },

  async dj(ctx, opts) {
    if (!ctx.member.permissions.has(PermissionFlagsBits.ManageGuild)) {
      return ctx.reply({ content: '❌ Requires **Manage Server** permission.', ephemeral: true });
    }
    const role = opts.getRole('role');
    updateGuildSettings(ctx.guildId, { djRoleId: role ? role.id : null });
    syncControlCenter(ctx.client, ctx.guildId, getPlayer).catch(() => {});
    return ctx.reply({
      content: role ? `🎛️ DJ Role set to <@&${role.id}>.` : '🎛️ DJ Role cleared — everyone can control music.',
    });
  },

  async prefix(ctx, opts) {
    if (!ctx.member.permissions.has(PermissionFlagsBits.ManageGuild)) {
      return ctx.reply({ content: '❌ Requires **Manage Server** permission.', ephemeral: true });
    }
    const symbol = (opts.getString('symbol') || opts.rest() || '').trim();
    if (!symbol || symbol.length > 5) {
      return ctx.reply({ content: '❌ Provide a valid prefix (1–5 characters).', ephemeral: true });
    }
    updateGuildSettings(ctx.guildId, { prefix: symbol });
    syncControlCenter(ctx.client, ctx.guildId, getPlayer).catch(() => {});
    return ctx.reply({ content: `✅ Server prefix changed to \`${symbol}\`` });
  },

  async noprefix(ctx, opts) {
    if (!(await isBotOwner(ctx.client, ctx.user.id))) {
      return ctx.reply(
        buildStatusCard('🔒 Only the bot owner can manage No-Prefix access.', COLORS.ERROR, {
          ephemeral: true,
        })
      );
    }

    const rawSub = (opts.getSubcommand() || opts.args?.[0] || '').toLowerCase();
    const action =
      ['add', 'give', 'enable', '+'].includes(rawSub)
        ? 'add'
        : ['remove', 'rm', 'del', 'delete', 'revoke', '-'].includes(rawSub)
          ? 'remove'
          : ['list', 'ls', 'show', ''].includes(rawSub)
            ? 'list'
            : null;

    if (!action) {
      return ctx.reply(
        buildStatusCard(
          '❓ Usage: `noprefix add @user` • `noprefix remove @user` • `noprefix list`',
          COLORS.WARNING,
          { ephemeral: true }
        )
      );
    }

    if (action === 'list') {
      const users = getNoPrefixUsers();
      if (users.length === 0) {
        return ctx.reply(
          buildStatusCard(
            'ℹ️ No users currently have no-prefix access.\n-# Use `noprefix add @user` or `/noprefix add` to grant access.',
            COLORS.PRIMARY
          )
        );
      }
      const lines = users
        .slice(0, 25)
        .map((u, idx) => `${idx + 1}. <@${u.userId}> • added <t:${Math.floor(u.addedAt / 1000)}:R>`)
        .join('\n');
      const more = users.length > 25 ? `\n-# ...and ${users.length - 25} more` : '';
      return ctx.reply(
        buildStatusCard(
          `👑 **No-Prefix Users (${users.length})**\n${lines}${more}`,
          COLORS.PRIMARY
        )
      );
    }

    const slashUser = opts.getUser?.('user');
    let targetId = slashUser?.id || null;
    if (slashUser?.bot) {
      return ctx.reply(
        buildStatusCard('⚠️ Bots cannot be granted no-prefix access.', COLORS.WARNING, {
          ephemeral: true,
        })
      );
    }

    if (!targetId) {
      const rawTarget = (opts.args?.[1] || '').trim();
      if (/^(me|self)$/i.test(rawTarget)) {
        targetId = ctx.user.id;
      } else {
        const mentionMatch = rawTarget.match(/^<@!?(\d{17,20})>$/);
        if (mentionMatch) {
          targetId = mentionMatch[1];
        } else if (/^\d{17,20}$/.test(rawTarget)) {
          targetId = rawTarget;
        }
      }
    }

    if (!targetId) {
      return ctx.reply(
        buildStatusCard(
          `❓ Mention a valid user or ID.\n-# Example: \`noprefix ${action} @user\``,
          COLORS.WARNING,
          { ephemeral: true }
        )
      );
    }

    if (action === 'add') {
      const res = addNoPrefixUser(targetId, ctx.user.id);
      if (!res.added) {
        return ctx.reply(
          buildStatusCard(`⚠️ <@${targetId}> already can skip the prefix.`, COLORS.WARNING)
        );
      }
      return ctx.reply(
        buildStatusCard(
          `✅ <@${targetId}> can now skip the prefix.\n-# premium no-prefix • run commands directly without a prefix`,
          COLORS.SUCCESS
        )
      );
    }

    const res = removeNoPrefixUser(targetId);
    if (!res.removed) {
      return ctx.reply(
        buildStatusCard(`⚠️ <@${targetId}> does not have no-prefix access.`, COLORS.WARNING)
      );
    }
    return ctx.reply(
      buildStatusCard(`❌ <@${targetId}> can no longer skip the prefix.`, COLORS.ERROR)
    );
  },

  async settings(ctx) {
    const player = getPlayer(ctx.guildId);
    return ctx.reply(buildSettingsPayload(ctx.guildId, player));
  },

  async setup(ctx, opts) {
    if (
      !ctx.member.permissions.has(PermissionFlagsBits.ManageGuild) &&
      !ctx.member.permissions.has(PermissionFlagsBits.ManageChannels)
    ) {
      return ctx.reply(
        buildStatusCard('🔒 Requires **Manage Server** or **Manage Channels** permission.', COLORS.ERROR, {
          ephemeral: true,
        })
      );
    }

    const sub = (opts.getSubcommand() || opts.args?.[0] || '').toLowerCase();

    if (sub === 'off' || sub === 'disable' || sub === 'reset') {
      await ctx.defer(true);
      await disableControlCenter(ctx.guild);
      return ctx.editReply(
        buildStatusCard('🗑️ Viola Control Centre has been disabled.', COLORS.WARNING, {
          ephemeral: true,
        })
      );
    }

    if (sub === 'auto' || sub === 'create') {
      await ctx.defer(true);
      const customName =
        opts.getSubcommand() === 'auto'
          ? opts.getString('name')
          : opts.args?.slice(1).join('-') || null;
      const result = await configureControlCenterChannel(ctx.guild, null, {
        createName: customName || 'viola-control-centre',
      });
      if (!result.ok) {
        return ctx.editReply(buildStatusCard(result.reason, COLORS.ERROR, { ephemeral: true }));
      }
      return ctx.editReply(
        buildStatusCard(
          `✅ Created <#${result.channel.id}> and anchored **Viola Control Centre**!\n-# auto-written description + live player panel ready — drop any song name there to play.`,
          COLORS.SUCCESS,
          { ephemeral: true }
        )
      );
    }

    const chosenSlashChannel = opts.getChannel?.('target');
    const rawMention = opts.args?.[0] || opts.args?.[1] || '';
    const mentionId = rawMention.match(/^<#(\d{17,20})>$/)?.[1] || (/^\d{17,20}$/.test(rawMention) ? rawMention : null);
    const targetChannel =
      chosenSlashChannel ||
      (mentionId ? ctx.guild.channels.cache.get(mentionId) || (await ctx.guild.channels.fetch(mentionId).catch(() => null)) : null);

    if (sub === 'channel' || targetChannel) {
      if (!targetChannel) {
        return ctx.reply(
          buildStatusCard('❓ Mention a valid text channel: `setup #channel`', COLORS.WARNING, {
            ephemeral: true,
          })
        );
      }
      await ctx.defer(true);
      const result = await configureControlCenterChannel(ctx.guild, targetChannel);
      if (!result.ok) {
        return ctx.editReply(buildStatusCard(result.reason, COLORS.ERROR, { ephemeral: true }));
      }
      const topicNote = result.topicUpdated
        ? '-# channel description auto-written • type any song in that channel to play'
        : '-# panel live (grant Manage Channels permission if you want auto-written channel description too)';
      return ctx.editReply(
        buildStatusCard(
          `✅ **Viola Control Centre** is now active in <#${result.channel.id}>!\n${topicNote}`,
          COLORS.SUCCESS,
          { ephemeral: true }
        )
      );
    }

    return ctx.reply(buildSetupPromptPayload(ctx.guildId));
  },

  async stats(ctx) {
    const player = getPlayer(ctx.guildId);
    const vc = ctx.guild.members.me?.voice?.channel;
    const memMb = (process.memoryUsage().rss / 1024 / 1024).toFixed(1);
    const uptimeMin = Math.floor(process.uptime() / 60);

    const embed = new EmbedBuilder()
      .setColor(COLORS.ACCENT)
      .setTitle('📊 Viola Music — System & Audio Stats')
      .addFields(
        { name: 'Gateway Ping', value: `${Math.round(ctx.client.ws.ping)} ms`, inline: true },
        { name: 'Active Players', value: `${players.size}`, inline: true },
        { name: 'Memory (RSS)', value: `${memMb} MB`, inline: true },
        { name: 'VC Bitrate', value: vc ? `${Math.round(vc.bitrate / 1000)} kbps` : 'Not in VC', inline: true },
        { name: 'Active Filter', value: player ? FILTERS[player.filterId]?.name || 'Off' : 'None', inline: true },
        { name: 'Uptime', value: `${uptimeMin} min`, inline: true }
      );
    return ctx.reply({ embeds: [embed] });
  },

  async about(ctx) {
    const totalServers = ctx.client.guilds.cache.size;
    const totalMembers = ctx.client.guilds.cache.reduce((sum, g) => sum + (g.memberCount || 0), 0);
    const memMb = (process.memoryUsage().rss / 1024 / 1024).toFixed(1);
    const uptimeMin = Math.floor(process.uptime() / 60);

    const embed = new EmbedBuilder()
      .setColor(COLORS.PRIMARY)
      .setAuthor({
        name: ctx.client.user.username,
        iconURL: ctx.client.user.displayAvatarURL(),
      })
      .setTitle('🎶 About Viola Music')
      .setThumbnail(ctx.client.user.displayAvatarURL({ size: 256 }))
      .setDescription(
        'Crystal-clear 48kHz Hi-Fi / Lossless Discord music bot with studio FFmpeg filters, live synced lyrics, and Voice Channel status updates.'
      )
      .addFields(
        { name: '👑 Owner', value: 'Ayushh <3', inline: true },
        { name: '🌐 Support Server', value: '[Join Support Server](https://discord.gg/UvQWCYrcAF)', inline: true },
        { name: '📡 Gateway Ping', value: `${Math.round(ctx.client.ws.ping)} ms`, inline: true },
        { name: '🏠 Servers', value: `${totalServers.toLocaleString()}`, inline: true },
        { name: '👥 Members', value: `${totalMembers.toLocaleString()}`, inline: true },
        { name: '🎧 Active Players', value: `${players.size}`, inline: true },
        { name: '⏱️ Uptime', value: `${uptimeMin} min`, inline: true },
        { name: '💾 Memory (RSS)', value: `${memMb} MB`, inline: true },
        { name: '💎 Audio Engine', value: 'Lavalink v4 Hi-Fi', inline: true }
      )
      .setFooter({ text: 'Developed by Ayushh <3 • 100% Free & Open Stack' });

    const inviteUrl = buildInviteUrl(ctx.client);

    const row = new ActionRowBuilder().addComponents(
      new ButtonBuilder()
        .setLabel('Invite Viola Music')
        .setEmoji('➕')
        .setStyle(ButtonStyle.Link)
        .setURL(inviteUrl),
      new ButtonBuilder()
        .setLabel('Join Support Server')
        .setEmoji('💬')
        .setStyle(ButtonStyle.Link)
        .setURL('https://discord.gg/UvQWCYrcAF')
    );

    return ctx.reply({ embeds: [embed], components: [row] });
  },

  async invite(ctx) {
    const inviteUrl = buildInviteUrl(ctx.client);

    const embed = new EmbedBuilder()
      .setColor(COLORS.ACCENT)
      .setTitle('🎶 Invite Viola Music to Your Server')
      .setThumbnail(ctx.client.user.displayAvatarURL({ size: 256 }))
      .setDescription(
        `Add **${ctx.client.user.username}** for high-quality audio, 14 real-time studio filters, live synced lyrics, and VC status updates!\n\n🔗 **[Click here to Invite](${inviteUrl})**`
      )
      .setFooter({ text: 'Developed by Ayushh <3 • All required voice permissions included' });

    const row = new ActionRowBuilder().addComponents(
      new ButtonBuilder()
        .setLabel('Invite Viola Music')
        .setEmoji('➕')
        .setStyle(ButtonStyle.Link)
        .setURL(inviteUrl),
      new ButtonBuilder()
        .setLabel('Support Server')
        .setEmoji('💬')
        .setStyle(ButtonStyle.Link)
        .setURL('https://discord.gg/UvQWCYrcAF')
    );

    return ctx.reply({ embeds: [embed], components: [row] });
  },

  async help(ctx) {
    const settings = getGuildSettings(ctx.guildId);
    return ctx.reply(buildHelpPayload(settings.prefix, 'playback'));
  },
};

function makeSlashOptionReader(interaction) {
  return {
    args: [],
    rest: () => '',
    getString: (name) => interaction.options.getString(name),
    getInteger: (name) => interaction.options.getInteger(name),
    getNumber: (name) => interaction.options.getNumber(name),
    getAttachment: (name) => interaction.options.getAttachment(name),
    getChannel: (name) => interaction.options.getChannel(name),
    getRole: (name) => interaction.options.getRole(name),
    getUser: (name) => interaction.options.getUser(name),
    getSubcommand: () => {
      try {
        return interaction.options.getSubcommand(false);
      } catch {
        return null;
      }
    },
  };
}

function makePrefixOptionReader(args) {
  return {
    args,
    rest: () => args.join(' ').trim(),
    getString: () => args.join(' ').trim() || null,
    getInteger: (name) => {
      if (name === 'to' && args[1] !== undefined) return Number.parseInt(args[1], 10);
      if (args[0] !== undefined) return Number.parseInt(args[0], 10);
      return null;
    },
    getNumber: () => (args[0] !== undefined ? Number.parseFloat(args[0]) : null),
    getAttachment: () => null,
    getChannel: () => null,
    getRole: () => null,
    getUser: () => null,
    getSubcommand: () => null,
  };
}

function resolveCommandName(name) {
  if (!name) return null;
  const canonical = PREFIX_ALIASES[name] || name;
  return commandHandlers[canonical] ? canonical : null;
}

async function dispatchCommand(name, ctx, optReader) {
  const canonical = resolveCommandName(name);
  if (!canonical) return false;
  await commandHandlers[canonical](ctx, optReader);
  return true;
}

module.exports = {
  commandHandlers,
  handleEnqueueFlow,
  PREFIX_ALIASES,
  makeSlashOptionReader,
  makePrefixOptionReader,
  resolveCommandName,
  dispatchCommand,
};
