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
    description: 'Clean studio mastering clarity & tight sub-bass',
    filter: 'equalizer=f=60:t=q:w=1.2:g=2,equalizer=f=12000:t=q:w=1.0:g=2.5,alimiter=limit=0.95',
    lavalink: {
      equalizer: [
        { band: 0, gain: 0.12 },
        { band: 1, gain: 0.08 },
        { band: 12, gain: 0.14 },
        { band: 13, gain: 0.18 },
      ],
    },
    badge: 'HI-FI',
  },
  balanced: {
    id: 'balanced',
    label: 'Balanced',
    description: 'Clean studio output with neutral EQ',
    filter: 'alimiter=limit=0.96',
    lavalink: null,
    badge: 'CRISP',
  },
};

/**
 * Studio audio filter presets (mapped to Lavalink v4 DSP filters).
 */
const FILTERS = {
  off: {
    id: 'off',
    name: 'Off (Pure)',
    emoji: '⚪',
    description: 'No extra effect — pure source audio',
    lavalink: {},
  },
  hifi: {
    id: 'hifi',
    name: 'Hi-Fi Crystal',
    emoji: '💎',
    description: 'Studio clarity boost + tight sub-bass',
    lavalink: {
      equalizer: [
        { band: 0, gain: 0.14 },
        { band: 1, gain: 0.09 },
        { band: 10, gain: 0.10 },
        { band: 12, gain: 0.16 },
        { band: 13, gain: 0.20 },
      ],
    },
  },
  bassboost: {
    id: 'bassboost',
    name: 'Bass Boost',
    emoji: '🔊',
    description: 'Warm, punchy low-end boost without vocal distortion',
    lavalink: {
      equalizer: [
        { band: 0, gain: 0.28 },
        { band: 1, gain: 0.22 },
        { band: 2, gain: 0.14 },
        { band: 3, gain: 0.06 },
      ],
    },
  },
  superbass: {
    id: 'superbass',
    name: 'Super Bass',
    emoji: '💥',
    description: 'Heavy club sub-bass boost',
    lavalink: {
      equalizer: [
        { band: 0, gain: 0.55 },
        { band: 1, gain: 0.45 },
        { band: 2, gain: 0.28 },
        { band: 3, gain: 0.12 },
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
  vaporwave: {
    id: 'vaporwave',
    name: 'Vaporwave',
    emoji: '🌴',
    description: 'Chill slowed-down pitch aesthetic (0.82x)',
    lavalink: {
      timescale: { speed: 0.82, pitch: 0.82, rate: 1.0 },
      lowPass: { smoothing: 3.0 },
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
  treble: {
    id: 'treble',
    name: 'Treble Boost',
    emoji: '✨',
    description: 'Crisp high-frequency sparkle and vocal presence',
    lavalink: {
      equalizer: [
        { band: 10, gain: 0.20 },
        { band: 11, gain: 0.25 },
        { band: 12, gain: 0.30 },
        { band: 13, gain: 0.32 },
        { band: 14, gain: 0.25 },
      ],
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
  lofi: {
    id: 'lofi',
    name: 'Soft / Lofi',
    emoji: '☕',
    description: 'Warm vinyl low-pass filter for late-night chill',
    lavalink: {
      lowPass: { smoothing: 12.0 },
      equalizer: [
        { band: 0, gain: 0.15 },
        { band: 1, gain: 0.10 },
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
        { band: 0, gain: 0.32 },
        { band: 1, gain: 0.22 },
        { band: 6, gain: -0.10 },
        { band: 7, gain: -0.10 },
        { band: 12, gain: 0.24 },
        { band: 13, gain: 0.28 },
      ],
    },
  },
};

module.exports = {
  COLORS,
  AUDIO_QUALITIES,
  FILTERS,
};
