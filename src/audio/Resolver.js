const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { Innertube } = require('youtubei.js');

const execFileAsync = promisify(execFile);

const DIRECT_AUDIO_EXT_RE = /\.(flac|wav|alac|aiff|ogg|opus|m4a|mp3|aac|webm)(\?.*)?$/i;
const SPOTIFY_URL_RE = /^https?:\/\/(open\.)?spotify\.com\/(intl-[a-z-]+\/)?(track|album|playlist|artist)\/([a-zA-Z0-9]+)/i;
const YOUTUBE_URL_RE = /^https?:\/\/(www\.|music\.|m\.)?(youtube\.com|youtu\.be)\//i;
const SOUNDCLOUD_URL_RE = /^https?:\/\/(www\.|m\.|on\.)?soundcloud\.com\//i;
const HTTP_URL_RE = /^https?:\/\//i;

let ytClientPromise = null;
let ytDlpRunner = null;
let spotifyHelper = null;

// Small bounded TTL cache so seeking/filter switching doesn't re-extract stream URLs
const streamCache = new Map();
const MAX_STREAM_CACHE = 40;
const STREAM_TTL_MS = 12 * 60 * 1000;

function formatDuration(seconds, { allowZero = false } = {}) {
  if (allowZero && (!seconds || !Number.isFinite(seconds) || seconds <= 0)) return '0:00';
  if (!seconds || !Number.isFinite(seconds) || seconds <= 0) return 'LIVE';
  const total = Math.floor(seconds);
  const hrs = Math.floor(total / 3600);
  const mins = Math.floor((total % 3600) / 60);
  const secs = total % 60;
  if (hrs > 0) {
    return `${hrs}:${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
  }
  return `${mins}:${String(secs).padStart(2, '0')}`;
}

function parseTimeToSeconds(str) {
  if (typeof str === 'number') return str;
  if (!str) return 0;
  const parts = String(str)
    .trim()
    .split(':')
    .map((n) => Number(n));
  if (parts.some((n) => Number.isNaN(n))) return 0;
  if (parts.length === 1) return parts[0];
  if (parts.length === 2) return parts[0] * 60 + parts[1];
  if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
  return 0;
}

async function getInnertube() {
  if (!ytClientPromise) {
    ytClientPromise = Innertube.create({ generate_session_locally: true }).catch((err) => {
      ytClientPromise = null;
      throw err;
    });
  }
  return ytClientPromise;
}

function getSpotifyHelper() {
  if (!spotifyHelper) {
    const factory = require('spotify-url-info');
    spotifyHelper = factory(fetch);
  }
  return spotifyHelper;
}

async function detectYtDlpRunner() {
  if (ytDlpRunner) return ytDlpRunner;
  const candidates = [
    { bin: 'yt-dlp', prefixArgs: [] },
    { bin: 'python', prefixArgs: ['-m', 'yt_dlp'] },
    { bin: 'python3', prefixArgs: ['-m', 'yt_dlp'] },
  ];
  for (const candidate of candidates) {
    try {
      await execFileAsync(candidate.bin, [...candidate.prefixArgs, '--version'], { timeout: 5000 });
      ytDlpRunner = candidate;
      return ytDlpRunner;
    } catch {
      // Try next runner
    }
  }
  throw new Error('yt-dlp is not installed. Run: python -m pip install -U yt-dlp');
}

let cookiesFilePath = null;
function getCookiesPath() {
  if (cookiesFilePath !== null) return cookiesFilePath;
  const raw = process.env.YOUTUBE_COOKIES;
  if (!raw || !raw.trim()) {
    cookiesFilePath = '';
    return '';
  }
  const target = path.join(os.tmpdir(), 'viola-yt-cookies.txt');
  fs.writeFileSync(target, raw, 'utf8');
  cookiesFilePath = target;
  return target;
}

async function runYtDlp(args, timeoutMs = 20000, { useYoutubeClients = true } = {}) {
  const runner = await detectYtDlpRunner();
  const extraArgs = ['--no-warnings'];
  if (useYoutubeClients) {
    extraArgs.push('--js-runtimes', 'node', '--remote-components', 'ejs:github');
    const cookies = getCookiesPath();
    if (cookies) {
      extraArgs.push('--cookies', cookies);
    }
  }
  const { stdout } = await execFileAsync(
    runner.bin,
    [...runner.prefixArgs, ...extraArgs, ...args],
    { timeout: timeoutMs, maxBuffer: 8 * 1024 * 1024 }
  );
  return stdout;
}

function setStreamCache(key, value) {
  if (streamCache.size >= MAX_STREAM_CACHE) {
    const oldestKey = streamCache.keys().next().value;
    streamCache.delete(oldestKey);
  }
  streamCache.set(key, { ...value, expiresAt: Date.now() + STREAM_TTL_MS });
}

function getStreamCache(key) {
  const item = streamCache.get(key);
  if (!item) return null;
  if (Date.now() > item.expiresAt) {
    streamCache.delete(key);
    return null;
  }
  return item;
}

function createTrackObject(partial, requester) {
  return {
    id: partial.id || partial.url || `${Date.now()}-${Math.random()}`,
    title: partial.title || 'Unknown Track',
    artist: partial.artist || 'Unknown Artist',
    durationSec: Number(partial.durationSec) || 0,
    url: partial.url,
    streamUrl: partial.streamUrl || null,
    isLive: Boolean(partial.isLive),
    isDirect: Boolean(partial.isDirect),
    lazyQuery: partial.lazyQuery || null,
    thumbnail: partial.thumbnail || null,
    source: partial.source || 'YouTube',
    qualityLabel: partial.qualityLabel || 'Hi-Res Opus',
    requestedBy: requester || null,
  };
}

/**
 * Search YouTube Music first (cleaner official audio & metadata), falling back to YouTube.
 */
async function searchTracks(query, limit = 5, requester = null) {
  // 1. Try Innertube (fast ~300ms)
  try {
    const yt = await getInnertube();
    const search = await yt.search(query, { type: 'video' });
    const videos = (search.videos || []).filter((v) => v && v.id).slice(0, limit);
    if (videos.length > 0) {
      return videos.map((v) => {
        const dur = v.duration?.seconds || parseTimeToSeconds(v.duration?.text);
        const thumb = v.thumbnails?.[0]?.url || `https://i.ytimg.com/vi/${v.id}/hqdefault.jpg`;
        return createTrackObject(
          {
            id: v.id,
            title: v.title?.text || String(v.title || query),
            artist: v.author?.name || 'YouTube',
            durationSec: dur,
            url: `https://www.youtube.com/watch?v=${v.id}`,
            isLive: Boolean(v.is_live),
            thumbnail: thumb,
            source: 'YouTube',
            qualityLabel: 'Opus 48kHz',
          },
          requester
        );
      });
    }
  } catch {
    // Fallback to yt-dlp search
  }

  // 2. Fallback: yt-dlp flat search
  const raw = await runYtDlp([
    `ytsearch${limit}:${query}`,
    '--flat-playlist',
    '--dump-single-json',
  ]);
  const parsed = JSON.parse(raw);
  const entries = (parsed.entries || []).slice(0, limit);
  return entries.map((entry) =>
    createTrackObject(
      {
        id: entry.id,
        title: entry.title || query,
        artist: entry.uploader || entry.channel || 'YouTube',
        durationSec: entry.duration || 0,
        url: entry.url?.startsWith('http') ? entry.url : `https://www.youtube.com/watch?v=${entry.id}`,
        isLive: Boolean(entry.is_live),
        thumbnail: entry.thumbnail || `https://i.ytimg.com/vi/${entry.id}/hqdefault.jpg`,
        source: 'YouTube',
        qualityLabel: 'Opus 48kHz',
      },
      requester
    )
  );
}

