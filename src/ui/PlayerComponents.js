const {
  ActionRowBuilder,
  AttachmentBuilder,
  ButtonBuilder,
  ButtonStyle,
  EmbedBuilder,
  StringSelectMenuBuilder,
} = require('discord.js');
const { AUDIO_QUALITIES, COLORS, FILTERS, RADIO_STATIONS } = require('../config/constants');
const { formatDuration } = require('../audio/Resolver');
const { renderNowPlayingCard } = require('./NowPlayingCard');
const { getGuildSettings } = require('../db/database');

function buildPlayerComponents(player) {
  const loopLabel =
    player.loop === 'track' ? 'Loop: Track' : player.loop === 'queue' ? 'Loop: Queue' : 'Loop: Off';

  const row1 = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId('np_prev')
      .setEmoji('⏮️')
      .setStyle(ButtonStyle.Secondary)
      .setDisabled(player.history.length === 0),
    new ButtonBuilder()
      .setCustomId('np_pause')
      .setEmoji(player.paused ? '▶️' : '⏸️')
      .setStyle(player.paused ? ButtonStyle.Success : ButtonStyle.Secondary),
    new ButtonBuilder()
      .setCustomId('np_skip')
      .setEmoji('⏭️')
      .setStyle(ButtonStyle.Secondary),
    new ButtonBuilder()
      .setCustomId('np_forward')
      .setEmoji('⏩')
      .setLabel('+10s')
      .setStyle(ButtonStyle.Secondary)
      .setDisabled(Boolean(player.current?.isLive)),
    new ButtonBuilder()
      .setCustomId('np_loop')
      .setEmoji(player.loop === 'track' ? '🔂' : '🔁')
      .setLabel(loopLabel)
      .setStyle(player.loop === 'off' ? ButtonStyle.Secondary : ButtonStyle.Primary)
  );

  const row2 = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId('np_stop')
      .setEmoji('⏹️')
      .setStyle(ButtonStyle.Danger),
    new ButtonBuilder()
      .setCustomId('np_shuffle')
      .setEmoji('🔀')
      .setStyle(ButtonStyle.Secondary)
      .setDisabled(player.queue.length < 2),
    new ButtonBuilder()
      .setCustomId('np_voldown')
      .setEmoji('🔉')
      .setStyle(ButtonStyle.Secondary),
    new ButtonBuilder()
      .setCustomId('np_volup')
      .setEmoji('🔊')
      .setStyle(ButtonStyle.Secondary),
    new ButtonBuilder()
      .setCustomId('np_lyrics')
      .setEmoji('📜')
      .setLabel('Lyrics')
      .setStyle(ButtonStyle.Primary)
  );

  const settings = getGuildSettings(player.guildId);
  const row3 = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId('np_queue')
      .setEmoji('📋')
      .setLabel(`Queue (${player.queue.length})`)
      .setStyle(ButtonStyle.Secondary),
    new ButtonBuilder()
      .setCustomId('np_autoplay')
      .setEmoji('📻')
      .setLabel(player.autoplay ? 'Autoplay: On' : 'Autoplay: Off')
      .setStyle(player.autoplay ? ButtonStyle.Success : ButtonStyle.Secondary),
    new ButtonBuilder()
      .setCustomId('np_vcstatus')
      .setEmoji('💠')
      .setLabel(settings.vcStatusEnabled ? 'VC Status: On' : 'VC Status: Off')
      .setStyle(settings.vcStatusEnabled ? ButtonStyle.Primary : ButtonStyle.Secondary),
    new ButtonBuilder()
      .setCustomId('np_filter_reset')
      .setEmoji('🎛️')
      .setLabel('Reset FX')
      .setStyle(ButtonStyle.Secondary)
      .setDisabled(player.filterId === 'off' && player.speed === 1.0 && player.pitch === 1.0 && player.bassGain === 0)
  );

  const filterMenu = new StringSelectMenuBuilder()
    .setCustomId('np_filter_select')
    .setPlaceholder(
      player.filterId === 'off'
        ? '🎛️ Select Studio Audio Filter (Bass, 8D, Slowed+Reverb, Hi-Fi...)'
        : `🎛️ Active Filter: ${FILTERS[player.filterId]?.name || player.filterId}`
    )
    .addOptions(
      Object.values(FILTERS).map((f) => ({
        label: f.name,
        description: f.description.slice(0, 95),
        value: f.id,
        emoji: f.emoji,
        default: f.id === player.filterId,
      }))
    );

  const row4 = new ActionRowBuilder().addComponents(filterMenu);
  return [row1, row2, row3, row4];
}

