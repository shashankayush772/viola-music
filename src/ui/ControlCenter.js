const fs = require('node:fs');
const path = require('node:path');
const {
  ActionRowBuilder,
  AttachmentBuilder,
  ButtonBuilder,
  ButtonStyle,
  ChannelSelectMenuBuilder,
  ChannelType,
  ContainerBuilder,
  MediaGalleryBuilder,
  MediaGalleryItemBuilder,
  MessageFlags,
  SectionBuilder,
  SeparatorBuilder,
  SeparatorSpacingSize,
  StringSelectMenuBuilder,
  TextDisplayBuilder,
  ThumbnailBuilder,
} = require('discord.js');
const { AUDIO_QUALITIES, COLORS, FILTERS } = require('../config/constants');
const { formatDuration } = require('../audio/Resolver');
const { getGuildSettings, updateGuildSettings } = require('../db/database');

const BANNER_PATH = path.join(process.cwd(), 'assets', 'control-center-banner.jpg');
const BANNER_BUFFER = fs.existsSync(BANNER_PATH) ? fs.readFileSync(BANNER_PATH) : null;

const CONTROL_CHANNEL_TOPIC =
  '🎶 Viola Control Centre — Type any song name or Spotify/YouTube link here to play immediately! Use the live panel below for playback, studio filters, lyrics & config.';

const syncInFlight = new Map(); // guildId -> { running: boolean, queued: boolean }

function getBannerAttachment() {
  if (!BANNER_BUFFER) return null;
  return new AttachmentBuilder(BANNER_BUFFER, { name: 'control-center-banner.jpg' });
}

