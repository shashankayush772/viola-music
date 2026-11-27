const { AUDIO_QUALITIES, FILTERS } = require('../config/constants');

/**
 * Build a Lavalink v4 filters object combining quality mode, studio preset, and custom speed/pitch/bass.
 */
function buildLavalinkFilters({
  quality = 'hifi',
  filterId = 'off',
  speed = 1.0,
  pitch = 1.0,
  bassGain = 0,
} = {}) {
  const filters = {};

  // Quality base EQ when no preset filter is active
  const qualityCfg = AUDIO_QUALITIES[quality] || AUDIO_QUALITIES.hifi;
  if (qualityCfg.lavalink && filterId === 'off' && bassGain === 0) {
    Object.assign(filters, structuredClone(qualityCfg.lavalink));
  }

  // Preset filter
  const preset = FILTERS[filterId];
  if (preset?.lavalink && filterId !== 'off') {
    for (const [k, v] of Object.entries(preset.lavalink)) {
      filters[k] = structuredClone(v);
    }
  }

  // Custom extra bass gain (-15 to +20 dB mapped cleanly to Lavalink band gains -0.25..0.65)
  if (bassGain !== 0) {
    const clampedDb = Math.max(-15, Math.min(20, Number(bassGain) || 0));
    const gain = Math.max(-0.25, Math.min(0.65, clampedDb * 0.032));
    filters.equalizer = [
      { band: 0, gain },
      { band: 1, gain: Number((gain * 0.8).toFixed(3)) },
      { band: 2, gain: Number((gain * 0.45).toFixed(3)) },
    ];
  }

  // Custom speed / pitch stacked cleanly onto any preset timescale
  if (speed !== 1.0 || pitch !== 1.0) {
    const base = filters.timescale || { speed: 1.0, pitch: 1.0, rate: 1.0 };
    const s = Math.max(0.5, Math.min(2.0, Number(speed) || 1.0));
    const p = Math.max(0.5, Math.min(2.0, Number(pitch) || 1.0));
    filters.timescale = {
      speed: Number((base.speed * s).toFixed(3)),
      pitch: Number((base.pitch * p).toFixed(3)),
      rate: base.rate || 1.0,
    };
  }

  return filters;
}

module.exports = {
  buildLavalinkFilters,
};