/**
 * Resolve a user query, attachment, Spotify URL, YouTube URL/Playlist, SoundCloud URL, or direct lossless audio URL.
 */
async function resolveInput(input, requester = null, attachment = null) {
  // 1. Direct Discord attachment (.flac, .wav, .mp3, etc.)
  if (attachment && attachment.url) {
    const ext = attachment.name?.split('.').pop()?.toUpperCase() || 'AUDIO';
    const isLossless = ['FLAC', 'WAV', 'ALAC', 'AIFF'].includes(ext);
    return {
      type: 'track',
      tracks: [
        createTrackObject(
          {
            id: attachment.id,
            title: attachment.name.replace(/\.[^/.]+$/, ''),
            artist: requester?.username || 'Uploaded File',
            durationSec: attachment.duration || 0,
            url: attachment.url,
            streamUrl: attachment.url,
            isDirect: true,
            source: isLossless ? 'Lossless File' : 'Direct Audio',
            qualityLabel: isLossless ? `${ext} Lossless` : `${ext} Direct`,
          },
          requester
        ),
      ],
    };
  }

  const query = String(input || '').trim();
  if (!query) return { type: 'empty', tracks: [] };

  // 2. Direct Lossless / Audio URL
  if (HTTP_URL_RE.test(query) && DIRECT_AUDIO_EXT_RE.test(query)) {
    const extMatch = query.match(DIRECT_AUDIO_EXT_RE);
    const ext = (extMatch?.[1] || 'AUDIO').toUpperCase();
    const isLossless = ['FLAC', 'WAV', 'ALAC', 'AIFF'].includes(ext);
    const cleanName = decodeURIComponent(query.split('/').pop().split('?')[0]).replace(/\.[^/.]+$/, '');
    return {
      type: 'track',
      tracks: [
        createTrackObject(
          {
            title: cleanName || 'Direct Audio Stream',
            artist: new URL(query).hostname,
            url: query,
            streamUrl: query,
            isDirect: true,
            source: isLossless ? 'Lossless Stream' : 'Direct Stream',
            qualityLabel: isLossless ? `${ext} Lossless` : `${ext} High-Res`,
          },
          requester
        ),
      ],
    };
  }

  // 3. Spotify Track / Album / Playlist (100% Free, zero API key)
  if (SPOTIFY_URL_RE.test(query)) {
    const sp = getSpotifyHelper();
    const info = await sp.getData(query);
    if (info.type === 'track') {
      const artists = (info.artists || []).map((a) => a.name).join(', ') || 'Spotify Artist';
      const searchStr = `${info.name} ${artists} audio`;
      const matches = await searchTracks(searchStr, 1, requester);
      if (matches[0]) {
        matches[0].title = info.name || matches[0].title;
        matches[0].artist = artists;
        matches[0].thumbnail = info.coverArt?.sources?.[0]?.url || matches[0].thumbnail;
        matches[0].source = 'Spotify → Hi-Fi';
        return { type: 'track', tracks: [matches[0]] };
      }
    }

    const spTracks = await sp.getTracks(query);
    if (Array.isArray(spTracks) && spTracks.length > 0) {
      const tracks = spTracks.slice(0, 100).map((t) => {
        const artists =
          (t.artists || []).map((a) => a.name).join(', ') || t.artist || 'Spotify Artist';
        const thumb = t.coverArt?.sources?.[0]?.url || info.coverArt?.sources?.[0]?.url || null;
        return createTrackObject(
          {
            id: t.uri || t.id || `${t.name}-${artists}`,
            title: t.name,
            artist: artists,
            durationSec: t.duration ? Math.round(t.duration / 1000) : 0,
            url: t.external_urls?.spotify || query,
            lazyQuery: `${t.name} ${artists} official audio`,
            thumbnail: thumb,
            source: 'Spotify → Hi-Fi',
            qualityLabel: 'Opus 48kHz',
          },
          requester
        );
      });
      return {
        type: 'playlist',
        playlistTitle: info.name || 'Spotify Playlist',
        tracks,
      };
    }
  }

  // 4. YouTube URL (single video or playlist) or SoundCloud URL
  if (YOUTUBE_URL_RE.test(query) || SOUNDCLOUD_URL_RE.test(query)) {
    const isPlaylist = query.includes('list=') || (SOUNDCLOUD_URL_RE.test(query) && query.includes('/sets/'));
    if (isPlaylist) {
      const raw = await runYtDlp(
        ['--flat-playlist', '--dump-single-json', '--playlist-end', '100', query],
        30000
      );
      const parsed = JSON.parse(raw);
      const entries = (parsed.entries || []).filter(Boolean);
      const tracks = entries.map((entry) =>
        createTrackObject(
          {
            id: entry.id || entry.url,
            title: entry.title || 'Playlist Track',
            artist: entry.uploader || entry.channel || parsed.uploader || 'Unknown Artist',
            durationSec: entry.duration || 0,
            url: entry.url?.startsWith('http')
              ? entry.url
              : `https://www.youtube.com/watch?v=${entry.id}`,
            thumbnail: entry.thumbnail || (entry.id ? `https://i.ytimg.com/vi/${entry.id}/hqdefault.jpg` : null),
            source: SOUNDCLOUD_URL_RE.test(query) ? 'SoundCloud' : 'YouTube',
            qualityLabel: 'Opus 48kHz',
          },
          requester
        )
      );
      return {
        type: 'playlist',
        playlistTitle: parsed.title || 'Playlist',
        tracks,
      };
    }

    try {
      const raw = await runYtDlp(['--dump-single-json', '--no-playlist', query], 25000);
      const info = JSON.parse(raw);
      const bestAudioFmt = selectBestFormat(info.formats);
      const streamUrl = bestAudioFmt?.url || info.url || null;
      const track = createTrackObject(
        {
          id: info.id,
          title: info.title,
          artist: info.artist || info.uploader || info.channel || 'Unknown Artist',
          durationSec: info.duration || 0,
          url: info.webpage_url || query,
          streamUrl,
          isLive: Boolean(info.is_live),
          thumbnail: info.thumbnail,
          source: SOUNDCLOUD_URL_RE.test(query) ? 'SoundCloud' : 'YouTube',
          qualityLabel: bestAudioFmt?.abr
            ? `${Math.round(bestAudioFmt.abr)}kbps ${bestAudioFmt.acodec?.toUpperCase() || 'AUDIO'}`
            : 'Hi-Res Audio',
        },
        requester
      );
      if (streamUrl && !track.isLive) {
        setStreamCache(track.url, {
          streamUrl,
          httpHeaders: bestAudioFmt?.http_headers || info.http_headers || null,
          qualityLabel: track.qualityLabel,
        });
      }
      return { type: 'track', tracks: [track] };
    } catch (ytUrlErr) {
      // Datacenter fallback: extract metadata via YouTube oEmbed / Innertube so stream fallbacks can play it
      const videoId = extractYouTubeId(query);
      if (!videoId) throw ytUrlErr;
      const meta = await fetchYouTubeMetadataFallback(query, videoId);
      const track = createTrackObject(
        {
          id: videoId,
          title: meta.title,
          artist: meta.artist,
          durationSec: meta.durationSec || 0,
          url: query,
          thumbnail: meta.thumbnail || `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`,
          source: 'YouTube',
          qualityLabel: 'Hi-Res Audio',
        },
        requester
      );
      return { type: 'track', tracks: [track] };
    }
  }

  // 5. Generic HTTP URL (e.g. radio stream)
  if (HTTP_URL_RE.test(query)) {
    return {
      type: 'track',
      tracks: [
        createTrackObject(
          {
            title: 'Live Audio Stream',
            artist: new URL(query).hostname,
            url: query,
            streamUrl: query,
            isDirect: true,
            isLive: true,
            source: 'Radio / URL',
            qualityLabel: 'Direct Stream',
          },
          requester
        ),
      ],
    };
  }

  // 6. Plain text search
  const tracks = await searchTracks(query, 1, requester);
  return { type: 'track', tracks };
}