async function buildNowPlayingPayload(player) {
  const track = player.current;
  const components = buildPlayerComponents(player);

  try {
    const cardBuffer = await renderNowPlayingCard(player);
    const attachment = new AttachmentBuilder(cardBuffer, { name: 'nowplaying.png' });
    return {
      content: '',
      embeds: [],
      files: [attachment],
      components,
    };
  } catch {
    const qualityInfo = AUDIO_QUALITIES[player.quality] || AUDIO_QUALITIES.hifi;
    const filterInfo = FILTERS[player.filterId] || FILTERS.off;
    const embed = new EmbedBuilder()
      .setColor(player.paused ? COLORS.WARNING : COLORS.ACCENT)
      .setTitle(track.title)
      .setURL(track.url || null)
      .setDescription(`**${track.artist}**`)
      .setThumbnail(track.thumbnail || null)
      .setFooter({
        text: `${track.source} • ${track.qualityLabel} • Mode: ${qualityInfo.label} • Filter: ${filterInfo.name}`,
      });
    return { content: '', embeds: [embed], files: [], components };
  }
}

function buildQueuePayload(player, page = 0) {
  const pageSize = 10;
  const totalPages = Math.max(1, Math.ceil(player.queue.length / pageSize));
  const safePage = Math.max(0, Math.min(totalPages - 1, page));
  const start = safePage * pageSize;
  const slice = player.queue.slice(start, start + pageSize);

  const totalSec = player.queue.reduce((acc, t) => acc + (t.durationSec || 0), 0);
  const currentLine = player.current
    ? `**Now Playing:** [${player.current.title}](${player.current.url}) \`[${player.current.isLive ? 'LIVE' : formatDuration(player.current.durationSec)}]\``
    : 'Nothing currently playing.';

  const queueLines =
    slice.length > 0
      ? slice
          .map(
            (t, idx) =>
              `\`${start + idx + 1}.\` **${t.title.slice(0, 52)}** — ${t.artist.slice(0, 28)} \`[${t.isLive ? 'LIVE' : formatDuration(t.durationSec)}]\``
          )
          .join('\n')
      : '*Queue is empty. Add tracks with `/play` or enable Autoplay!*';

  const embed = new EmbedBuilder()
    .setColor(COLORS.PRIMARY)
    .setTitle(`📋 Server Queue (${player.queue.length} tracks)`)
    .setDescription(`${currentLine}\n\n${queueLines}`)
    .setFooter({
      text: `Page ${safePage + 1}/${totalPages} • Total Queue Time: ${formatDuration(totalSec)} • Loop: ${player.loop.toUpperCase()}`,
    });

  const components = [];
  if (player.queue.length > 0) {
    components.push(
      new ActionRowBuilder().addComponents(
        new ButtonBuilder()
          .setCustomId(`queue_page_${safePage - 1}`)
          .setEmoji('⬅️')
          .setStyle(ButtonStyle.Secondary)
          .setDisabled(safePage === 0),
        new ButtonBuilder()
          .setCustomId(`queue_page_${safePage + 1}`)
          .setEmoji('➡️')
          .setStyle(ButtonStyle.Secondary)
          .setDisabled(safePage >= totalPages - 1),
        new ButtonBuilder()
          .setCustomId('queue_shuffle')
          .setEmoji('🔀')
          .setLabel('Shuffle')
          .setStyle(ButtonStyle.Secondary)
          .setDisabled(player.queue.length < 2),
        new ButtonBuilder()
          .setCustomId('queue_clear')
          .setEmoji('🗑️')
          .setLabel('Clear')
          .setStyle(ButtonStyle.Danger)
      )
    );
  }

  return { embeds: [embed], components };
}

