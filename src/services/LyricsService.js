const { execFile } = require('node:child_process');
const { promisify } = require('node:util');

const execFileAsync = promisify(execFile);

/**
 * Strip noisy YouTube suffixes like (Official Video), [Lyrics], 4K, ft., etc. for better lyrics matches.
 */
function cleanQueryTitle(rawTitle = '', rawArtist = '') {
  const title = rawTitle
    .replace(/\((?:official|music|lyric|lyrics|audio|video|hd|4k|8d|slowed|reverb|bass boosted)[^)]*\)/gi, '')
    .replace(/\[(?:official|music|lyric|lyrics|audio|video|hd|4k)[^\]]*\]/gi, '')
    .replace(/\b(?:official video|official audio|lyric video|full video|full song|lyrical)\b/gi, '')
    .replace(/\|.*$/, '')
    .replace(/\s+/g, ' ')
    .trim();

  const artist = rawArtist
    .replace(/\s*-\s*Topic$/i, '')
    .replace(/VEVO$/i, '')
    .split(/[,&]/)[0]
    .trim();

  return { title, artist };
}

/**
 * Parse LRC format `[mm:ss.xx] line` into sorted array `{ timeMs, text }`.
 */
function parseLrc(lrcText) {
  if (!lrcText) return [];
  const lines = [];
  const regex = /\[(\d{1,2}):(\d{2})(?:\.(\d{1,3}))?\]\s*(.*)/;

  for (const rawLine of lrcText.split(/\r?\n/)) {
    const match = rawLine.match(regex);
    if (!match) continue;
    const min = Number(match[1]);
    const sec = Number(match[2]);
    const msStr = (match[3] || '0').padEnd(3, '0').slice(0, 3);
    const ms = Number(msStr);
    const text = (match[4] || '').trim();
    lines.push({
      timeMs: min * 60 * 1000 + sec * 1000 + ms,
      text: text || '♪',
    });
  }

  return lines.sort((a, b) => a.timeMs - b.timeMs);
}

/**
 * Fetch free lyrics from LRCLIB (synced + plain) with lyrics.ovh fallback.
 */
async function fetchLyrics(rawTitle, rawArtist = '', durationSec = 0) {
  const { title, artist } = cleanQueryTitle(rawTitle, rawArtist);
  const searchTerms = [title];

  // If title has "Artist - Song", split it for much higher match rate
  let parsedArtist = artist;
  let parsedTitle = title;
  if (title.includes(' - ')) {
    const [left, ...rest] = title.split(' - ');
    parsedArtist = left.trim();
    parsedTitle = rest.join(' - ').trim();
    searchTerms.unshift(`${parsedArtist} ${parsedTitle}`);
  } else if (artist) {
    searchTerms.unshift(`${title} ${artist}`);
  }

  // 1. LRCLIB exact match
  if (parsedArtist && parsedTitle) {
    try {
      const params = new URLSearchParams({
        track_name: parsedTitle,
        artist_name: parsedArtist,
      });
      if (durationSec > 0) params.set('duration', String(Math.round(durationSec)));
      const res = await fetch(`https://lrclib.net/api/get?${params.toString()}`, {
        headers: { 'User-Agent': 'ViolaMusicBot/1.0 (https://github.com)' },
        signal: AbortSignal.timeout(7000),
      });
      if (res.ok) {
        const data = await res.json();
        if (data.syncedLyrics || data.plainLyrics) {
          return {
            title: data.trackName || parsedTitle,
            artist: data.artistName || parsedArtist,
            synced: parseLrc(data.syncedLyrics),
            plain: data.plainLyrics || '',
            source: 'LRCLIB',
          };
        }
      }
    } catch {
      // Continue to LRCLIB search
    }
  }

  // 2. LRCLIB search endpoint
  for (const q of searchTerms) {
    if (!q) continue;
    try {
      const res = await fetch(`https://lrclib.net/api/search?q=${encodeURIComponent(q)}`, {
        headers: { 'User-Agent': 'ViolaMusicBot/1.0 (https://github.com)' },
        signal: AbortSignal.timeout(7000),
      });
      if (res.ok) {
        const results = await res.json();
        if (Array.isArray(results) && results.length > 0) {
          const best = results.find((r) => r.syncedLyrics) || results.find((r) => r.plainLyrics);
          if (best) {
            return {
              title: best.trackName || parsedTitle || rawTitle,
              artist: best.artistName || parsedArtist || rawArtist,
              synced: parseLrc(best.syncedLyrics),
              plain: best.plainLyrics || '',
              source: 'LRCLIB',
            };
          }
        }
      }
    } catch {
      // Continue
    }
  }

  // 3. Free fallback: lyrics.ovh
  if (parsedArtist && parsedTitle) {
    try {
      const res = await fetch(
        `https://api.lyrics.ovh/v1/${encodeURIComponent(parsedArtist)}/${encodeURIComponent(parsedTitle)}`,
        { signal: AbortSignal.timeout(6000) }
      );
      if (res.ok) {
        const data = await res.json();
        if (data.lyrics) {
          return {
            title: parsedTitle,
            artist: parsedArtist,
            synced: [],
            plain: data.lyrics.trim(),
            source: 'Lyrics.ovh',
          };
        }
      }
    } catch {
      // Ignore
    }
  }

  return null;
}

/**
 * Render a live-highlighted window around the current playback timestamp.
 */
function formatSyncedWindow(syncedLines, elapsedMs) {
  if (!syncedLines || syncedLines.length === 0) return null;

  let activeIdx = 0;
  for (let i = 0; i < syncedLines.length; i++) {
    if (syncedLines[i].timeMs <= elapsedMs + 400) {
      activeIdx = i;
    } else {
      break;
    }
  }

  const start = Math.max(0, activeIdx - 3);
  const end = Math.min(syncedLines.length, activeIdx + 5);
  const slice = syncedLines.slice(start, end);

  return slice
    .map((line, offset) => {
      const idx = start + offset;
      if (idx === activeIdx) {
        return `**▶ ${line.text}**`;
      }
      return `> ${line.text}`;
    })
    .join('\n');
}

/**
 * Split plain lyrics into clean Discord embed pages (~1800 chars each).
 */
function paginatePlainLyrics(plainText, chunkSize = 1800) {
  if (!plainText) return [];
  const lines = plainText.split(/\r?\n/);
  const pages = [];
  let buffer = '';
  for (const line of lines) {
    if ((buffer + '\n' + line).length > chunkSize && buffer.length > 0) {
      pages.push(buffer.trim());
      buffer = line;
    } else {
      buffer += (buffer ? '\n' : '') + line;
    }
  }
  if (buffer.trim()) pages.push(buffer.trim());
  return pages;
}

module.exports = {
  fetchLyrics,
  formatSyncedWindow,
  paginatePlainLyrics,
  parseLrc,
  execFileAsync,
};
