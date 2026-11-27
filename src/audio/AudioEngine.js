const fs = require('node:fs');
const { spawn } = require('node:child_process');
const { createAudioResource, StreamType } = require('@discordjs/voice');
const ffmpegStaticPath = require('ffmpeg-static');
const { AUDIO_QUALITIES, FILTERS } = require('../config/constants');

const ffmpegPath =
  process.platform === 'linux'
    ? 'ffmpeg'
    : ffmpegStaticPath && fs.existsSync(ffmpegStaticPath)
      ? ffmpegStaticPath
      : 'ffmpeg';

/**
 * Build an FFmpeg audio filter graph combining quality mode, preset filter, custom speed/pitch/bass.
 */
function buildFilterChain({ quality = 'hifi', filterId = 'off', speed = 1.0, pitch = 1.0, bassGain = 0, volume = 100 }) {
  const parts = [];

  // On low-CPU free cloud hosts (Render), avoid stacking 3-band EQ when no filter is active
  const effectiveQuality = process.env.RENDER === 'true' && quality === 'hifi' ? 'balanced' : quality;
  const qualityCfg = AUDIO_QUALITIES[effectiveQuality] || AUDIO_QUALITIES.balanced;
  if (qualityCfg.filter && filterId === 'off' && bassGain === 0) {
    parts.push(qualityCfg.filter);
  }

  // Preset filter
  const preset = FILTERS[filterId];
  if (preset && preset.ffmpeg) {
    parts.push(preset.ffmpeg);
  }

  // Custom extra bass gain
  if (bassGain !== 0) {
    const clamped = Math.max(-15, Math.min(20, Number(bassGain) || 0));
    parts.push(`bass=g=${clamped}:f=95:w=0.6`);
  }

  // Custom pitch (changes rate then resamples back, keeping tempo adjustments independent)
  if (pitch !== 1.0) {
    const p = Math.max(0.5, Math.min(2.0, Number(pitch) || 1.0));
    parts.push(`asetrate=48000*${p},aresample=48000`);
    if (speed === 1.0) {
      parts.push(`atempo=${(1 / p).toFixed(4)}`);
    }
  }

  // Custom speed via atempo (chain 0.5-2.0 cleanly)
  if (speed !== 1.0) {
    let s = Math.max(0.5, Math.min(2.0, Number(speed) || 1.0));
    if (pitch !== 1.0) {
      s = Math.max(0.5, Math.min(2.0, s / Math.max(0.5, Math.min(2.0, Number(pitch) || 1.0))));
    }
    parts.push(`atempo=${s.toFixed(4)}`);
  }

  // Handle volume in C inside FFmpeg to avoid JS VolumeTransformer CPU overhead
  const volNum = Math.max(0, Math.min(200, Number(volume ?? 100)));
  if (volNum !== 100) {
    parts.push(`volume=${(volNum / 100).toFixed(3)}`);
  }

  // Safety limiter whenever any dynamic boost/effect is active
  if (parts.length > 0 && !parts[parts.length - 1].includes('alimiter')) {
    parts.push('alimiter=limit=0.95');
  }

  return parts.join(',');
}

/**
 * Spawn FFmpeg encoding directly to native C libopus (OggOpus) so Node.js avoids heavy JS Opus encoding.
 */
function createFfmpegAudioResource(streamInfo, options = {}) {
  const {
    seekSeconds = 0,
    quality = 'hifi',
    filterId = 'off',
    speed = 1.0,
    pitch = 1.0,
    bassGain = 0,
    volume = 100,
    channelBitrate = 96000,
    isLive = false,
  } = options;

  const args = ['-hide_banner', '-loglevel', 'error'];
  const isHls =
    Boolean(streamInfo.isHls) ||
    /\.m3u8(\?|$)/i.test(streamInfo.streamUrl) ||
    /\/playlist\.m3u8|media-streaming\.soundcloud\.cloud/i.test(streamInfo.streamUrl);

  if (!isLive && !isHls && streamInfo.streamUrl.startsWith('http')) {
    args.push('-reconnect', '1', '-reconnect_streamed', '1', '-reconnect_delay_max', '5');
  }

  if (streamInfo.httpHeaders && typeof streamInfo.httpHeaders === 'object') {
    const headerLines = Object.entries(streamInfo.httpHeaders)
      .filter(([k, v]) => k && v && k.toLowerCase() !== 'host')
      .map(([k, v]) => `${k}: ${v}`)
      .join('\r\n');
    if (headerLines) {
      args.push('-headers', `${headerLines}\r\n`);
    }
  }

  if (seekSeconds > 0 && !isLive) {
    args.push('-ss', seekSeconds.toFixed(2));
  }

  args.push('-i', streamInfo.streamUrl, '-vn', '-sn', '-dn');

  const filterGraph = buildFilterChain({ quality, filterId, speed, pitch, bassGain, volume });
  if (filterGraph) {
    args.push('-af', filterGraph);
  }

  const targetKbps = Math.max(64, Math.min(256, Math.round((Number(channelBitrate) || 96000) / 1000)));
  args.push(
    '-ar', '48000',
    '-ac', '2',
    '-c:a', 'libopus',
    '-b:a', `${targetKbps}k`,
    '-vbr', 'on',
    '-compression_level', process.env.RENDER === 'true' ? '3' : '5',
    '-frame_duration', '20',
    '-application', 'audio',
    '-f', 'ogg',
    'pipe:1'
  );

  const ff = spawn(ffmpegPath, args, {
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  });

  let stderrBuf = '';
  ff.stderr.on('data', (chunk) => {
    const text = chunk.toString();
    if (stderrBuf.length < 1024) {
      stderrBuf += text;
    }
    if (text.trim()) {
      console.warn('[FFmpeg]', text.trim());
    }
  });

  const resource = createAudioResource(ff.stdout, {
    inputType: StreamType.OggOpus,
  });

  const cleanup = () => {
    try {
      if (!ff.killed) {
        ff.kill('SIGKILL');
      }
    } catch {
      // Ignore already exited
    }
    try {
      ff.stdout.destroy();
    } catch {
      // Ignore
    }
  };

  ff.stdout.on('close', cleanup);

  return {
    resource,
    process: ff,
    cleanup,
    getStderr: () => stderrBuf.trim(),
  };
}

module.exports = {
  buildFilterChain,
  createFfmpegAudioResource,
};