function buildSettingsPayload(guildId, player = null) {
  const settings = getGuildSettings(guildId);
  const quality = AUDIO_QUALITIES[settings.quality] || AUDIO_QUALITIES.hifi;

  const embed = new EmbedBuilder()
    .setColor(COLORS.ACCENT)
    .setTitle('⚙️ Viola Music — Server Settings')
    .addFields(
      { name: 'Prefix', value: `\`${settings.prefix}\``, inline: true },
      { name: 'Audio Mode', value: `**${quality.label}**`, inline: true },
      { name: 'Default Volume', value: `${settings.defaultVolume}%`, inline: true },
      { name: '24/7 Mode', value: settings.stay247 ? '✅ Enabled' : '❌ Disabled', inline: true },
      { name: 'VC Status', value: settings.vcStatusEnabled ? '✅ Enabled' : '❌ Disabled', inline: true },
      { name: 'Autoplay', value: (player?.autoplay ?? settings.autoplay) ? '✅ Enabled' : '❌ Disabled', inline: true },
      { name: 'Song Announcements', value: settings.announceSongs ? '✅ Enabled' : '❌ Disabled', inline: true },
      { name: 'DJ Role', value: settings.djRoleId ? `<@&${settings.djRoleId}>` : 'Everyone', inline: true },
      { name: 'VC Status Format', value: `\`${settings.vcStatusFormat}\``, inline: false }
    );

  const row1 = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId('cfg_247')
      .setLabel(settings.stay247 ? '24/7: On' : '24/7: Off')
      .setEmoji('🌙')
      .setStyle(settings.stay247 ? ButtonStyle.Success : ButtonStyle.Secondary),
    new ButtonBuilder()
      .setCustomId('cfg_vcstatus')
      .setLabel(settings.vcStatusEnabled ? 'VC Status: On' : 'VC Status: Off')
      .setEmoji('💠')
      .setStyle(settings.vcStatusEnabled ? ButtonStyle.Success : ButtonStyle.Secondary),
    new ButtonBuilder()
      .setCustomId('cfg_autoplay')
      .setLabel(settings.autoplay ? 'Autoplay: On' : 'Autoplay: Off')
      .setEmoji('📻')
      .setStyle(settings.autoplay ? ButtonStyle.Success : ButtonStyle.Secondary),
    new ButtonBuilder()
      .setCustomId('cfg_quality')
      .setLabel(`Mode: ${quality.badge}`)
      .setEmoji('💎')
      .setStyle(ButtonStyle.Primary),
    new ButtonBuilder()
      .setCustomId('cfg_announce')
      .setLabel(settings.announceSongs ? 'Cards: On' : 'Cards: Off')
      .setEmoji('🖼️')
      .setStyle(settings.announceSongs ? ButtonStyle.Success : ButtonStyle.Secondary)
  );

  return { embeds: [embed], components: [row1] };
}

function buildRadioMenuPayload() {
  const embed = new EmbedBuilder()
    .setColor(COLORS.ACCENT)
    .setTitle('📻 24/7 Free Radio Stations')
    .setDescription('Pick a curated ad-free high-quality stream below to play immediately:');

  const menu = new StringSelectMenuBuilder()
    .setCustomId('radio_select')
    .setPlaceholder('Select a 24/7 radio station...')
    .addOptions(
      RADIO_STATIONS.map((s) => ({
        label: s.name.slice(0, 100),
        description: s.genre,
        value: s.id,
        emoji: '📻',
      }))
    );

  return {
    embeds: [embed],
    components: [new ActionRowBuilder().addComponents(menu)],
  };
}