function selectBestFormat(formats) {
  if (!Array.isArray(formats) || formats.length === 0) return null;
  const audioOnly = formats.filter(
    (f) => f.url && f.vcodec === 'none' && f.acodec && f.acodec !== 'none'
  );
  const pool = audioOnly.length > 0 ? audioOnly : formats.filter((f) => f.url && f.acodec !== 'none');
  if (pool.length === 0) return null;

  pool.sort((a, b) => {
    const aFlac = a.acodec === 'flac' || a.ext === 'flac' ? 1000 : 0;
    const bFlac = b.acodec === 'flac' || b.ext === 'flac' ? 1000 : 0;
    const aOpus = a.acodec?.includes('opus') ? 50 : 0;
    const bOpus = b.acodec?.includes('opus') ? 50 : 0;
    return (bFlac + bOpus + (b.abr || b.tbr || 0)) - (aFlac + aOpus + (a.abr || a.tbr || 0));
  });
  return pool[0];
}

function extractYouTubeId(url) {
  if (!url) return null;
  const m = String(url).match(/(?:v=|youtu\.be\/|shorts\/)([a-zA-Z0-9_-]{11})/);
  return m ? m[1] : null;
}

async function fetchYouTubeMetadataFallback(url, videoId) {
  try {
    const yt = await getInnertube();
    const basic = await yt.getBasicInfo(videoId);
    if (basic?.basic_info?.title) {
      return {
        title: basic.basic_info.title,
        artist: basic.basic_info.author || 'YouTube',
        durationSec: basic.basic_info.duration || 0,
        thumbnail: basic.basic_info.thumbnail?.[0]?.url || null,
      };
    }
  } catch {
    // Fallback to oEmbed
  }
  const res = await fetch(
    `https://www.youtube.com/oembed?url=${encodeURIComponent(url)}&format=json`,
    { signal: AbortSignal.timeout(6000) }
  );
  if (!res.ok) throw new Error('Could not fetch YouTube track metadata');
  const data = await res.json();
  return {
    title: data.title || 'YouTube Track',
    artist: data.author_name || 'YouTube',
    durationSec: 0,
    thumbnail: data.thumbnail_url || null,
  };
}

