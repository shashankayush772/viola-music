const { lavalinkManager } = require('./LavalinkManager');

const HTTP_URL_RE = /^https?:\/\//i;
const SPOTIFY_URL_RE = /^https?:\/\/(open\.)?spotify\.com\/(intl-[a-z-]+\/)?(track|album|playlist|artist)\/([a-zA-Z0-9]+)/i;

let spotifyHelper = null;

function getSpotifyHelper() {
  if (!spotifyHelper) {
    const factory = require('spotify-url-info');
    spotifyHelper = factory(fetch);
  }
  return spotifyHelper;
}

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

function createTrackObject(partial, requester = null) {
  return {
    id: partial.id || partial.url || `${Date.now()}-${Math.random()}`,
    title: partial.title || 'Unknown Track',
    artist: partial.artist || 'Unknown Artist',
    durationSec: Number(partial.durationSec) || 0,
    url: partial.url || null,
    encoded: partial.encoded || null,
    isLive: Boolean(partial.isLive),
    lazyQuery: partial.lazyQuery || null,
    thumbnail: partial.thumbnail || null,
    source: partial.source || 'Hi-Fi',
    qualityLabel: partial.qualityLabel || 'Lavalink Hi-Fi',
    requestedBy: requester || null,
  };
}

function fromLavalinkTrack(llTrack, requester = null, sourceOverride = null) {
  const info = llTrack.info || {};
  const sourceName = info.sourceName ? info.sourceName[0].toUpperCase() + info.sourceName.slice(1) : 'Audio';
  const thumb =
    info.artworkUrl ||
    (info.sourceName === 'youtube' && info.identifier
      ? `https://i.ytimg.com/vi/${info.identifier}/hqdefault.jpg`
      : null);

  return createTrackObject(
    {
      id: info.identifier || info.uri || llTrack.encoded?.slice(0, 16),
      title: info.title || 'Unknown Track',
      artist: info.author || 'Unknown Artist',
      durationSec: info.isStream ? 0 : Math.round((info.length || 0) / 1000),
      url: info.uri || null,
      encoded: llTrack.encoded,
      isLive: Boolean(info.isStream),
      thumbnail: thumb,
      source: sourceOverride || sourceName,
      qualityLabel: `${sourceOverride || sourceName} Hi-Fi`,
    },
    requester
  );
}

/**
 * Search tracks via Lavalink v4 across YouTube Music, YouTube, JioSaavn, and SoundCloud.
 */
async function searchTracks(query, limit = 5, requester = null, preferredNode = null) {
  const prefixes = ['ytmsearch:', 'ytsearch:', 'scsearch:', 'jssearch:'];
  for (const prefix of prefixes) {
    try {
      const { result } = await lavalinkManager.loadTracks(`${prefix}${query}`, preferredNode);
      if (result.loadType === 'search' && Array.isArray(result.data) && result.data.length > 0) {
        return result.data.slice(0, limit).map((t) => fromLavalinkTrack(t, requester));
      }
      if (result.loadType === 'track' && result.data) {
        return [fromLavalinkTrack(result.data, requester)];
      }
    } catch {
      // Try next search prefix
    }
  }
  return [];
}

/**
 * Resolve any user query or URL (YouTube, Spotify, SoundCloud, JioSaavn, Apple Music, direct audio URLs).
 */
