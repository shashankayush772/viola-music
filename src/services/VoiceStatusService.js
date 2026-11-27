const lastStatusByChannel = new Map();
const permissionWarnedGuilds = new Set();

const PLAYING_EMOJI = '<:Psyduck:1075710135156097104>';

function formatVcStatusText(track, { paused = false, format = '{emoji} {title} — {artist}' } = {}) {
  if (!track) return '';
  const emoji = paused ? `${PLAYING_EMOJI} ⏸️` : PLAYING_EMOJI;
  const rendered = String(format || '{emoji} {title} — {artist}')
    .replace(/\{emoji\}/g, emoji)
    .replace(/\{title\}/g, track.title || 'Unknown')
    .replace(/\{artist\}/g, track.artist || 'Unknown')
    .replace(/\{state\}/g, paused ? 'Paused' : 'Playing');

  const finalStr = paused && !format.includes('{emoji}') && !format.includes('{state}')
    ? `⏸️ Paused: ${rendered}`
    : rendered;

  return finalStr.slice(0, 500);
}

async function setRawVoiceStatus(client, voiceChannelId, statusText) {
  if (!voiceChannelId) return;
  const clean = String(statusText || '').slice(0, 500);

  if (lastStatusByChannel.get(voiceChannelId) === clean) {
    return;
  }

  try {
    await client.rest.put(`/channels/${voiceChannelId}/voice-status`, {
      body: { status: clean },
    });
    lastStatusByChannel.set(voiceChannelId, clean);
  } catch (err) {
    // 50013 = Missing Permissions (Set Voice Channel Status)
    if (err?.code === 50013 || err?.status === 403) {
      const ch = client.channels.cache.get(voiceChannelId);
      const guildId = ch?.guildId;
      if (guildId && !permissionWarnedGuilds.has(guildId)) {
        permissionWarnedGuilds.add(guildId);
        console.warn(
          `[VoiceStatus] Missing "Set Voice Channel Status" permission in guild ${guildId}`
        );
      }
      return;
    }
    // Non-fatal (e.g. channel deleted or rate-limited)
  }
}

async function updateVoiceStatus(client, voiceChannelId, track, options = {}) {
  const status = formatVcStatusText(track, options);
  await setRawVoiceStatus(client, voiceChannelId, status);
}

async function clearVoiceStatus(client, voiceChannelId) {
  await setRawVoiceStatus(client, voiceChannelId, '');
}

module.exports = {
  formatVcStatusText,
  updateVoiceStatus,
  clearVoiceStatus,
};
