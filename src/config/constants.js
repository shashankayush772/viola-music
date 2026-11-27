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
    description: 'Bit-transparent 48kHz stereo pipeline with zero coloration',
    filter: null,
    badge: 'LOSSLESS',
  },
  hifi: {
    id: 'hifi',
    label: 'Hi-Fi Crystal',
    description: 'Clean studio mastering clarity, tight sub-bass & peak protection',
    filter: 'equalizer=f=60:t=q:w=1.2:g=2,equalizer=f=12000:t=q:w=1.0:g=2.5,alimiter=limit=0.95',
    badge: 'HI-FI',
  },
  balanced: {
    id: 'balanced',
    label: 'Balanced',
    description: 'Low-CPU clean 48kHz stereo output with peak limiter',
    filter: 'alimiter=limit=0.96',
    badge: 'CRISP',
  },
};

/**
 * Studio FFmpeg filter presets.
 * Every filter keeps 48kHz stereo output and applies a limiter where gain increases.
 */
const FILTERS = {
  off: {
    id: 'off',
    name: 'Off (Pure)',
    emoji: '⚪',
    description: 'No extra effect — pure source audio',
    ffmpeg: null,
  },
  hifi: {
    id: 'hifi',
    name: 'Hi-Fi Crystal',
    emoji: '💎',
    description: 'Studio clarity boost + tight sub-bass + anti-clipping',
    ffmpeg: 'equalizer=f=55:t=q:w=1.1:g=2.5,equalizer=f=3200:t=q:w=1.2:g=1.5,equalizer=f=11000:t=q:w=0.9:g=3,alimiter=limit=0.95',
  },
  bassboost: {
    id: 'bassboost',
    name: 'Bass Boost',
    emoji: '🔊',
    description: 'Warm, punchy low-end boost without vocal distortion',
    ffmpeg: 'bass=g=8:f=95:w=0.6,alimiter=limit=0.94',
  },
  superbass: {
    id: 'superbass',
    name: 'Super Bass',
    emoji: '💥',
    description: 'Heavy club sub-bass boost with true-peak limiter',
    ffmpeg: 'bass=g=14:f=80:w=0.5,equalizer=f=120:t=q:w=1.0:g=3,alimiter=limit=0.92',
  },
  '8d': {
    id: '8d',
    name: '8D Audio',
    emoji: '🎧',
    description: '360° spatial panning rotating around your head',
    ffmpeg: 'apulsator=hz=0.125,alimiter=limit=0.95',
  },
  nightcore: {
    id: 'nightcore',
    name: 'Nightcore',
    emoji: '⚡',
    description: 'Faster tempo and higher energetic pitch (1.25x)',
    ffmpeg: 'asetrate=48000*1.25,aresample=48000,alimiter=limit=0.95',
  },
  slowedreverb: {
    id: 'slowedreverb',
    name: 'Slowed + Reverb',
    emoji: '🌙',
    description: 'Aesthetic slowed tempo with dreamy atmospheric reverb',
    ffmpeg: 'asetrate=48000*0.85,aresample=48000,aecho=0.8:0.88:55:0.35,alimiter=limit=0.95',
  },
  vaporwave: {
    id: 'vaporwave',
    name: 'Vaporwave',
    emoji: '🌴',
    description: 'Chill slowed-down pitch aesthetic (0.80x)',
    ffmpeg: 'asetrate=48000*0.80,aresample=48000,lowpass=f=12000,alimiter=limit=0.95',
  },
  karaoke: {
    id: 'karaoke',
    name: 'Karaoke',
    emoji: '🎤',
    description: 'Attenuates center vocals for sing-along sessions',
    ffmpeg: 'stereotools=mlev=0.03,alimiter=limit=0.95',
  },
  treble: {
    id: 'treble',
    name: 'Treble Boost',
    emoji: '✨',
    description: 'Crisp high-frequency sparkle and vocal presence',
    ffmpeg: 'treble=g=6:f=6000,alimiter=limit=0.95',
  },
  tremolo: {
    id: 'tremolo',
    name: 'Tremolo',
    emoji: '🌊',
    description: 'Smooth rhythmic volume wave modulation',
    ffmpeg: 'tremolo=f=5:d=0.6,alimiter=limit=0.95',
  },
  vibrato: {
    id: 'vibrato',
    name: 'Vibrato',
    emoji: '〰️',
    description: 'Wavy pitch modulation effect',
    ffmpeg: 'vibrato=f=6.5:d=0.5,alimiter=limit=0.95',
  },
  lofi: {
    id: 'lofi',
    name: 'Soft / Lofi',
    emoji: '☕',
    description: 'Warm vinyl low-pass filter for late-night chill',
    ffmpeg: 'lowpass=f=4500,bass=g=3:f=100:w=0.6,alimiter=limit=0.95',
  },
  club: {
    id: 'club',
    name: 'Party / Club',
    emoji: '🪩',
    description: 'V-shaped dancefloor EQ with deep lows and crisp highs',
    ffmpeg: 'equalizer=f=65:t=q:w=1.0:g=6,equalizer=f=1000:t=q:w=1.0:g=-2,equalizer=f=9000:t=q:w=1.0:g=5,alimiter=limit=0.94',
  },
};

/**
 * Curated 100% free 24/7 radio streams (zero ads, zero API keys).
 */
const RADIO_STATIONS = [
  {
    id: 'lofi',
    name: 'SomaFM Groove Salad (Ambient / Chill)',
    artist: 'SomaFM Radio',
    url: 'https://ice1.somafm.com/groovesalad-256-mp3',
    thumbnail: 'https://somafm.com/img3/groovesalad-400.jpg',
    genre: 'Chill / Downtempo',
  },
  {
    id: 'synthwave',
    name: 'Nightride FM (Synthwave / Retrowave)',
    artist: 'Nightride FM',
    url: 'https://stream.nightride.fm/nightride.m4a',
    thumbnail: 'https://nightride.fm/assets/images/logo.png',
    genre: 'Synthwave',
  },
  {
    id: 'jazz',
    name: 'SomaFM Sonic Universe (Nu-Jazz)',
    artist: 'SomaFM Radio',
    url: 'https://ice1.somafm.com/sonicuniverse-256-mp3',
    thumbnail: 'https://somafm.com/img3/sonicuniverse-400.jpg',
    genre: 'Jazz / Fusion',
  },
  {
    id: 'indie',
    name: 'SomaFM Indie Pop Rocks!',
    artist: 'SomaFM Radio',
    url: 'https://ice1.somafm.com/indiepop-128-mp3',
    thumbnail: 'https://somafm.com/img3/indiepop-400.jpg',
    genre: 'Indie Pop',
  },
  {
    id: 'space',
    name: 'SomaFM Space Station (Deep Ambient)',
    artist: 'SomaFM Radio',
    url: 'https://ice1.somafm.com/spacestation-128-mp3',
    thumbnail: 'https://somafm.com/img3/spacestation-400.jpg',
    genre: 'Ambient / Focus',
  },
  {
    id: 'lofi_chill',
    name: 'Reykjavik Chill (Deep Electronic)',
    artist: 'SomaFM Beat Blender',
    url: 'https://ice1.somafm.com/beatblender-128-mp3',
    thumbnail: 'https://somafm.com/img3/beatblender-400.jpg',
    genre: 'Lo-Fi / Beats',
  },
];

module.exports = {
  COLORS,
  AUDIO_QUALITIES,
  FILTERS,
  RADIO_STATIONS,
};
