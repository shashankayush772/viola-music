/**
 * Strip noisy YouTube suffixes like (Official Video), [Lyrics], 4K, ft., etc. for exact lyrics matching.
 */
function cleanQueryTitle(rawTitle = '', rawArtist = '') {
  const title = rawTitle
    .replace(/\((?:official|music|lyric|lyrics|audio|video|hd|4k|8d|slowed|reverb|bass boosted|m\/v|mv)[^)]*\)/gi, '')
    .replace(/\[(?:official|music|lyric|lyrics|audio|video|hd|4k)[^\]]*\]/gi, '')
    .replace(/\b(?:official music video|official video|official audio|lyric video|full video|full song|lyrical|m\/v|mv)\b/gi, '')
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
 * Detect whether text contains Devanagari (Hindi/Marathi/Sanskrit) characters.
 */
function hasDevanagari(text = '') {
  return /[\u0900-\u097F]/.test(text);
}

const DEV_CONSONANTS = {
  क: 'k', ख: 'kh', ग: 'g', घ: 'gh', ङ: 'ng',
  च: 'ch', छ: 'chh', ज: 'j', झ: 'jh', ञ: 'ny',
  ट: 't', ठ: 'th', ड: 'd', ढ: 'dh', ण: 'n',
  त: 't', थ: 'th', द: 'd', ध: 'dh', न: 'n',
  प: 'p', फ: 'ph', ब: 'b', भ: 'bh', म: 'm',
  य: 'y', र: 'r', ल: 'l', व: 'v',
  श: 'sh', ष: 'sh', स: 's', ह: 'h',
  क़: 'q', ख़: 'kh', ग़: 'g', ज़: 'z', ड़: 'd', ढ़: 'dh', फ़: 'f', य़: 'y',
  ळ: 'l',
};

const DEV_VOWELS_INDEP = {
  अ: 'a', आ: 'aa', इ: 'i', ई: 'ee', उ: 'u', ऊ: 'oo', ऋ: 'ri',
  ए: 'e', ऐ: 'ai', ओ: 'o', औ: 'au', अं: 'am', अः: 'ah', ऑ: 'o',
};

const DEV_MATRAS = {
  'ा': 'a', 'ि': 'i', 'ी': 'ee', 'ु': 'u', 'ू': 'oo', 'ृ': 'ri',
  'े': 'e', 'ै': 'ai', 'ो': 'o', 'ौ': 'au', 'ॉ': 'o', 'ॅ': 'e',
};

const DEV_DIGITS = {
  '०': '0', '१': '1', '२': '2', '३': '3', '४': '4',
  '५': '5', '६': '6', '७': '7', '८': '8', '९': '9',
};

/**
 * Lightweight zero-dependency Devanagari-to-Hinglish transliterator.
 */
function romanizeDevanagari(input = '') {
  if (!hasDevanagari(input)) return input;
  const chars = [...input];
  let out = '';

  for (let i = 0; i < chars.length; i++) {
    const ch = chars[i];
    const next = chars[i + 1];

    if (ch === '्' || ch === '़') {
      continue;
    }
    if (ch === 'ं' || ch === 'ँ') {
      out += 'n';
      continue;
    }
    if (ch === 'ः') {
      out += 'h';
      continue;
    }
    if (DEV_DIGITS[ch]) {
      out += DEV_DIGITS[ch];
      continue;
    }
    if (DEV_VOWELS_INDEP[ch]) {
      out += DEV_VOWELS_INDEP[ch];
      continue;
    }
    if (DEV_MATRAS[ch]) {
      out += DEV_MATRAS[ch];
      continue;
    }

    const cons = DEV_CONSONANTS[ch];
    if (cons) {
      // Handle conjuncts like क्ष, त्र, ज्ञ cleanly
      if (ch === 'क' && next === '्' && chars[i + 2] === 'ष') {
        out += 'ksh';
        i += 2;
        if (!DEV_MATRAS[chars[i + 1]] && chars[i + 1] !== '्' && DEV_CONSONANTS[chars[i + 1]]) {
          out += 'a';
        }
        continue;
      }
      if (ch === 'ज' && next === '्' && chars[i + 2] === 'ञ') {
        out += 'gy';
        i += 2;
        if (!DEV_MATRAS[chars[i + 1]] && chars[i + 1] !== '्') out += 'a';
        continue;
      }

      out += cons;
      if (next === '्' || DEV_MATRAS[next] || next === 'ॉ' || next === 'ॅ') {
        continue;
      }
      // Natural schwa deletion at word end
      const isWordEnd = !next || !/[\u0900-\u097F]/.test(next);
      if (!isWordEnd) {
        out += 'a';
      }
      continue;
    }

    out += ch;
  }

  return out.replace(/\s+/g, ' ').trim();
}

