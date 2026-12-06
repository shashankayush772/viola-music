const { FILTERS } = require('../config/constants');

/**
 * Build a Lavalink v4 filters object combining studio preset and custom speed/pitch/bass.
 */
function buildLavalinkFilters({
  filterId = 'off',
  speed = 1.0,
  pitch = 1.0,
  bassGain = 0,
} = {}) {
  const filters = {};

  // Apply preset DSP only when not explicitly Off (Pure)
  const preset = FILTERS[filterId];
  if (preset?.lavalink && filterId !== 'off') {
    for (const [k, v] of Object.entries(preset.lavalink)) {
      filters[k] = structuredClone(v);
    }
  }

  // Merge custom bass gain (-15 to +20 dB) cleanly onto any existing preset EQ
  if (bassGain !== 0) {
    const clampedDb = Math.max(-15, Math.min(20, Number(bassGain) || 0));
    const gain = Math.max(-0.25, Math.min(0.65, clampedDb * 0.032));
    const additions = new Map([
      [0, gain],
      [1, gain * 0.8],
      [2, gain * 0.45],
    ]);

    const eqMap = new Map();
    if (Array.isArray(filters.equalizer)) {
      for (const item of filters.equalizer) {
        eqMap.set(item.band, item.gain);
      }
    }
    for (const [band, delta] of additions.entries()) {
      const merged = Math.max(-0.25, Math.min(0.85, (eqMap.get(band) || 0) + delta));
      eqMap.set(band, Number(merged.toFixed(3)));
    }
    filters.equalizer = [...eqMap.entries()]
      .sort((a, b) => a[0] - b[0])
      .map(([band, g]) => ({ band, gain: g }));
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