async function resolveInput(input, requester = null, _attachment = null, preferredNode = null) {
  const query = String(input || '').trim();
  if (!query) return { type: 'empty', tracks: [] };

  // Direct URL: let Lavalink resolve it natively first (handles YT, Spotify, SC, Apple Music, FLAC/MP3 URLs)
  if (HTTP_URL_RE.test(query)) {
    try {
      const { result } = await lavalinkManager.loadTracks(query, preferredNode);
      if (result.loadType === 'track' && result.data) {
        return { type: 'track', tracks: [fromLavalinkTrack(result.data, requester)] };
      }
      if (result.loadType === 'playlist' && result.data?.tracks?.length) {
        return {
          type: 'playlist',
          playlistTitle: result.data.info?.name || 'Playlist',
          tracks: result.data.tracks.slice(0, 100).map((t) => fromLavalinkTrack(t, requester)),
        };
      }
      if (result.loadType === 'search' && result.data?.length) {
        return { type: 'track', tracks: [fromLavalinkTrack(result.data[0], requester)] };
      }
    } catch (err) {
      if (!SPOTIFY_URL_RE.test(query)) {
        throw err;
      }
    }

    // Fallback for Spotify URLs if active Lavalink node lacks LavaSrc Spotify plugin
    if (SPOTIFY_URL_RE.test(query)) {
      const sp = getSpotifyHelper();
      const info = await sp.getData(query);
      if (info.type === 'track') {
        const artists = (info.artists || []).map((a) => a.name).join(', ') || 'Spotify Artist';
        const matches = await searchTracks(`${info.name} ${artists}`, 1, requester, preferredNode);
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
          return createTrackObject(
            {
              id: t.uri || t.id || `${t.name}-${artists}`,
              title: t.name,
              artist: artists,
              durationSec: t.duration ? Math.round(t.duration / 1000) : 0,
              url: t.external_urls?.spotify || query,
              lazyQuery: `${t.name} ${artists}`,
              thumbnail: t.coverArt?.sources?.[0]?.url || info.coverArt?.sources?.[0]?.url || null,
              source: 'Spotify → Hi-Fi',
              qualityLabel: 'Lavalink Hi-Fi',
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

    return { type: 'empty', tracks: [] };
  }

  // Plain text search
  const tracks = await searchTracks(query, 1, requester, preferredNode);
  return { type: 'track', tracks };
}

/**
 * Ensure a track has a playable Lavalink encoded payload (resolves lazy or fallback tracks).
 */
async function resolveEncodedTrack(track, preferredNode = null, forceFallback = false) {
  if (track.encoded && !forceFallback) {
    return track.encoded;
  }

  const q = cleanSearchQuery(track.lazyQuery || track.title, track.artist);
  const prefixes = forceFallback
    ? ['scsearch:', 'jssearch:', 'ytsearch:']
    : ['ytmsearch:', 'ytsearch:', 'scsearch:', 'jssearch:'];

  for (const prefix of prefixes) {
    try {
      const { result } = await lavalinkManager.loadTracks(`${prefix}${q}`, preferredNode);
      const first =
        result.loadType === 'search'
          ? result.data?.[0]
          : result.loadType === 'track'
            ? result.data
            : null;
      if (first?.encoded) {
        track.encoded = first.encoded;
        if (!track.durationSec && first.info?.length) {
          track.durationSec = Math.round(first.info.length / 1000);
        }
        if (!track.thumbnail && first.info?.artworkUrl) {
          track.thumbnail = first.info.artworkUrl;
        }
        if (forceFallback && first.info?.sourceName) {
          track.source = first.info.sourceName[0].toUpperCase() + first.info.sourceName.slice(1);
        }
        track.lazyQuery = null;
        return first.encoded;
      }
    } catch {
      // Try next prefix
    }
  }

  throw new Error(`Could not resolve playable stream for "${track.title}"`);
}

function normalizeTitle(title = '') {
  return cleanSearchQuery(title, '').toLowerCase();
}

async function getAutoplayTrack(
  lastTrack,
  excludeIds = new Set(),
  preferredNode = null,
  excludeTitles = new Set()
) {
  if (!lastTrack) return null;

  const isFresh = (t) => {
    if (!t || !t.id || excludeIds.has(t.id)) return false;
    const norm = normalizeTitle(t.title);
    if (norm && excludeTitles.has(norm)) return false;
    return true;
  };

  // 1. Try YouTube's native Autoplay Mix (RD<videoId>) when lastTrack is a YouTube video
  if (lastTrack.id && /^[a-zA-Z0-9_-]{11}$/.test(lastTrack.id)) {
    try {
      const mixUrl = `https://www.youtube.com/watch?v=${lastTrack.id}&list=RD${lastTrack.id}`;
      const { result } = await lavalinkManager.loadTracks(mixUrl, preferredNode);
      if (result.loadType === 'playlist' && Array.isArray(result.data?.tracks)) {
        const freshList = result.data.tracks
          .map((t) => fromLavalinkTrack(t, null, 'Autoplay'))
          .filter(isFresh);
        if (freshList.length > 0) {
          const pick = freshList[Math.floor(Math.random() * Math.min(5, freshList.length))];
          return pick;
        }
      }
    } catch {
      // Fallback to search-based autoplay
    }
  }

  // 2. Fallback: search artist/title mix across Lavalink sources
  const queries = [];
  const cleanArtist = String(lastTrack.artist || '')
    .replace(/\s*-\s*Topic$/i, '')
    .replace(/VEVO$/i, '')
    .trim();
  const cleanTitle = cleanSearchQuery(lastTrack.title, '');

  if (cleanArtist && !/^unknown artist$/i.test(cleanArtist)) {
    queries.push(`${cleanArtist} hit songs`);
  }
  if (cleanTitle) {
    queries.push(`${cleanTitle} ${cleanArtist}`.trim());
  }

  for (const q of queries) {
    const candidates = await searchTracks(q, 8, null, preferredNode);
    const freshList = candidates.filter(isFresh);
    if (freshList.length > 0) {
      const pick = freshList[Math.floor(Math.random() * Math.min(4, freshList.length))];
      pick.source = 'Autoplay';
      return pick;
    }
  }

  return null;
}

module.exports = {
  formatDuration,
  parseTimeToSeconds,
  cleanSearchQuery,
  normalizeTitle,
  searchTracks,
  resolveInput,
  resolveEncodedTrack,
  getAutoplayTrack,
  createTrackObject,
};