function buildControlCenterPayload(guildId, player = null) {
  const settings = getGuildSettings(guildId);
  const current = player?.current || null;

  const qualityId = player?.quality || settings.quality || 'hifi';
  const qualityInfo = AUDIO_QUALITIES[qualityId] || AUDIO_QUALITIES.hifi;
  const filterId = player ? player.filterId : qualityId === 'hifi' ? 'hifi' : 'off';
  const filterInfo = FILTERS[filterId] || FILTERS.off;
  const vol = player ? player.volume : settings.defaultVolume ?? 100;
  const autoplay = player ? player.autoplay : settings.autoplay;
  const stay247 = player ? player.stay247 : settings.stay247;
  const loopMode = player ? player.loop : 'off';
  const queue = player?.queue || [];

  const accentColor = current
    ? player.paused
      ? COLORS.WARNING
      : COLORS.ACCENT
    : COLORS.PRIMARY;

  const container = new ContainerBuilder().setAccentColor(accentColor);

  if (BANNER_BUFFER) {
    container.addMediaGalleryComponents(
      new MediaGalleryBuilder().addItems(
        new MediaGalleryItemBuilder()
          .setURL('attachment://control-center-banner.jpg')
          .setDescription('Viola Control Centre')
      )
    );
  }

  let headerMarkdown;
  let detailsMarkdown;

  if (current) {
    const elapsedText = current.isLive
      ? 'LIVE'
      : `${formatDuration(player.getElapsedMs() / 1000, { allowZero: true })} / ${formatDuration(current.durationSec)}`;
    const stateBadge = player.paused ? '⏸️ paused' : current.isLive ? '🔴 live' : '🎶 playing';
    const reqName =
      current.requestedBy?.username || (current.source === 'Autoplay' ? 'autoplay' : 'viola');

    headerMarkdown = [
      `### ${current.title}`,
      `**${current.artist || 'Unknown Artist'}**`,
      `-# ${stateBadge} • ${elapsedText} • ${current.source.toLowerCase()} • by ${reqName}`,
    ].join('\n');

    const upNext =
      queue.length > 0
        ? queue
            .slice(0, 2)
            .map((t, i) => `\`${i + 1}.\` ${t.title.slice(0, 32)}`)
            .join(' • ') + (queue.length > 2 ? ` (+${queue.length - 2} more)` : '')
        : 'queue empty — type a song name or link here to add more';

    detailsMarkdown = [
      `-# up next: ${upNext}`,
      `-# vol **${vol}%** • mode **${qualityInfo.badge}** • fx **${filterInfo.name}** • loop **${loopMode}** • autoplay **${autoplay ? 'on' : 'off'}** • 24/7 **${stay247 ? 'on' : 'off'}**`,
    ].join('\n');
  } else {
    headerMarkdown = [
      '### viola control centre • ready',
      '-# join a voice channel and type any song name, link, or artist in this chat to play instantly',
    ].join('\n');

    detailsMarkdown = `-# vol **${vol}%** • mode **${qualityInfo.badge}** • fx **${filterInfo.name}** • autoplay **${autoplay ? 'on' : 'off'}** • 24/7 **${stay247 ? 'on' : 'off'}** • vc status **${settings.vcStatusEnabled ? 'on' : 'off'}**`;
  }

  const headerText = new TextDisplayBuilder().setContent(headerMarkdown);
  const validThumb = current?.thumbnail && /^https?:\/\//i.test(current.thumbnail)
    ? current.thumbnail
    : null;

  if (validThumb) {
    container.addSectionComponents(
      new SectionBuilder()
        .addTextDisplayComponents(headerText)
        .setThumbnailAccessory(new ThumbnailBuilder().setURL(validThumb))
    );
  } else {
    container.addTextDisplayComponents(headerText);
  }

  container.addTextDisplayComponents(new TextDisplayBuilder().setContent(detailsMarkdown));
  container.addSeparatorComponents(
    new SeparatorBuilder().setSpacing(SeparatorSpacingSize.Small).setDivider(true)
  );

  // Row 1: Transport Controls
  const row1 = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId('cc_prev')
      .setEmoji('⏮️')
      .setStyle(ButtonStyle.Secondary)
      .setDisabled(!current || (player?.history?.length || 0) === 0),
    new ButtonBuilder()
      .setCustomId('cc_pause')
      .setEmoji(player?.paused ? '▶️' : '⏸️')
      .setStyle(player?.paused ? ButtonStyle.Success : ButtonStyle.Secondary)
      .setDisabled(!current),
    new ButtonBuilder()
      .setCustomId('cc_skip')
      .setEmoji('⏭️')
      .setStyle(ButtonStyle.Secondary)
      .setDisabled(!current),
    new ButtonBuilder()
      .setCustomId('cc_stop')
      .setEmoji('⏹️')
      .setStyle(ButtonStyle.Danger)
      .setDisabled(!current && !player?.connected),
    new ButtonBuilder()
      .setCustomId('cc_loop')
      .setEmoji(loopMode === 'track' ? '🔂' : '🔁')
      .setLabel(loopMode === 'track' ? 'Loop: Track' : loopMode === 'queue' ? 'Loop: Queue' : 'Loop: Off')
      .setStyle(loopMode === 'off' ? ButtonStyle.Secondary : ButtonStyle.Primary)
      .setDisabled(!current)
  );

  // Row 2: Volume, Queue & Lyrics
  const row2 = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId('cc_voldown')
      .setEmoji('🔉')
      .setLabel('-10%')
      .setStyle(ButtonStyle.Secondary),
    new ButtonBuilder()
      .setCustomId('cc_volup')
      .setEmoji('🔊')
      .setLabel('+10%')
      .setStyle(ButtonStyle.Secondary),
    new ButtonBuilder()
      .setCustomId('cc_shuffle')
      .setEmoji('🔀')
      .setLabel('Shuffle')
      .setStyle(ButtonStyle.Secondary)
      .setDisabled(queue.length < 2),
    new ButtonBuilder()
      .setCustomId('cc_lyrics')
      .setEmoji('📜')
      .setLabel('Lyrics')
      .setStyle(ButtonStyle.Primary)
      .setDisabled(!current),
    new ButtonBuilder()
      .setCustomId('cc_queue')
      .setEmoji('📋')
      .setLabel(`Queue (${queue.length})`)
      .setStyle(ButtonStyle.Secondary)
      .setDisabled(!current && queue.length === 0)
  );

  // Row 3: Quick Settings, Audio Settings & Bot Configuration
  const row3 = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId('cc_autoplay')
      .setEmoji('📻')
      .setLabel('Autoplay')
      .setStyle(autoplay ? ButtonStyle.Success : ButtonStyle.Secondary),
    new ButtonBuilder()
      .setCustomId('cc_247')
      .setEmoji('🌙')
      .setLabel('24/7')
      .setStyle(stay247 ? ButtonStyle.Success : ButtonStyle.Secondary),
    new ButtonBuilder()
      .setCustomId('cc_quality')
      .setEmoji('💎')
      .setLabel(qualityInfo.badge)
      .setStyle(ButtonStyle.Primary),
    new ButtonBuilder()
      .setCustomId('cc_audio_fx')
      .setEmoji('🎚️')
      .setLabel('Audio FX')
      .setStyle(ButtonStyle.Secondary),
    new ButtonBuilder()
      .setCustomId('cc_bot_config')
      .setEmoji('⚙️')
      .setLabel('Config')
      .setStyle(ButtonStyle.Secondary)
  );

  // Row 4: Full Studio Filter Selector
  const filterSelect = new StringSelectMenuBuilder()
    .setCustomId('cc_filter_select')
    .setPlaceholder(
      filterId === 'off'
        ? '🎛️ Select Studio Filter (Hi-Fi Crystal, Spatial 3D, Bass...)'
        : `🎛️ Active Filter: ${filterInfo.name}`
    )
    .addOptions(
      Object.values(FILTERS).map((f) => ({
        label: f.name,
        description: f.description.slice(0, 95),
        value: f.id,
        emoji: f.emoji,
        default: f.id === filterId,
      }))
    );

  const row4 = new ActionRowBuilder().addComponents(filterSelect);
  container.addActionRowComponents(row1, row2, row3, row4);

  const banner = getBannerAttachment();
  return {
    components: [container],
    flags: MessageFlags.IsComponentsV2,
    ...(banner ? { files: [banner] } : {}),
  };
}

