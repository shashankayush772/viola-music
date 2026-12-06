const COLORS = {
  PRIMARY: 0x5865f2,
  ACCENT: 0x38bdf8,
  SUCCESS: 0x22c55e,
  WARNING: 0xf59e0b,
  ERROR: 0xef4444,
  DARK: 0x111827,
};

const AUDIO_QUALITIES = {
  lossless: {
    id: 'lossless',
    label: 'Lossless / Pure',
    description: 'Bit-transparent pure audio pipeline with zero EQ coloration',
    filter: null,
    lavalink: null,
    badge: 'LOSSLESS',
  },
  hifi: {
    id: 'hifi',
    label: 'Hi-Fi Crystal',
    description: 'Studio Harman mastering clarity & tight punchy sub-bass',
    filter: null,
    lavalink: null,
    badge: 'HI-FI',
  },
  balanced: {
    id: 'balanced',
    label: 'Balanced',
    description: 'Clean neutral studio output',
    filter: null,
    lavalink: null,
    badge: 'CRISP',
  },
};

/**
 * Studio audio filter presets (mapped cleanly to Lavalink v4 DSP filters, <=25 options for Discord UI).
 */
const FILTERS = {
  off: {
    id: 'off',
    name: 'Off (Pure)',
    emoji: '⚪',
    description: '100% pure untouched source audio — zero EQ or DSP',
    lavalink: {},
  },
  hifi: {
    id: 'hifi',
    name: 'Hi-Fi Crystal',
    emoji: '💎',
    description: 'Flagship Harman studio curve — deep punch, zero mud & airy vocals',
    lavalink: {
      equalizer: [
        { band: 0, gain: 0.14 },
        { band: 1, gain: 0.22 },
        { band: 2, gain: 0.25 },
        { band: 3, gain: 0.12 },
        { band: 4, gain: -0.08 },
        { band: 5, gain: -0.14 },
        { band: 6, gain: -0.07 },
        { band: 7, gain: 0.0 },
        { band: 8, gain: 0.03 },
        { band: 9, gain: 0.10 },
        { band: 10, gain: 0.18 },
        { band: 11, gain: 0.24 },
        { band: 12, gain: 0.28 },
        { band: 13, gain: 0.34 },
        { band: 14, gain: 0.26 },
      ],
    },
  },
  spatial: {
    id: 'spatial',
    name: 'Spatial 3D',
    emoji: '🌌',
    description: 'Wide concert-hall stereo depth with crisp studio sparkle',
    lavalink: {
      channelMix: {
        leftToLeft: 0.85,
        leftToRight: 0.15,
        rightToLeft: 0.15,
        rightToRight: 0.85,
      },
      rotation: { rotationHz: 0.08 },
      equalizer: [
        { band: 1, gain: 0.18 },
        { band: 2, gain: 0.20 },
        { band: 5, gain: -0.10 },
        { band: 11, gain: 0.18 },
        { band: 13, gain: 0.26 },
        { band: 14, gain: 0.22 },
      ],
    },
  },
  bassboost: {
    id: 'bassboost',
    name: 'Bass Boost',
    emoji: '🔊',
    description: 'Warm, punchy low-end boost without vocal mud',
    lavalink: {
      equalizer: [
        { band: 0, gain: 0.26 },
        { band: 1, gain: 0.30 },
        { band: 2, gain: 0.22 },
        { band: 3, gain: 0.10 },
        { band: 5, gain: -0.08 },
      ],
    },
  },
  superbass: {
    id: 'superbass',
    name: 'Super Bass',
    emoji: '💥',
    description: 'Heavy club sub-bass slam with clear vocals',
    lavalink: {
      equalizer: [
        { band: 0, gain: 0.52 },
        { band: 1, gain: 0.48 },
        { band: 2, gain: 0.32 },
        { band: 3, gain: 0.14 },
        { band: 5, gain: -0.10 },
        { band: 12, gain: 0.12 },
      ],
    },
  },
  sub808: {
    id: 'sub808',
    name: '808 Trap Sub',
    emoji: '💣',
    description: 'Deep 808 rumble tuned for hip-hop, rap & phonk',
    lavalink: {
      equalizer: [
        { band: 0, gain: 0.38 },
        { band: 1, gain: 0.46 },
        { band: 2, gain: 0.30 },
        { band: 4, gain: -0.08 },
        { band: 5, gain: -0.12 },
        { band: 11, gain: 0.14 },
        { band: 13, gain: 0.18 },
      ],
    },
  },
  vocals: {
    id: 'vocals',
    name: 'Studio Vocals',
    emoji: '🎙️',
    description: 'Front-stage vocal clarity and intimate lyric focus',
    lavalink: {
      equalizer: [
        { band: 0, gain: -0.12 },
        { band: 1, gain: -0.08 },
        { band: 4, gain: -0.06 },
        { band: 9, gain: 0.18 },
        { band: 10, gain: 0.28 },
        { band: 11, gain: 0.26 },
        { band: 12, gain: 0.18 },
      ],
    },
  },
  '8d': {
    id: '8d',
    name: '8D Audio',
    emoji: '🎧',
    description: '360° spatial panning rotating around your head',
    lavalink: {
      rotation: { rotationHz: 0.16 },
    },
  },
  nightcore: {
    id: 'nightcore',
    name: 'Nightcore',
    emoji: '⚡',
    description: 'Faster tempo and higher energetic pitch (1.25x)',
    lavalink: {
      timescale: { speed: 1.25, pitch: 1.25, rate: 1.0 },
    },
  },
  speedup: {
    id: 'speedup',
    name: 'Sped Up',
    emoji: '🚀',
    description: 'Crisp trending Reels / TikTok sped-up vibe (1.18x)',
    lavalink: {
      timescale: { speed: 1.18, pitch: 1.12, rate: 1.0 },
    },
  },
  slowedreverb: {
    id: 'slowedreverb',
    name: 'Slowed + Reverb',
    emoji: '🌙',
    description: 'Aesthetic slowed tempo with warm atmospheric smoothness',
    lavalink: {
      timescale: { speed: 0.85, pitch: 0.88, rate: 1.0 },
      lowPass: { smoothing: 4.0 },
    },
  },
  daycore: {
    id: 'daycore',
    name: 'Daycore',
    emoji: '🧊',
    description: 'Deep pitched-down moody atmosphere (0.88x)',
    lavalink: {
      timescale: { speed: 0.88, pitch: 0.80, rate: 1.0 },
      equalizer: [
        { band: 1, gain: 0.16 },
        { band: 2, gain: 0.14 },
        { band: 5, gain: -0.08 },
      ],
    },
  },
  vaporwave: {
    id: 'vaporwave',
    name: 'Vaporwave',
    emoji: '🌴',
    description: 'Chill retro slowed-down pitch aesthetic (0.82x)',
    lavalink: {
      timescale: { speed: 0.82, pitch: 0.82, rate: 1.0 },
      lowPass: { smoothing: 3.0 },
    },
  },
  lofi: {
    id: 'lofi',
    name: 'Soft / Lofi',
    emoji: '☕',
    description: 'Warm vinyl low-pass filter for late-night chill',
    lavalink: {
      lowPass: { smoothing: 12.0 },
      equalizer: [
        { band: 0, gain: 0.15 },
        { band: 1, gain: 0.12 },
        { band: 5, gain: -0.08 },
      ],
    },
  },
  club: {
    id: 'club',
    name: 'Party / Club',
    emoji: '🪩',
    description: 'V-shaped dancefloor EQ with deep lows and crisp highs',
    lavalink: {
      equalizer: [
        { band: 0, gain: 0.28 },
        { band: 1, gain: 0.26 },
        { band: 2, gain: 0.18 },
        { band: 5, gain: -0.12 },
        { band: 6, gain: -0.10 },
        { band: 12, gain: 0.24 },
        { band: 13, gain: 0.28 },
      ],
    },
  },
  phonk: {
    id: 'phonk',
    name: 'Phonk / Drift',
    emoji: '🏎️',
    description: 'Aggressive cowbell highs and tight mid-bass punch',
    lavalink: {
      equalizer: [
        { band: 1, gain: 0.32 },
        { band: 2, gain: 0.30 },
        { band: 5, gain: -0.12 },
        { band: 10, gain: 0.16 },
        { band: 11, gain: 0.24 },
        { band: 12, gain: 0.26 },
      ],
    },
  },
  acoustic: {
    id: 'acoustic',
    name: 'Acoustic Live',
    emoji: '🎻',
    description: 'Warm natural body and shimmering acoustic strings',
    lavalink: {
      equalizer: [
        { band: 2, gain: 0.10 },
        { band: 6, gain: 0.08 },
        { band: 9, gain: 0.14 },
        { band: 11, gain: 0.18 },
        { band: 13, gain: 0.20 },
      ],
    },
  },
  treble: {
    id: 'treble',
    name: 'Treble Boost',
    emoji: '✨',
    description: 'Crisp high-frequency sparkle and bright presence',
    lavalink: {
      equalizer: [
        { band: 10, gain: 0.20 },
        { band: 11, gain: 0.25 },
        { band: 12, gain: 0.30 },
        { band: 13, gain: 0.34 },
        { band: 14, gain: 0.26 },
      ],
    },
  },
  karaoke: {
    id: 'karaoke',
    name: 'Karaoke',
    emoji: '🎤',
    description: 'Attenuates center vocals for sing-along sessions',
    lavalink: {
      karaoke: { level: 1.0, monoLevel: 1.0, filterBand: 220.0, filterWidth: 100.0 },
    },
  },
  tremolo: {
    id: 'tremolo',
    name: 'Tremolo',
    emoji: '🌊',
    description: 'Smooth rhythmic volume wave modulation',
    lavalink: {
      tremolo: { frequency: 5.0, depth: 0.6 },
    },
  },
  vibrato: {
    id: 'vibrato',
    name: 'Vibrato',
    emoji: '〰️',
    description: 'Wavy pitch modulation effect',
    lavalink: {
      vibrato: { frequency: 6.5, depth: 0.5 },
    },
  },
  radio: {
    id: 'radio',
    name: 'Retro FM',
    emoji: '📻',
    description: 'Classic narrow-band vintage radio warmth',
    lavalink: {
      lowPass: { smoothing: 8.0 },
      equalizer: [
        { band: 0, gain: -0.25 },
        { band: 1, gain: -0.25 },
        { band: 2, gain: -0.20 },
        { band: 7, gain: 0.18 },
        { band: 8, gain: 0.22 },
        { band: 9, gain: 0.16 },
        { band: 13, gain: -0.20 },
      ],
    },
  },
};

module.exports = {
  COLORS,
  AUDIO_QUALITIES,
  FILTERS,
};
