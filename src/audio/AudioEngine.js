const fs = require('node:fs');
const { spawn } = require('node:child_process');
const { createAudioResource, StreamType } = require('@discordjs/voice');
const ffmpegStaticPath = require('ffmpeg-static');
const { AUDIO_QUALITIES, FILTERS } = require('../config/constants');

const ffmpegPath = ffmpegStaticPath && fs.existsSync(ffmpegStaticPath) ? ffmpegStaticPath : 'ffmpeg';

/**
 * Build an FFmpeg audio filter graph combining quality mode, preset filter, custom speed/pitch/bass.
 */
function buildFilterChain({ quality = 'hifi', filterId = 'off', speed = 1.0, pitch = 1.0, bassGain = 0 }) {
  const parts = [];

  // Quality mastering layer (skipped when a heavy custom filter already shapes EQ)
  const qualityCfg = AUDIO_QUALITIES[quality] || AUDIO_QUALITIES.hifi;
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

  // Safety limiter whenever any dynamic boost/effect is active
  if (parts.length > 0 && !parts[parts.length - 1].includes('alimiter')) {
    parts.push('alimiter=limit=0.95');
  }

  return parts.join(',');
}

/**
 * Spawn FFmpeg decoding stream -> 48kHz stereo s16le PCM -> @discordjs/voice AudioResource.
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

  if (!isLive && streamInfo.streamUrl.startsWith('http')) {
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

  const filterGraph = buildFilterChain({ quality, filterId, speed, pitch, bassGain });
  if (filterGraph) {
    args.push('-af', filterGraph);
  }

  // High-precision 48kHz stereo signed 16-bit PCM for Discord Opus encoder
  args.push('-ar', '48000', '-ac', '2', '-f', 's16le', 'pipe:1');

  const ff = spawn(ffmpegPath, args, {
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  });

  let stderrBuf = '';
  ff.stderr.on('data', (chunk) => {
    if (stderrBuf.length < 1024) {
      stderrBuf += chunk.toString();
    }
  });

  const resource = createAudioResource(ff.stdout, {
    inputType: StreamType.Raw,
    inlineVolume: true,
  });

  // Tune Opus encoder to match VC max bitrate (up to 384kbps on boosted servers!)
  try {
    if (resource.encoder) {
      const targetBitrate = Math.max(64000, Math.min(384000, Number(channelBitrate) || 96000));
      resource.encoder.setBitrate?.(targetBitrate);
      resource.encoder.setFEC?.(true);
      resource.encoder.setPLP?.(0);
    }
  } catch {
    // Non-fatal if underlying Opus implementation doesn't expose a setter
  }

  if (resource.volume) {
    resource.volume.setVolume(Math.max(0, Math.min(2.0, volume / 100)));
  }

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