function buildSetupPromptPayload(guildId) {
  const settings = getGuildSettings(guildId);
  const currentLine = settings.controlChannelId
    ? `-# currently active in <#${settings.controlChannelId}>`
    : '-# no control centre channel configured yet';

  const container = new ContainerBuilder()
    .setAccentColor(COLORS.ACCENT)
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(
        [
          '### 🎛️ setup viola control centre',
          'Pick an existing text channel below or auto-create a dedicated channel. I will automatically write the channel description and anchor the live Control Centre panel there.',
          currentLine,
        ].join('\n')
      )
    )
    .addSeparatorComponents(
      new SeparatorBuilder().setSpacing(SeparatorSpacingSize.Small).setDivider(true)
    );

  const channelSelect = new ChannelSelectMenuBuilder()
    .setCustomId('cc_setup_pick_channel')
    .setPlaceholder('📺 Choose an existing text channel...')
    .setChannelTypes(ChannelType.GuildText);

  const buttons = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId('cc_setup_create')
      .setEmoji('✨')
      .setLabel('Create #viola-control-centre')
      .setStyle(ButtonStyle.Primary),
    new ButtonBuilder()
      .setCustomId('cc_setup_disable')
      .setEmoji('🗑️')
      .setLabel('Disable')
      .setStyle(ButtonStyle.Danger)
      .setDisabled(!settings.controlChannelId)
  );

  container.addActionRowComponents(
    new ActionRowBuilder().addComponents(channelSelect),
    buttons
  );

  return {
    components: [container],
    flags: MessageFlags.IsComponentsV2,
    ephemeral: true,
  };
}

