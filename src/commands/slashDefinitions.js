const { SlashCommandBuilder, PermissionFlagsBits, ChannelType } = require('discord.js');
const { FILTERS, AUDIO_QUALITIES } = require('../config/constants');

const filterChoices = Object.values(FILTERS).map((f) => ({
  name: `${f.emoji} ${f.name}`,
  value: f.id,
}));

const qualityChoices = Object.values(AUDIO_QUALITIES).map((q) => ({
  name: q.label,
  value: q.id,
}));

function buildSlashCommands() {
  return [
    new SlashCommandBuilder()
      .setName('play')
      .setDescription('Play a song, playlist, or Spotify/YouTube/SoundCloud URL')
      .addStringOption((o) =>
        o.setName('query').setDescription('Song name, URL, or Spotify/YouTube link').setRequired(true)
      ),

    new SlashCommandBuilder()
      .setName('insert')
      .setDescription('Insert a song right next in queue (position 1)')
      .addStringOption((o) => o.setName('query').setDescription('Song name or URL').setRequired(true)),

    new SlashCommandBuilder()
      .setName('playtop')
      .setDescription('Play a song immediately at the top of the queue')
      .addStringOption((o) => o.setName('query').setDescription('Song name or URL').setRequired(true)),

    new SlashCommandBuilder()
      .setName('search')
      .setDescription('Search and choose from top 5 tracks')
      .addStringOption((o) => o.setName('query').setDescription('What to search for').setRequired(true)),

    new SlashCommandBuilder().setName('pause').setDescription('Pause playback'),
    new SlashCommandBuilder().setName('resume').setDescription('Resume playback'),
    new SlashCommandBuilder().setName('skip').setDescription('Skip the current track'),
    new SlashCommandBuilder().setName('previous').setDescription('Play the previous track from history'),
    new SlashCommandBuilder().setName('replay').setDescription('Restart the current track from 0:00'),
    new SlashCommandBuilder().setName('stop').setDescription('Stop music and clear the queue'),

    new SlashCommandBuilder()
      .setName('skipto')
      .setDescription('Jump directly to a track position in the queue')
      .addIntegerOption((o) => o.setName('position').setDescription('Queue position (1+)').setRequired(true).setMinValue(1)),

    new SlashCommandBuilder()
      .setName('seek')
      .setDescription('Seek to a timestamp (e.g. 1:30 or 90)')
      .addStringOption((o) => o.setName('time').setDescription('Timestamp like 1:30 or 90').setRequired(true)),

    new SlashCommandBuilder()
      .setName('forward')
      .setDescription('Skip forward in the current track')
      .addIntegerOption((o) => o.setName('seconds').setDescription('Seconds (default 10)').setMinValue(1).setMaxValue(600)),

    new SlashCommandBuilder()
      .setName('rewind')
      .setDescription('Rewind in the current track')
      .addIntegerOption((o) => o.setName('seconds').setDescription('Seconds (default 10)').setMinValue(1).setMaxValue(600)),

    new SlashCommandBuilder().setName('nowplaying').setDescription('Show the live Now Playing card & buttons'),
    new SlashCommandBuilder().setName('queue').setDescription('View and manage the current queue'),
    new SlashCommandBuilder().setName('shuffle').setDescription('Shuffle the queue'),
    new SlashCommandBuilder().setName('clear').setDescription('Clear all upcoming tracks in the queue'),
    new SlashCommandBuilder().setName('history').setDescription('Show recently played tracks'),
    new SlashCommandBuilder().setName('grab').setDescription('DM yourself the current song details'),

    new SlashCommandBuilder()
      .setName('loop')
      .setDescription('Set loop mode')
      .addStringOption((o) =>
        o
          .setName('mode')
          .setDescription('Loop mode')
          .setRequired(true)
          .addChoices(
            { name: 'Off', value: 'off' },
            { name: 'Track', value: 'track' },
            { name: 'Queue', value: 'queue' }
          )
      ),

    new SlashCommandBuilder()
      .setName('remove')
      .setDescription('Remove a track from the queue')
      .addIntegerOption((o) => o.setName('position').setDescription('Queue position').setRequired(true).setMinValue(1)),

    new SlashCommandBuilder()
      .setName('move')
      .setDescription('Move a queued track to another position')
      .addIntegerOption((o) => o.setName('from').setDescription('Current position').setRequired(true).setMinValue(1))
      .addIntegerOption((o) => o.setName('to').setDescription('New position').setRequired(true).setMinValue(1)),

    new SlashCommandBuilder()
      .setName('filter')
      .setDescription('Apply a studio FFmpeg audio filter in real time')
      .addStringOption((o) =>
        o
          .setName('preset')
          .setDescription('Choose filter preset')
          .setRequired(true)
          .addChoices(...filterChoices)
      ),

    new SlashCommandBuilder()
      .setName('bassboost')
      .setDescription('Set custom bass gain in dB (-15 to +20, 0 = off)')
      .addIntegerOption((o) => o.setName('gain').setDescription('Gain in dB').setRequired(true).setMinValue(-15).setMaxValue(20)),

    new SlashCommandBuilder()
      .setName('speed')
      .setDescription('Adjust playback speed (0.5 to 2.0, 1.0 = normal)')
      .addNumberOption((o) => o.setName('multiplier').setDescription('Speed multiplier').setRequired(true).setMinValue(0.5).setMaxValue(2.0)),

    new SlashCommandBuilder()
      .setName('pitch')
      .setDescription('Adjust vocal/audio pitch (0.5 to 2.0, 1.0 = normal)')
      .addNumberOption((o) => o.setName('multiplier').setDescription('Pitch multiplier').setRequired(true).setMinValue(0.5).setMaxValue(2.0)),

    new SlashCommandBuilder()
      .setName('volume')
      .setDescription('Set playback volume (0 to 200%)')
      .addIntegerOption((o) => o.setName('percent').setDescription('Volume %').setRequired(true).setMinValue(0).setMaxValue(200)),

    new SlashCommandBuilder()
      .setName('quality')
      .setDescription('Switch audio mastering quality mode')
      .addStringOption((o) =>
        o
          .setName('mode')
          .setDescription('Quality mode')
          .setRequired(true)
          .addChoices(...qualityChoices)
      ),

    new SlashCommandBuilder()
      .setName('lyrics')
      .setDescription('Get live synced or full lyrics (100% free via LRCLIB)')
      .addStringOption((o) => o.setName('query').setDescription('Optional song name (defaults to current track)')),

    new SlashCommandBuilder()
      .setName('vcstatus')
      .setDescription('Configure automatic Voice Channel status updates')
      .addSubcommand((s) => s.setName('toggle').setDescription('Enable or disable VC status updates'))
      .addSubcommand((s) =>
        s
          .setName('format')
          .setDescription('Customize VC status format (tokens: {emoji}, {title}, {artist}, {state})')
          .addStringOption((o) => o.setName('template').setDescription('Template string').setRequired(true))
      ),

    new SlashCommandBuilder().setName('247').setDescription('Toggle 24/7 stay-in-voice mode (persists across restarts)'),
    new SlashCommandBuilder().setName('autoplay').setDescription('Toggle Autoplay related tracks when queue ends'),

    new SlashCommandBuilder()
      .setName('sleep')
      .setDescription('Set a sleep timer to auto-stop music (0 to cancel)')
      .addIntegerOption((o) => o.setName('minutes').setDescription('Minutes until stop (0 = cancel)').setRequired(true).setMinValue(0).setMaxValue(720)),

    new SlashCommandBuilder()
      .setName('dj')
      .setDescription('Set or clear the DJ role required for controls (Admin only)')
      .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
      .addRoleOption((o) => o.setName('role').setDescription('Leave empty to allow everyone')),

    new SlashCommandBuilder()
      .setName('prefix')
      .setDescription('Change the bot text prefix for this server (Admin only)')
      .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
      .addStringOption((o) => o.setName('symbol').setDescription('New prefix (e.g. ! or ?)').setRequired(true).setMaxLength(5)),

    new SlashCommandBuilder()
      .setName('noprefix')
      .setDescription('Manage premium No-Prefix access for users (Bot Owner only)')
      .addSubcommand((s) =>
        s
          .setName('add')
          .setDescription('Allow a user to use bot commands without a prefix')
          .addUserOption((o) => o.setName('user').setDescription('User to grant no-prefix access').setRequired(true))
      )
      .addSubcommand((s) =>
        s
          .setName('remove')
          .setDescription('Revoke no-prefix access from a user')
          .addUserOption((o) => o.setName('user').setDescription('User to revoke no-prefix access from').setRequired(true))
      )
      .addSubcommand((s) =>
        s.setName('list').setDescription('View all users who have no-prefix access')
      ),

    new SlashCommandBuilder().setName('settings').setDescription('Open server settings panel'),
    new SlashCommandBuilder()
      .setName('setup')
      .setDescription('Setup the dedicated Gen-Z Viola Control Centre music channel (Admin only)')
      .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
      .addSubcommand((s) =>
        s.setName('menu').setDescription('Open interactive Control Centre setup (choose or create channel)')
      )
      .addSubcommand((s) =>
        s
          .setName('channel')
          .setDescription('Use an existing text channel for Viola Control Centre')
          .addChannelOption((o) =>
            o
              .setName('target')
              .setDescription('Text channel to turn into Control Centre')
              .addChannelTypes(ChannelType.GuildText)
              .setRequired(true)
          )
      )
      .addSubcommand((s) =>
        s
          .setName('auto')
          .setDescription('Auto-create a dedicated Control Centre channel with description & panel')
          .addStringOption((o) =>
            o.setName('name').setDescription('Channel name (default: viola-control-centre)').setMaxLength(80)
          )
      )
      .addSubcommand((s) =>
        s.setName('off').setDescription('Disable Viola Control Centre in this server')
      ),
    new SlashCommandBuilder().setName('stats').setDescription('Show bot ping, audio bitrate, active filter & resource stats'),
    new SlashCommandBuilder().setName('about').setDescription('Show bot info, developer credits, and support server'),
    new SlashCommandBuilder().setName('invite').setDescription('Get the bot invite link to add Viola Music to your server'),
    new SlashCommandBuilder().setName('help').setDescription('Browse all commands & features'),
  ].map((cmd) => cmd.toJSON());
}

module.exports = {
  buildSlashCommands,
};
