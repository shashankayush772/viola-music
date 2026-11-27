const http = require('node:http');
const { FILTERS } = require('../config/constants');
const { formatDuration } = require('../audio/Resolver');

function buildStatusPayload(client, players) {
  const ready = client.isReady();
  const totalServers = ready ? client.guilds.cache.size : 0;
  const totalMembers = ready
    ? client.guilds.cache.reduce((sum, g) => sum + (g.memberCount || 0), 0)
    : 0;

  const activePlayers = [];
  for (const [guildId, player] of players.entries()) {
    if (!player.current && player.queue.length === 0) continue;
    const guild = client.guilds.cache.get(guildId);
    activePlayers.push({
      guildName: guild?.name || guildId,
      title: player.current?.title || 'Idle',
      artist: player.current?.artist || '',
      thumbnail: player.current?.thumbnail || null,
      duration: player.current?.isLive ? 'LIVE' : formatDuration(player.current?.durationSec || 0),
      elapsed: player.current?.isLive ? 'LIVE' : formatDuration(player.getElapsedMs() / 1000),
      paused: player.paused,
      filter: FILTERS[player.filterId]?.name || 'Off',
      volume: player.volume,
      queueLength: player.queue.length,
      loop: player.loop,
      autoplay: player.autoplay,
    });
  }

  return {
    ok: true,
    ready,
    botName: ready ? client.user.username : 'Viola Music',
    botTag: ready ? client.user.tag : 'Starting...',
    avatarUrl: ready ? client.user.displayAvatarURL({ size: 256 }) : null,
    owner: 'Ayushh <3',
    supportUrl: 'https://discord.gg/UvQWCYrcAF',
    pingMs: ready ? Math.round(client.ws.ping) : 0,
    servers: totalServers,
    members: totalMembers,
    activePlayerCount: activePlayers.length,
    activePlayers,
    uptimeSec: Math.floor(process.uptime()),
    memoryMb: Number((process.memoryUsage().rss / 1024 / 1024).toFixed(1)),
  };
}

