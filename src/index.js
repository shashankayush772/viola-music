require('dotenv/config');

const { ActivityType, Client, Events, GatewayIntentBits, MessageFlags, REST, Routes } = require('discord.js');
const { closeDatabase, getAll247Guilds, getGuildSettings, hasNoPrefix, initDatabase } = require('./db/database');
const { lavalinkManager } = require('./audio/LavalinkManager');
const { buildSlashCommands } = require('./commands/slashDefinitions');
const {
  dispatchCommand,
  handleEnqueueFlow,
  makePrefixOptionReader,
  makeSlashOptionReader,
  resolveCommandName,
} = require('./commands/commandHandlers');
const {
  createControlCenterMessageContext,
  createInteractionContext,
  createMessageContext,
  getOrCreatePlayer,
  getPlayer,
  isBotOwner,
  players,
} = require('./commands/helpers');
const {
  handleButtonInteraction,
  handleModalSubmitInteraction,
  handleSelectMenuInteraction,
} = require('./commands/componentHandlers');
const { startWebServer } = require('./web/server');

const token = process.env.DISCORD_TOKEN;
if (!token || token === 'your_discord_bot_token_here') {
  console.error('❌ Missing DISCORD_TOKEN in .env! Copy .env.example to .env and add your bot token.');
  process.exit(1);
}

const client = new Client({
  intents: [
    GatewayIntentBits.Guilds,
    GatewayIntentBits.GuildVoiceStates,
    GatewayIntentBits.GuildMessages,
    GatewayIntentBits.MessageContent,
  ],
});

const emptyVcTimers = new Map();
let presenceTimer = null;
const webServer = startWebServer(client, players);

function startRotatingPresence(readyClient) {
  let idx = 0;

  const applyPresence = () => {
    const totalServers = readyClient.guilds.cache.size;
    const totalMembers = readyClient.guilds.cache.reduce((sum, g) => sum + (g.memberCount || 0), 0);
    let activeStreams = 0;
    for (const p of players.values()) {
      if (p.current) activeStreams += 1;
    }

    const statuses = [
      { name: '/play • Hi-Fi Lossless Audio', type: ActivityType.Listening },
      {
        name:
          activeStreams > 0
            ? `${activeStreams} voice channel${activeStreams === 1 ? '' : 's'} right now`
            : '/help | @Viola Music play',
        type: activeStreams > 0 ? ActivityType.Listening : ActivityType.Playing,
      },
      { name: '22 Studio Filters • /filter', type: ActivityType.Listening },
      { name: '🤖 Verified by Discord!', type: ActivityType.Playing },
      { name: 'Developed by Ayushh <3', type: ActivityType.Watching },
      {
        name: `${totalMembers.toLocaleString()} members in ${totalServers.toLocaleString()} servers`,
        type: ActivityType.Watching,
      },
    ];

    const current = statuses[idx % statuses.length];
    idx += 1;
    readyClient.user.setPresence({
      status: 'online',
      activities: [current],
    });
  };

  applyPresence();
  if (presenceTimer) clearInterval(presenceTimer);
  presenceTimer = setInterval(applyPresence, 20000);
  presenceTimer.unref();
}

async function registerGlobalSlashCommands(clientId) {
  const rest = new REST({ version: '10' }).setToken(token);
  const body = buildSlashCommands();
  await rest.put(Routes.applicationCommands(clientId), { body });
  console.log(`✅ Registered ${body.length} slash commands globally.`);
}

async function restore247Connections() {
  const entries = getAll247Guilds();
  for (const cfg of entries) {
    try {
      const guild = client.guilds.cache.get(cfg.guildId);
      const vc = guild?.channels.cache.get(cfg.voiceChannelId);
      if (!vc || !vc.isVoiceBased()) continue;
      const player = getOrCreatePlayer(client, cfg.guildId);
      await player.connect(vc, cfg.textChannelId);
      console.log(`🌙 Restored 24/7 VC connection in ${guild.name} -> #${vc.name}`);
    } catch (err) {
      console.warn(`⚠️ Failed 24/7 restore for guild ${cfg.guildId}: ${err.message}`);
    }
  }
}

client.once(Events.ClientReady, async (readyClient) => {
  console.log(`🎶 Logged in as ${readyClient.user.tag} (${readyClient.guilds.cache.size} servers)`);

  await readyClient.application?.fetch().catch(() => { });
  startRotatingPresence(readyClient);

  await lavalinkManager.init(readyClient.user.id);

  try {
    await registerGlobalSlashCommands(readyClient.user.id);
  } catch (err) {
    console.error('⚠️ Slash command registration error:', err.message);
  }

  await restore247Connections();
});