/**
 * Parse LRC format `[mm:ss.xx] line` into sorted array `{ timeMs, text, instrumental }`.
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
    const isEmpty = !text || /^[♪♫•.\-_\s]+$/.test(text);
    lines.push({
      timeMs: min * 60 * 1000 + sec * 1000 + ms,
      text: isEmpty ? '• • • instrumental • • •' : text,
      instrumental: isEmpty,
    });
  }

  return lines.sort((a, b) => a.timeMs - b.timeMs);
}

function scoreLrcCandidate(candidate, targetTitle, targetArtist, durationSec) {
  let score = 0;
  if (candidate.syncedLyrics) score += 120;
  else if (candidate.plainLyrics) score += 20;

  // Duration matching is the #1 way to ensure timestamps align with the exact audio version
  if (durationSec > 0 && candidate.duration > 0) {
    const diff = Math.abs(candidate.duration - durationSec);
    if (diff <= 3) score += 100;
    else if (diff <= 8) score += 60;
    else if (diff <= 15) score += 20;
    else if (diff > 25) score -= 50;
  }

  const candTitle = String(candidate.trackName || '').toLowerCase();
  const candArtist = String(candidate.artistName || '').toLowerCase();
  const normTitle = targetTitle.toLowerCase();
  const normArtist = targetArtist.toLowerCase();

  if (normTitle && (candTitle.includes(normTitle) || normTitle.includes(candTitle))) {
    score += 40;
  }
  if (normArtist && (candArtist.includes(normArtist) || normArtist.includes(candArtist))) {
    score += 30;
  }
  if (/\b(remix|lofi|slowed|reverb|live|cover|sped up|nightcore)\b/i.test(candTitle) &&
      !/\b(remix|lofi|slowed|reverb|live|cover|sped up|nightcore)\b/i.test(normTitle)) {
    score -= 40;
  }

  return score;
}

/**
 * Fetch exact-matched free lyrics from LRCLIB (synced + plain) with lyrics.ovh fallback.
 */