const DASHBOARD_HTML = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>Viola Music — Live Dashboard</title>
  <style>
    :root {
      --bg: #070d1f;
      --card: rgba(15, 23, 42, 0.78);
      --border: rgba(148, 163, 184, 0.18);
      --accent: #38bdf8;
      --indigo: #818cf8;
      --green: #22c55e;
      --text: #f8fafc;
      --muted: #94a3b8;
    }
    * { box-sizing: border-box; margin: 0; padding: 0; }
    body {
      font-family: "Segoe UI", system-ui, -apple-system, sans-serif;
      background: radial-gradient(circle at 15% 15%, #172554 0%, var(--bg) 55%);
      color: var(--text);
      min-height: 100vh;
      padding: 28px 18px 48px;
    }
    .container { max-width: 980px; margin: 0 auto; }
    .hero {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      justify-content: space-between;
      gap: 18px;
      background: var(--card);
      border: 1px solid var(--border);
      border-radius: 20px;
      padding: 22px 26px;
      backdrop-filter: blur(14px);
    }
    .brand { display: flex; align-items: center; gap: 16px; }
    .avatar {
      width: 68px; height: 68px; border-radius: 16px;
      background: linear-gradient(135deg, #2563eb, #4f46e5);
      object-fit: cover; border: 2px solid rgba(56,189,248,0.45);
    }
    h1 { font-size: 1.55rem; font-weight: 700; letter-spacing: -0.02em; }
    .sub { color: var(--muted); font-size: 0.92rem; margin-top: 4px; }
    .badges { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; }
    .pill {
      display: inline-flex; align-items: center; gap: 7px;
      padding: 7px 13px; border-radius: 999px; font-size: 0.85rem; font-weight: 600;
      background: rgba(255,255,255,0.06); border: 1px solid var(--border);
    }
    .dot { width: 9px; height: 9px; border-radius: 50%; background: var(--green); }
    .btn {
      text-decoration: none; color: #082f49; background: var(--accent);
      padding: 9px 16px; border-radius: 10px; font-weight: 700; font-size: 0.9rem;
    }
    .grid {
      display: grid; grid-template-columns: repeat(auto-fit, minmax(170px, 1fr));
      gap: 14px; margin-top: 18px;
    }
    .stat {
      background: var(--card); border: 1px solid var(--border);
      border-radius: 16px; padding: 16px 18px;
    }
    .stat-label { color: var(--muted); font-size: 0.8rem; text-transform: uppercase; letter-spacing: 0.06em; }
    .stat-val { font-size: 1.5rem; font-weight: 700; margin-top: 6px; color: #e2e8f0; }
    .section-title { margin: 26px 0 12px; font-size: 1.1rem; font-weight: 700; color: #e2e8f0; }
    .players { display: grid; gap: 12px; }
    .player-card {
      display: flex; align-items: center; gap: 16px;
      background: var(--card); border: 1px solid var(--border);
      border-radius: 16px; padding: 16px;
    }
    .cover { width: 64px; height: 64px; border-radius: 12px; object-fit: cover; background: #1e293b; flex-shrink: 0; }
    .meta { flex: 1; min-width: 0; }
    .title { font-weight: 700; font-size: 1.05rem; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    .artist { color: var(--muted); font-size: 0.9rem; margin-top: 3px; }
    .tags { display: flex; flex-wrap: wrap; gap: 7px; margin-top: 8px; }
    .tag {
      font-size: 0.78rem; padding: 3px 9px; border-radius: 7px;
      background: rgba(56,189,248,0.12); color: #bae6fd; border: 1px solid rgba(56,189,248,0.25);
    }
    .empty {
      background: var(--card); border: 1px dashed var(--border);
      border-radius: 16px; padding: 24px; text-align: center; color: var(--muted);
    }
    footer { margin-top: 28px; text-align: center; color: var(--muted); font-size: 0.85rem; }
  </style>
</head>
<body>
  <div class="container">
    <div class="hero">
      <div class="brand">
        <img id="avatar" class="avatar" alt="Viola Music" src="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 64 64'%3E%3Crect width='64' height='64' fill='%231e3a8a'/%3E%3Ctext x='50%25' y='55%25' dominant-baseline='middle' text-anchor='middle' fill='white' font-size='30'%3E%E2%99%AA%3C/text%3E%3C/svg%3E" />
        <div>
          <h1 id="botTag">Viola Music</h1>
          <div class="sub">48kHz Hi-Fi Audio • Studio FFmpeg Filters • Live Lyrics • VC Status</div>
        </div>
      </div>
      <div class="badges">
        <span class="pill"><span class="dot" id="statusDot"></span><span id="statusText">Online</span></span>
        <a class="btn" href="https://discord.gg/UvQWCYrcAF" target="_blank" rel="noopener">Support Server</a>
      </div>
    </div>

    <div class="grid">
      <div class="stat"><div class="stat-label">Servers</div><div class="stat-val" id="servers">-</div></div>
      <div class="stat"><div class="stat-label">Members</div><div class="stat-val" id="members">-</div></div>
      <div class="stat"><div class="stat-label">Gateway Ping</div><div class="stat-val" id="ping">-</div></div>
      <div class="stat"><div class="stat-label">Memory</div><div class="stat-val" id="memory">-</div></div>
      <div class="stat"><div class="stat-label">Uptime</div><div class="stat-val" id="uptime">-</div></div>
    </div>

    <div class="section-title">Active Voice Players (<span id="playerCount">0</span>)</div>
    <div class="players" id="players">
      <div class="empty">No active playback right now. Use <code>/play</code> in Discord!</div>
    </div>

    <footer>Developed by Ayushh &lt;3 • 100% Free Stack • Auto-refreshes every 5s</footer>
  </div>

  <script>
    function fmtUptime(s) {
      const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), sec = s % 60;
      return h > 0 ? h + 'h ' + m + 'm' : m + 'm ' + sec + 's';
    }
    function esc(v) {
      return String(v || '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
    }
    async function refresh() {
      try {
        const res = await fetch('/api/status');
        const d = await res.json();
        document.getElementById('botTag').textContent = d.botTag || 'Viola Music';
        if (d.avatarUrl) document.getElementById('avatar').src = d.avatarUrl;
        document.getElementById('statusText').textContent = d.ready ? 'Online' : 'Connecting...';
        document.getElementById('statusDot').style.background = d.ready ? '#22c55e' : '#f59e0b';
        document.getElementById('servers').textContent = d.servers.toLocaleString();
        document.getElementById('members').textContent = d.members.toLocaleString();
        document.getElementById('ping').textContent = d.pingMs + ' ms';
        document.getElementById('memory').textContent = d.memoryMb + ' MB';
        document.getElementById('uptime').textContent = fmtUptime(d.uptimeSec);
        document.getElementById('playerCount').textContent = d.activePlayerCount;

        const container = document.getElementById('players');
        if (!d.activePlayers.length) {
          container.innerHTML = '<div class="empty">No active playback right now. Use <code>/play</code> in Discord!</div>';
        } else {
          container.innerHTML = d.activePlayers.map(p =>
            '<div class="player-card">' +
              (p.thumbnail ? '<img class="cover" src="' + esc(p.thumbnail) + '" alt="Cover"/>' : '<div class="cover"></div>') +
              '<div class="meta">' +
                '<div class="title">' + esc(p.title) + '</div>' +
                '<div class="artist">' + esc(p.artist) + ' • ' + esc(p.guildName) + '</div>' +
                '<div class="tags">' +
                  '<span class="tag">' + (p.paused ? '⏸ Paused' : '▶ Playing') + ' (' + esc(p.elapsed) + ' / ' + esc(p.duration) + ')</span>' +
                  '<span class="tag">🎛️ ' + esc(p.filter) + '</span>' +
                  '<span class="tag">🔊 ' + p.volume + '%</span>' +
                  '<span class="tag">📋 Queue: ' + p.queueLength + '</span>' +
                '</div>' +
              '</div>' +
            '</div>'
          ).join('');
        }
      } catch {}
    }
    refresh();
    setInterval(refresh, 5000);
  </script>
</body>
</html>`;

function startWebServer(client, players) {
  const port = Number(process.env.PORT) || 3000;
  const host = '0.0.0.0';

  const server = http.createServer((req, res) => {
    const urlPath = (req.url || '/').split('?')[0];

    if (urlPath === '/health' || urlPath === '/healthz') {
      const payload = buildStatusPayload(client, players);
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(
        JSON.stringify({
          ok: true,
          ready: payload.ready,
          uptimeSec: payload.uptimeSec,
          servers: payload.servers,
          activePlayers: payload.activePlayerCount,
          memoryMb: payload.memoryMb,
        })
      );
      return;
    }

    if (urlPath === '/api/status') {
      const payload = buildStatusPayload(client, players);
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify(payload));
      return;
    }

    if (urlPath === '/') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(DASHBOARD_HTML);
      return;
    }

    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Not Found');
  });

  server.listen(port, host, () => {
    console.log(`🌐 Dashboard & Render health server listening on http://${host}:${port}`);
  });

  return server;
}

module.exports = {
  startWebServer,
  buildStatusPayload,
};