client.on(Events.Raw, (packet) => {
  lavalinkManager.handleRawPacket(packet);
});

lavalinkManager.on('dispatch', (node, payload) => {
  if (!payload?.guildId) return;
  const player = getPlayer(payload.guildId);
  if (player) {
    player.handleLavalinkDispatch(node, payload).catch((err) => {
      console.error(`[LavalinkDispatch:${payload.guildId}]`, err.message);
    });
  }
});

lavalinkManager.on('voiceServerUpdate', (guildId, voiceEntry) => {
  const player = getPlayer(guildId);
  if (player) {
    player.sendVoiceUpdateToLavalink(voiceEntry).catch(() => { });
  }
});

lavalinkManager.on('nodeReady', (node, payload) => {
  const resumed = Boolean(payload?.resumed);
  for (const player of players.values()) {
    if (lavalinkManager.guildNodes.get(player.guildId) !== node.name) continue;
    player.clearDisconnectFailoverTimer();
    if (resumed) {
      if (player._voiceBoundSessionKey?.startsWith(`${node.name}:`)) {
        player._voiceBoundSessionKey = `${node.name}:${node.sessionId}`;
      }
      continue;
    }
    if (player.current && player.voiceChannelId) {
      player.recoverPlayback({ reason: `node ${node.name} new session` }).catch((err) => {
        console.warn(`[Recovery:${player.guildId}] ${err.message}`);
      });
    }
  }
});

lavalinkManager.on('nodeDisconnected', (node) => {
  for (const player of players.values()) {
    if (lavalinkManager.guildNodes.get(player.guildId) !== node.name) continue;
    if (!player.current || !player.voiceChannelId || player.paused) continue;
    player.clearDisconnectFailoverTimer();
    player._disconnectFailoverTimer = setTimeout(() => {
      player._disconnectFailoverTimer = null;
      if (node.connected && node.sessionId) return;
      if (!player.current || !player.voiceChannelId || player.paused) return;
      const alt = lavalinkManager.getAlternativeNode(node.name);
      if (!alt) return;
      player
        .recoverPlayback({
          reason: `failover from ${node.name}`,
          preferAlternateNode: true,
        })
        .catch((err) => {
          console.warn(`[Recovery:${player.guildId}] ${err.message}`);
        });
    }, 3000);
    player._disconnectFailoverTimer.unref?.();
  }
});

client.on(Events.InteractionCreate, async (interaction) => {
  if (!interaction.guildId) return;

  try {
    if (interaction.isChatInputCommand()) {
      const ctx = createInteractionContext(interaction);
      const reader = makeSlashOptionReader(interaction);
      await dispatchCommand(interaction.commandName, ctx, reader);
    } else if (interaction.isButton()) {
      await handleButtonInteraction(interaction);
    } else if (interaction.isAnySelectMenu()) {
      await handleSelectMenuInteraction(interaction);
    } else if (interaction.isModalSubmit()) {
      await handleModalSubmitInteraction(interaction);
    }
  } catch (err) {
    if (err?.code === 10062) {
      console.warn('[Interaction] Skipped expired interaction (10062 Unknown interaction).');
      return;
    }
    console.error('[Interaction Error]', err);
    const msg = `❌ Something went wrong: \`${err.message || 'Unknown error'}\``;
    if (interaction.deferred || interaction.replied) {
      await interaction.followUp({ content: msg, flags: MessageFlags.Ephemeral }).catch(() => { });
    } else {
      await interaction.reply({ content: msg, flags: MessageFlags.Ephemeral }).catch(() => { });
    }
  }
});