function buildAudioSettingsDrawer(guildId, player = null) {
  const settings = getGuildSettings(guildId);
  const speed = player ? player.speed : 1.0;
  const pitch = player ? player.pitch : 1.0;
  const bassGain = player ? player.bassGain : 0;
  const vol = player ? player.volume : settings.defaultVolume ?? 100;
  const qualityId = player?.quality || settings.quality || 'hifi';
  const qualityInfo = AUDIO_QUALITIES[qualityId] || AUDIO_QUALITIES.hifi;
  const filterInfo = FILTERS[player?.filterId || (qualityId === 'hifi' ? 'hifi' : 'off')] || FILTERS.off;

  const container = new ContainerBuilder()
    .setAccentColor(COLORS.ACCENT)
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(
        [
          '### 🎚️ audio settings',
          `-# mode **${qualityInfo.label}** • filter **${filterInfo.name}** • vol **${vol}%**`,
          `-# bass **${bassGain >= 0 ? `+${bassGain}` : bassGain} dB** • speed **${speed}x** • pitch **${pitch}x**`,
        ].join('\n')
      )
    )
    .addSeparatorComponents(
      new SeparatorBuilder().setSpacing(SeparatorSpacingSize.Small).setDivider(true)
    );

  const row1 = new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId('cc_fx_bass_down').setEmoji('🔉').setLabel('Bass -3dB').setStyle(ButtonStyle.Secondary),
    new ButtonBuilder().setCustomId('cc_fx_bass_up').setEmoji('🔊').setLabel('Bass +3dB').setStyle(ButtonStyle.Secondary),
    new ButtonBuilder().setCustomId('cc_fx_speed_down').setEmoji('🐢').setLabel('Speed -0.1x').setStyle(ButtonStyle.Secondary),
    new ButtonBuilder().setCustomId('cc_fx_speed_up').setEmoji('⚡').setLabel('Speed +0.1x').setStyle(ButtonStyle.Secondary)
  );

  const row2 = new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId('cc_fx_modal').setEmoji('🎛️').setLabel('Custom Values').setStyle(ButtonStyle.Primary),
    new ButtonBuilder().setCustomId('cc_fx_reset').setEmoji('⚪').setLabel('Reset to Pure').setStyle(ButtonStyle.Danger)
  );

  container.addActionRowComponents(row1, row2);
  return {
    components: [container],
    flags: MessageFlags.IsComponentsV2,
    ephemeral: true,
  };
}

function buildBotConfigDrawer(guildId, player = null) {
  const settings = getGuildSettings(guildId);
  const autoplay = player ? player.autoplay : settings.autoplay;
  const stay247 = player ? player.stay247 : settings.stay247;

  const container = new ContainerBuilder()
    .setAccentColor(COLORS.PRIMARY)
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(
        [
          '### ⚙️ bot configuration',
          `-# prefix \`${settings.prefix}\` • dj role ${settings.djRoleId ? `<@&${settings.djRoleId}>` : '**everyone**'} • control <#${settings.controlChannelId}>`,
          `-# vc status **${settings.vcStatusEnabled ? 'on' : 'off'}** • cards **${settings.announceSongs ? 'on' : 'off'}** • autoplay **${autoplay ? 'on' : 'off'}** • 24/7 **${stay247 ? 'on' : 'off'}**`,
        ].join('\n')
      )
    )
    .addSeparatorComponents(
      new SeparatorBuilder().setSpacing(SeparatorSpacingSize.Small).setDivider(true)
    );

  const row1 = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId('cc_cfg_vcstatus')
      .setEmoji('💠')
      .setLabel(settings.vcStatusEnabled ? 'VC Status: On' : 'VC Status: Off')
      .setStyle(settings.vcStatusEnabled ? ButtonStyle.Success : ButtonStyle.Secondary),
    new ButtonBuilder()
      .setCustomId('cc_cfg_announce')
      .setEmoji('🖼️')
      .setLabel(settings.announceSongs ? 'Cards: On' : 'Cards: Off')
      .setStyle(settings.announceSongs ? ButtonStyle.Success : ButtonStyle.Secondary),
    new ButtonBuilder()
      .setCustomId('cc_cfg_prefix_modal')
      .setEmoji('✏️')
      .setLabel(`Prefix (${settings.prefix})`)
      .setStyle(ButtonStyle.Secondary),
    new ButtonBuilder()
      .setCustomId('cc_cfg_dj_clear')
      .setEmoji('🎛️')
      .setLabel('Clear DJ Role')
      .setStyle(ButtonStyle.Secondary)
      .setDisabled(!settings.djRoleId)
  );

  const row2 = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId('cc_cfg_reanchor')
      .setEmoji('🔄')
      .setLabel('Re-send Panel to Bottom')
      .setStyle(ButtonStyle.Primary),
    new ButtonBuilder()
      .setCustomId('cc_setup_disable')
      .setEmoji('🗑️')
      .setLabel('Disable Control Centre')
      .setStyle(ButtonStyle.Danger)
  );

  container.addActionRowComponents(row1, row2);
  return {
    components: [container],
    flags: MessageFlags.IsComponentsV2,
    allowedMentions: { parse: [] },
    ephemeral: true,
  };
}