function buildHelpPayload(prefix = '!', category = 'playback') {
  const categories = {
    playback: {
      title: '🎵 Playback & Discovery',
      text: [
        `\`/play <query/url>\` (${prefix}p) — Play YouTube, Spotify, SoundCloud, FLAC/MP3 URLs or attachments`,
        `\`/insert <query>\` (${prefix}ins) — Insert a song right after the current track`,
        `\`/playtop <query>\` (${prefix}pt) — Add and play immediately at top of queue`,
        `\`/search <query>\` (${prefix}find) — Pick from top 5 search results`,
        `\`/radio\` (${prefix}rad) — Stream curated 24/7 ad-free radio stations`,
        `\`/pause\` / \`/resume\` / \`/skip\` (${prefix}s) / \`/previous\` (${prefix}prev) / \`/stop\``,
        `\`/seek <time>\` / \`/forward <sec>\` / \`/rewind <sec>\` / \`/replay\``,
      ].join('\n'),
    },
    filters: {
      title: '🎛️ Lossless Audio & Studio Filters',
      text: [
        `\`/filter <preset>\` (${prefix}f) — 14 presets: Hi-Fi Crystal, Bass Boost, Super Bass, 8D Audio, Nightcore, Slowed + Reverb, Vaporwave, Karaoke, Treble, Tremolo, Vibrato, Lofi, Club`,
        `\`/bassboost <level>\` (${prefix}bb) — Custom bass gain (-15 to +20 dB)`,
        `\`/speed <0.5–2.0>\` — Adjust playback tempo smoothly`,
        `\`/pitch <0.5–2.0>\` — Adjust vocal/instrument pitch`,
        `\`/volume <0–200>\` (${prefix}vol) — Instant volume control`,
        `\`/quality <lossless|hifi|balanced>\` — Switch master audio processing pipeline`,
      ].join('\n'),
    },
    lyrics: {
      title: '📜 Synced Lyrics & VC Status',
      text: [
        `\`/lyrics [query]\` (${prefix}ly) — Free LRCLIB synced & full lyrics with **🔄 Live Sync** highlighting!`,
        `\`/vcstatus toggle\` — Auto-update Voice Channel status with the current track`,
        `\`/vcstatus format <template>\` — Customize format using \`{emoji}\`, \`{title}\`, \`{artist}\`, \`{state}\``,
        `\`/grab\` — DM yourself the current song card, link, and duration`,
      ].join('\n'),
    },
    server: {
      title: '⚙️ Queue, 24/7 & Server Controls',
      text: [
        `\`/queue\` (${prefix}q) / \`/shuffle\` / \`/loop <off|track|queue>\` / \`/skipto <pos>\``,
        `\`/move <from> <to>\` / \`/remove <pos>\` / \`/clear\` / \`/history\``,
        `\`/247\` — Keep the bot in VC 24/7 (persists across bot restarts)`,
        `\`/autoplay\` (${prefix}ap) — Auto-queue similar songs when queue finishes`,
        `\`/sleep <minutes>\` — Auto-stop & disconnect timer`,
        `\`/settings\` / \`/prefix <char>\` / \`/dj [role]\` / \`/stats\``,
      ].join('\n'),
    },
  };

  const chosen = categories[category] || categories.playback;
  const embed = new EmbedBuilder()
    .setColor(COLORS.ACCENT)
    .setTitle(`🎶 Viola Music — Help (${chosen.title})`)
    .setDescription(chosen.text)
    .setFooter({ text: `Current Prefix: ${prefix} • All services 100% free & zero API keys` });

  const menu = new StringSelectMenuBuilder()
    .setCustomId('help_category')
    .setPlaceholder('Choose a command category...')
    .addOptions([
      { label: 'Playback & Discovery', value: 'playback', emoji: '🎵', default: category === 'playback' },
      { label: 'Lossless & Studio Filters', value: 'filters', emoji: '🎛️', default: category === 'filters' },
      { label: 'Synced Lyrics & VC Status', value: 'lyrics', emoji: '📜', default: category === 'lyrics' },
      { label: 'Queue, 24/7 & Settings', value: 'server', emoji: '⚙️', default: category === 'server' },
    ]);

  return {
    embeds: [embed],
    components: [new ActionRowBuilder().addComponents(menu)],
  };
}

module.exports = {
  buildPlayerComponents,
  buildNowPlayingPayload,
  buildQueuePayload,
  buildSettingsPayload,
  buildRadioMenuPayload,
  buildHelpPayload,
};