client.on(Events.MessageCreate, async (message) => {
  if (message.author.bot || !message.guildId) return;

  const settings = getGuildSettings(message.guildId);
  const prefix = settings.prefix || '!';
  const content = message.content.trim();
  const botId = client.user?.id;
  const mentionMatch = botId ? content.match(new RegExp(`^<@!?${botId}>(?:\\s+(.*))?$`, 's')) : null;
  const inControlCenter = Boolean(settings.controlChannelId && message.channelId === settings.controlChannelId);

  let raw = '';
  if (mentionMatch) {
    raw = (mentionMatch[1] || '').trim();
    if (!raw) {
      if (inControlCenter) {
        setTimeout(() => message.delete().catch(() => {}), 1500).unref?.();
        return;
      }
      await message
        .reply(
          `🎶 Hey! My prefix here is \`${prefix}\` — try \`/play\`, \`${prefix}play <song>\`, or \`@${client.user.username} play <song>\`. Run \`/help\` for all commands!`
        )
        .catch(() => { });
      return;
    }
  } else if (content.startsWith(prefix)) {
    raw = content.slice(prefix.length).trim();
    if (!raw) return;
  } else if (inControlCenter) {
    const firstAttachment = [...message.attachments.values()][0] || null;
    if (!content && !firstAttachment) return;

    const ccCtx = createControlCenterMessageContext(message);
    try {
      await handleEnqueueFlow(ccCtx, content, firstAttachment);
    } catch (err) {
      console.error('[ControlCentre Enqueue Error]', err);
      await ccCtx.reply({ content: `❌ Error: \`${err.message || 'Unknown error'}\`` }).catch(() => {});
    }
    return;
  } else {
    if (!content) return;
    const firstWord = content.split(/\s+/)[0].toLowerCase();
    const canonical = resolveCommandName(firstWord);
    if (!canonical) return;

    if (hasNoPrefix(message.author.id)) {
      raw = content;
    } else if (canonical === 'noprefix' && (await isBotOwner(client, message.author.id))) {
      raw = content;
    } else {
      return;
    }
  }

  const parts = raw.split(/\s+/);
  const cmdName = parts.shift().toLowerCase();
  const ctx = inControlCenter
    ? createControlCenterMessageContext(message)
    : createMessageContext(message, parts);
  if (inControlCenter) ctx.args = parts;
  const reader = makePrefixOptionReader(parts);

  try {
    await dispatchCommand(cmdName, ctx, reader);
  } catch (err) {
    console.error('[Prefix Command Error]', err);
    await message.reply(`❌ Error: \`${err.message || 'Unknown error'}\``).catch(() => { });
  }
});

client.on(Events.VoiceStateUpdate, async (oldState, newState) => {
  const guildId = newState.guild.id;
  const player = getPlayer(guildId);
  if (!player) return;

  const botId = client.user?.id;
  if (newState.id === botId) {
    // Bot moved channels or disconnected
    if (!newState.channelId) {
      if (player._recoveringVoice) return;
      player.destroy(true);
      players.delete(guildId);
    } else if (oldState.channelId !== newState.channelId) {
      player.voiceChannelId = newState.channelId;
      await player.syncVoiceStatus();
    }
    return;
  }

  // Auto-leave if everyone left the VC (unless 24/7 mode is active)
  const botVc = newState.guild.members.me?.voice?.channel;
  if (!botVc) return;

  const humanCount = botVc.members.filter((m) => !m.user.bot).size;
  if (humanCount === 0) {
    if (emptyVcTimers.has(guildId)) return;
    const settings = getGuildSettings(guildId);
    if (settings.stay247) return;

    const timer = setTimeout(async () => {
      emptyVcTimers.delete(guildId);
      const currentVc = newState.guild.members.me?.voice?.channel;
      if (currentVc && currentVc.members.filter((m) => !m.user.bot).size === 0) {
        await player._sendNotice('👋 Everyone left the voice channel — disconnecting to save resources.');
        player.destroy(false);
        players.delete(guildId);
      }
    }, 2 * 60 * 1000);
    timer.unref();
    emptyVcTimers.set(guildId, timer);
  } else if (emptyVcTimers.has(guildId)) {
    clearTimeout(emptyVcTimers.get(guildId));
    emptyVcTimers.delete(guildId);
  }
});

async function shutdown() {
  console.log('\n🛑 Shutting down Viola Music...');
  if (presenceTimer) {
    clearInterval(presenceTimer);
    presenceTimer = null;
  }
  try {
    webServer?.close();
  } catch {
    // ignore
  }
  for (const player of players.values()) {
    try {
      await player.stop({ disconnectIfNot247: true });
      player.destroy(false);
    } catch {
      // ignore
    }
  }
  lavalinkManager.destroyAll();
  client.destroy();
  await closeDatabase().catch(() => { });
  process.exit(0);
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
process.on('unhandledRejection', (err) => {
  console.error('[Unhandled Rejection]', err);
});

(async () => {
  await initDatabase();
  await client.login(token);
})().catch((err) => {
  console.error('❌ Failed to start Viola Music:', err);
  process.exit(1);
});