let playerResolver = null;

function setPlayerResolver(fn) {
  playerResolver = fn;
}

async function _performSyncControlCenter(client, guildId, getPlayerFn, { recreate = false } = {}) {
  const settings = getGuildSettings(guildId);
  if (!settings.controlChannelId || !client) return null;

  let channel = client.channels?.cache?.get(settings.controlChannelId);
  if (!channel && client.channels?.fetch) {
    channel = await client.channels.fetch(settings.controlChannelId).catch((err) => {
      if (err?.code === 10003) {
        updateGuildSettings(guildId, { controlChannelId: null, controlMessageId: null });
      }
      return null;
    });
  }
  if (!channel || !channel.isTextBased()) return null;

  const resolve = getPlayerFn || playerResolver;
  const player = resolve ? resolve(guildId) : null;
  const payload = buildControlCenterPayload(guildId, player);

  if (settings.controlMessageId) {
    const existing = await channel.messages.fetch(settings.controlMessageId).catch((err) => {
      if (err?.code === 10008) return 'MISSING';
      return null;
    });

    if (existing && existing !== 'MISSING') {
      if (!recreate) {
        await existing.edit(payload).catch(() => {});
        return existing;
      }
      await existing.delete().catch(() => {});
    }
  }

  const sent = await channel.send(payload);
  updateGuildSettings(guildId, { controlMessageId: sent.id });
  return sent;
}

async function syncControlCenter(client, guildId, getPlayerFn = null, opts = {}) {
  if (!guildId || !client) return null;
  const settings = getGuildSettings(guildId);
  if (!settings.controlChannelId) return null;

  let state = syncInFlight.get(guildId);
  if (!state) {
    state = { running: false, queued: false, recreate: false };
    syncInFlight.set(guildId, state);
  }
  if (opts.recreate) state.recreate = true;

  if (state.running) {
    state.queued = true;
    return null;
  }

  state.running = true;
  let lastResult = null;
  try {
    do {
      state.queued = false;
      const shouldRecreate = state.recreate;
      state.recreate = false;
      lastResult = await _performSyncControlCenter(client, guildId, getPlayerFn, {
        recreate: shouldRecreate,
      }).catch(() => null);
    } while (state.queued);
  } finally {
    state.running = false;
    if (!state.queued) {
      syncInFlight.delete(guildId);
    }
  }

  return lastResult;
}

module.exports = {
  BANNER_PATH,
  CONTROL_CHANNEL_TOPIC,
  setPlayerResolver,
  buildControlCenterPayload,
  buildSetupPromptPayload,
  buildAudioSettingsDrawer,
  buildBotConfigDrawer,
  syncControlCenter,
};