async function extractViaInnertube(videoId) {
  if (!videoId) return null;
  const yt = await getInnertube();
  for (const client of ['ANDROID', 'IOS', 'TV']) {
    try {
      const info = await yt.getBasicInfo(videoId, { client });
      const fmt = info.chooseFormat?.({ type: 'audio', quality: 'best' });
      const streamUrl = fmt?.url || (fmt?.decipher ? fmt.decipher(yt.session.player) : null);
      if (streamUrl) {
        const kbps = fmt.bitrate ? `${Math.round(fmt.bitrate / 1000)}kbps` : 'Hi-Res';
        return {
          streamUrl,
          httpHeaders: null,
          qualityLabel: `${kbps} AUDIO`,
          durationSec: info.basic_info?.duration || 0,
        };
      }
    } catch {
      // Try next Innertube client
    }
  }
  return null;
}

function cleanSearchQuery(rawTitle = '', rawArtist = '') {
  const cleanTitle = String(rawTitle)
    .replace(/\([^)]*\)/g, ' ')
    .replace(/\[[^\]]*\]/g, ' ')
    .replace(/\|.*$/, ' ')
    .replace(/\b(?:M\/V|MV|Official Music Video|Official Video|Official Audio|Lyric Video|Full Video|Full Song|HD|4K)\b/gi, ' ')
    .replace(/['"`]/g, '')
    .replace(/\s+/g, ' ')
    .trim();

  const cleanArtist = String(rawArtist)
    .replace(/\s*-\s*Topic$/i, '')
    .replace(/VEVO$/i, '')
    .replace(/['"`]/g, '')
    .trim();

  if (cleanArtist && cleanTitle.toLowerCase().includes(cleanArtist.toLowerCase())) {
    return cleanTitle;
  }
  return `${cleanTitle} ${cleanArtist}`.trim();
}

async function searchJioSaavnStream(track) {
  const query = cleanSearchQuery(track.title, track.artist);
  if (!query) return null;

  const endpoints = [
    `https://saavn.sumit.co/api/search/songs?query=${encodeURIComponent(query)}&limit=3`,
    `https://jiosaavn-api-privatecvc2.vercel.app/search/songs?query=${encodeURIComponent(query)}`,
  ];

  for (const endpoint of endpoints) {
    try {
      const res = await fetch(endpoint, { signal: AbortSignal.timeout(6000) });
      if (!res.ok) continue;
      const json = await res.json();
      const results = json?.data?.results || json?.results || [];
      for (const song of results) {
        const downloads = song.downloadUrl || [];
        if (!Array.isArray(downloads) || downloads.length === 0) continue;
        const best = [...downloads].sort((a, b) => {
          const qa = Number.parseInt(a.quality || '0', 10);
          const qb = Number.parseInt(b.quality || '0', 10);
          return qb - qa;
        })[0];
        const url = best?.url || best?.link;
        if (url) {
          return {
            streamUrl: url,
            httpHeaders: null,
            qualityLabel: `${best.quality || '320kbps'} M4A`,
            durationSec: Number(song.duration) || 0,
          };
        }
      }
    } catch {
      // Try next endpoint
    }
  }
  return null;
}

async function searchSoundCloudStream(track) {
  const q = cleanSearchQuery(track.title, track.artist);
  if (!q) return null;

  const listRaw = await runYtDlp(
    ['--flat-playlist', '--dump-single-json', `scsearch6:${q}`],
    12000,
    { useYoutubeClients: false }
  );
  const listParsed = JSON.parse(listRaw);
  const entries = (listParsed.entries || []).filter((e) => e && e.url);
  if (entries.length === 0) return null;

  // Prefer full tracks (>45s) over 30-second Go+ DRM previews
  const sorted = [
    ...entries.filter((e) => (e.duration || 0) >= 45),
    ...entries.filter((e) => (e.duration || 0) < 45 && (e.duration || 0) !== 30),
  ];

  for (const candidate of sorted.slice(0, 3)) {
    try {
      const raw = await runYtDlp(
        ['-f', 'bestaudio/best', '--dump-single-json', '--no-playlist', candidate.url],
        9000,
        { useYoutubeClients: false }
      );
      const entry = JSON.parse(raw);
      const bestFmt = selectBestFormat(entry?.formats) || entry;
      const streamUrl = bestFmt?.url;
      if (streamUrl) {
        return {
          streamUrl,
          httpHeaders: bestFmt?.http_headers || entry?.http_headers || null,
          isHls: Boolean(bestFmt?.protocol?.includes('m3u8')),
          qualityLabel: 'SoundCloud Fallback',
          durationSec: entry?.duration || candidate.duration || 0,
        };
      }
    } catch {
      // Skip DRM or unavailable SoundCloud candidate and try next
    }
  }
  return null;
}

// Circuit breaker when running on a cloud IP blocked by YouTube (avoids 45s+ wait on every /play)
// On Render without YOUTUBE_COOKIES, skip blocked YouTube stream extraction immediately for fast ~3s playback.
let youtubeBlockedUntil =
  process.env.RENDER === 'true' && !process.env.YOUTUBE_COOKIES?.trim()
    ? Number.MAX_SAFE_INTEGER
    : 0;

  function isYouTubeCoolingDown() {
    if (process.env.YOUTUBE_COOKIES?.trim()) return false;
    return Date.now() < youtubeBlockedUntil;
  }

  function markYouTubeBlocked() {
    if (!process.env.YOUTUBE_COOKIES?.trim()) {
      youtubeBlockedUntil = Date.now() + 15 * 60 * 1000;
      console.warn('[Resolver] YouTube blocked/403 on this host — switching to fast cloud fallback for 15m.');
    }
  }

  async function probeStreamUrl(streamUrl, httpHeaders = null) {
    try {
      const headers = { ...(httpHeaders || {}), Range: 'bytes=0-1' };
      const res = await fetch(streamUrl, {
        method: 'GET',
        headers,
        signal: AbortSignal.timeout(4500),
      });
      res.body?.cancel?.().catch(() => { });
      return res.ok || res.status === 206;
    } catch {
      return false;
    }
  }

  /**
   * Resolve playable direct audio stream URL + headers for a track (with short TTL cache + fast cloud fallbacks).
   */
  async function resolvePlayableStream(track, forceRefresh = false) {
    if (track.isDirect && track.streamUrl) {
      return { streamUrl: track.streamUrl, httpHeaders: null, qualityLabel: track.qualityLabel };
    }

    // Resolve lazy Spotify/playlist tracks first
    if (track.lazyQuery && !track.url?.includes('youtube.com/watch')) {
      const matches = await searchTracks(track.lazyQuery, 1, track.requestedBy);
      if (!matches[0]) throw new Error(`Could not find stream for "${track.title}"`);
      track.url = matches[0].url;
      track.id = matches[0].id;
      if (!track.durationSec) track.durationSec = matches[0].durationSec;
      if (!track.thumbnail) track.thumbnail = matches[0].thumbnail;
      track.lazyQuery = null;
    }

    if (!forceRefresh) {
      const cached = getStreamCache(track.url);
      if (cached) return cached;
    }

    let result = null;
    let lastErr = null;
    const isYtUrl = YOUTUBE_URL_RE.test(track.url || '');

    // Tier 1: yt-dlp (skipped immediately if YouTube recently blocked/403'd this cloud IP)
    if (!isYtUrl || !isYouTubeCoolingDown()) {
      try {
        const raw = await runYtDlp(
          ['-f', 'bestaudio[acodec=flac]/bestaudio[acodec=opus]/bestaudio/best', '--dump-single-json', '--no-playlist', track.url],
          12000,
          { useYoutubeClients: isYtUrl }
        );
        const info = JSON.parse(raw);
        const bestFmt = selectBestFormat(info.formats);
        const streamUrl = bestFmt?.url || info.url;
        const headers = bestFmt?.http_headers || info.http_headers || null;
        if (streamUrl) {
          const reachable = !isYtUrl || (await probeStreamUrl(streamUrl, headers));
          if (reachable) {
            const qualityLabel = bestFmt?.abr
              ? `${Math.round(bestFmt.abr)}kbps ${String(bestFmt.acodec || 'AUDIO').toUpperCase()}`
              : track.qualityLabel;
            if (!track.durationSec && info.duration) track.durationSec = info.duration;
            if (!track.thumbnail && info.thumbnail) track.thumbnail = info.thumbnail;
            result = { streamUrl, httpHeaders: headers, qualityLabel };
          } else {
            markYouTubeBlocked();
          }
        }
      } catch (err) {
        lastErr = err;
        if (isYtUrl && /player response|confirm you.?re not a bot|Sign in|403/i.test(err.message)) {
          markYouTubeBlocked();
        }
      }
    }

    // Tier 2: Innertube mobile client (only if YouTube isn't cooled down, and probe before returning)
    if (!result && !track.isLive && isYtUrl && !isYouTubeCoolingDown()) {
      const videoId = extractYouTubeId(track.url) || (track.id?.length === 11 ? track.id : null);
      if (videoId) {
        try {
          const candidate = await extractViaInnertube(videoId);
          if (candidate?.streamUrl && (await probeStreamUrl(candidate.streamUrl, candidate.httpHeaders))) {
            result = candidate;
          } else if (candidate?.streamUrl) {
            markYouTubeBlocked();
          }
        } catch (err) {
          lastErr = err;
        }
      }
    }

    // Tier 3: SoundCloud fast non-DRM stream (reliable on Render datacenter IPs)
    if (!result && !track.isLive) {
      try {
        const sc = await searchSoundCloudStream(track);
        if (sc) {
          result = sc;
          track.source = 'SoundCloud';
        }
      } catch (err) {
        lastErr = err;
      }
    }

    // Tier 4: JioSaavn 320kbps public API fallback
    if (!result && !track.isLive) {
      try {
        const saavn = await searchJioSaavnStream(track);
        if (saavn) {
          result = saavn;
          track.source = 'JioSaavn 320kbps';
        }
      } catch (err) {
        lastErr = err;
      }
    }

    if (!result?.streamUrl) {
      throw new Error(
        `No playable audio stream found for "${track.title}" (${lastErr?.message || 'all sources blocked'})`
      );
    }

    track.qualityLabel = result.qualityLabel || track.qualityLabel;
    if (!track.durationSec && result.durationSec) track.durationSec = result.durationSec;

    if (!track.isLive) {
      setStreamCache(track.url, result);
    }
    return result;
  }

  /**
   * Fetch 1 related track for Autoplay when queue empties.
   */
  async function getAutoplayTrack(lastTrack, excludeIds = new Set()) {
    try {
      if (lastTrack?.id && !lastTrack.isDirect && lastTrack.id.length === 11) {
        const yt = await getInnertube();
        const info = await yt.getInfo(lastTrack.id);
        const related = (info.watch_next_feed || []).filter(
          (item) => item && item.id && !excludeIds.has(item.id)
        );
        if (related.length > 0) {
          const pick = related[Math.floor(Math.random() * Math.min(5, related.length))];
          return createTrackObject(
            {
              id: pick.id,
              title: pick.title?.text || String(pick.title || 'Related Track'),
              artist: pick.author?.name || 'YouTube',
              durationSec: pick.duration?.seconds || parseTimeToSeconds(pick.duration?.text),
              url: `https://www.youtube.com/watch?v=${pick.id}`,
              thumbnail: pick.thumbnails?.[0]?.url || `https://i.ytimg.com/vi/${pick.id}/hqdefault.jpg`,
              source: 'Autoplay',
              qualityLabel: 'Opus 48kHz',
            },
            null
          );
        }
      }
    } catch {
      // Fallback to artist mix search
    }

    if (lastTrack?.artist) {
      const candidates = await searchTracks(`${lastTrack.artist} top songs audio`, 5, null);
      const fresh = candidates.find((c) => !excludeIds.has(c.id));
      if (fresh) {
        fresh.source = 'Autoplay';
        return fresh;
      }
    }
    return null;
  }

  module.exports = {
    formatDuration,
    parseTimeToSeconds,
    detectYtDlpRunner,
    searchTracks,
    resolveInput,
    resolvePlayableStream,
    markYouTubeBlocked,
    getAutoplayTrack,
    createTrackObject,
  };