async function fetchLyrics(rawTitle, rawArtist = '', durationSec = 0) {
  const { title, artist } = cleanQueryTitle(rawTitle, rawArtist);
  const searchTerms = new Set();

  let parsedArtist = artist;
  let parsedTitle = title;
  if (title.includes(' - ')) {
    const [left, ...rest] = title.split(' - ');
    parsedArtist = left.trim();
    parsedTitle = rest.join(' - ').trim();
    searchTerms.add(`${parsedTitle} ${parsedArtist}`);
    searchTerms.add(`${parsedArtist} ${parsedTitle}`);
  } else if (artist) {
    searchTerms.add(`${title} ${artist}`);
  }
  if (title) searchTerms.add(title);

  // 1. LRCLIB exact match (with duration!)
  if (parsedArtist && parsedTitle) {
    try {
      const params = new URLSearchParams({
        track_name: parsedTitle,
        artist_name: parsedArtist,
      });
      if (durationSec > 0) params.set('duration', String(Math.round(durationSec)));
      const res = await fetch(`https://lrclib.net/api/get?${params.toString()}`, {
        headers: { 'User-Agent': 'ViolaMusicBot/2.0 (https://github.com)' },
        signal: AbortSignal.timeout(7000),
      });
      if (res.ok) {
        const data = await res.json();
        if (data.syncedLyrics || data.plainLyrics) {
          return {
            title: data.trackName || parsedTitle,
            artist: data.artistName || parsedArtist,
            durationSec: data.duration || durationSec,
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

  // 2. LRCLIB search scored by exact duration + title/artist match
  const candidates = [];
  for (const q of searchTerms) {
    if (!q) continue;
    try {
      const res = await fetch(`https://lrclib.net/api/search?q=${encodeURIComponent(q)}`, {
        headers: { 'User-Agent': 'ViolaMusicBot/2.0 (https://github.com)' },
        signal: AbortSignal.timeout(7000),
      });
      if (res.ok) {
        const results = await res.json();
        if (Array.isArray(results) && results.length > 0) {
          candidates.push(...results.filter((r) => r.syncedLyrics || r.plainLyrics));
          // Stop early if we already found an exact synced duration match
          const exactHit = results.find(
            (r) => r.syncedLyrics && (!durationSec || Math.abs((r.duration || 0) - durationSec) <= 5)
          );
          if (exactHit) break;
        }
      }
    } catch {
      // Continue
    }
  }

  if (candidates.length > 0) {
    candidates.sort(
      (a, b) =>
        scoreLrcCandidate(b, parsedTitle, parsedArtist, durationSec) -
        scoreLrcCandidate(a, parsedTitle, parsedArtist, durationSec)
    );
    const best = candidates[0];
    return {
      title: best.trackName || parsedTitle || rawTitle,
      artist: best.artistName || parsedArtist || rawArtist,
      durationSec: best.duration || durationSec,
      synced: parseLrc(best.syncedLyrics),
      plain: best.plainLyrics || '',
      source: 'LRCLIB',
    };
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
            durationSec,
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

function formatSec(sec) {
  const total = Math.max(0, Math.floor(sec || 0));
  const m = Math.floor(total / 60);
  const s = total % 60;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

function buildProgressBar(elapsedMs, durationSec) {
  if (!durationSec || durationSec <= 0) {
    return `\`${formatSec(elapsedMs / 1000)}\` ━━━━━━━━━━ \`LIVE\``;
  }
  const elapsedSec = Math.min(durationSec, Math.max(0, elapsedMs / 1000));
  const totalSlots = 12;
  const pos = Math.min(totalSlots - 1, Math.floor((elapsedSec / durationSec) * totalSlots));
  let bar = '';
  for (let i = 0; i < totalSlots; i++) {
    bar += i === pos ? '●' : '━';
  }
  return `\`${formatSec(elapsedSec)}\` ${bar} \`${formatSec(durationSec)}\``;
}

/**
 * Render an Apple Music / Spotify-inspired live-synced window with large active line & faded past lines.
 */
function getSyncedLyricView(syncedLines, elapsedMs, { romanize = false } = {}) {
  if (!syncedLines || syncedLines.length === 0) {
    return { markdown: '', nextChangeMs: 2500, activeIdx: 0, cardLines: [] };
  }

  // 550ms lookahead compensates for Discord message edit latency so lines land right on beat
  const effectiveMs = elapsedMs + 550;
  let activeIdx = 0;
  for (let i = 0; i < syncedLines.length; i++) {
    if (syncedLines[i].timeMs <= effectiveMs) {
      activeIdx = i;
    } else {
      break;
    }
  }

  const start = Math.max(0, activeIdx - 2);
  const end = Math.min(syncedLines.length, activeIdx + 4);
  const slice = syncedLines.slice(start, end);

  const transform = (line) => {
    if (line.instrumental) return line.text;
    return romanize ? romanizeDevanagari(line.text) : line.text;
  };

  const parts = slice.map((line, offset) => {
    const idx = start + offset;
    const text = transform(line);
    if (idx < activeIdx) {
      return `-# ${text}`;
    }
    if (idx === activeIdx) {
      return line.instrumental ? `\n### *${text}*\n` : `\n# **${text}**\n`;
    }
    return text;
  });

  const nextLine = syncedLines[activeIdx + 1];
  const nextChangeMs = nextLine ? Math.max(800, nextLine.timeMs - effectiveMs) : 3500;

  const cardLines = slice.slice(0, 4).map((line, offset) => ({
    text: transform(line),
    active: start + offset === activeIdx,
    past: start + offset < activeIdx,
  }));

  return {
    markdown: parts.join('\n'),
    nextChangeMs,
    activeIdx,
    cardLines,
  };
}

/**
 * Split plain lyrics into clean Discord pages (~1500 chars each).
 */
function paginatePlainLyrics(plainText, chunkSize = 1500) {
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
  hasDevanagari,
  romanizeDevanagari,
  getSyncedLyricView,
  buildProgressBar,
  paginatePlainLyrics,
  parseLrc,
};
