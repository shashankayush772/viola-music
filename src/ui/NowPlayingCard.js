const { createCanvas, loadImage } = require('@napi-rs/canvas');
const { AUDIO_QUALITIES, FILTERS } = require('../config/constants');
const { formatDuration } = require('../audio/Resolver');

function drawRoundedRect(ctx, x, y, w, h, r) {
  const radius = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.arcTo(x + w, y, x + w, y + h, radius);
  ctx.arcTo(x + w, y + h, x, y + h, radius);
  ctx.arcTo(x, y + h, x, y, radius);
  ctx.arcTo(x, y, x + w, y, radius);
  ctx.closePath();
}

function fitText(ctx, text, maxWidth) {
  const str = String(text || '');
  if (ctx.measureText(str).width <= maxWidth) return str;
  let trimmed = str;
  while (trimmed.length > 1 && ctx.measureText(`${trimmed}...`).width > maxWidth) {
    trimmed = trimmed.slice(0, -1);
  }
  return `${trimmed}...`;
}

function drawPill(ctx, x, y, text, { bg = 'rgba(255,255,255,0.10)', fg = '#E2E8F0', dotColor = null, border = null } = {}) {
  ctx.save();
  ctx.font = '600 15px "Segoe UI", "Noto Sans", sans-serif';
  const textWidth = ctx.measureText(text).width;
  const dotSpace = dotColor ? 16 : 0;
  const padX = 14;
  const h = 30;
  const w = textWidth + padX * 2 + dotSpace;

  drawRoundedRect(ctx, x, y, w, h, 8);
  ctx.fillStyle = bg;
  ctx.fill();
  if (border) {
    ctx.strokeStyle = border;
    ctx.lineWidth = 1;
    ctx.stroke();
  }

  let textX = x + padX;
  if (dotColor) {
    ctx.beginPath();
    ctx.arc(x + padX + 4, y + h / 2, 4.5, 0, Math.PI * 2);
    ctx.fillStyle = dotColor;
    ctx.fill();
    textX += dotSpace;
  }

  ctx.fillStyle = fg;
  ctx.textBaseline = 'middle';
  ctx.fillText(text, textX, y + h / 2 + 0.5);
  ctx.restore();
  return w;
}

async function fetchCoverImage(url) {
  if (!url) return null;
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(4000) });
    if (!res.ok) return null;
    const arrBuf = await res.arrayBuffer();
    return await loadImage(Buffer.from(arrBuf));
  } catch {
    return null;
  }
}

/**
 * Render an Amla-style dark-glass Now Playing PNG card without caching large buffers in memory.
 */
async function renderNowPlayingCard(player) {
  const width = 880;
  const height = 240;
  const canvas = createCanvas(width, height);
  const ctx = canvas.getContext('2d');

  const track = player.current;
  const cover = await fetchCoverImage(track.thumbnail);

  // Outer card clip
  drawRoundedRect(ctx, 0, 0, width, height, 22);
  ctx.clip();

  // Base dark navy background
  const baseGrad = ctx.createLinearGradient(0, 0, width, height);
  baseGrad.addColorStop(0, '#0b132b');
  baseGrad.addColorStop(0.55, '#111c3a');
  baseGrad.addColorStop(1, '#091024');
  ctx.fillStyle = baseGrad;
  ctx.fillRect(0, 0, width, height);

  // Fast dark-glass backdrop over cover art (avoids slow CPU Gaussian blur on low-CPU hosts)
  if (cover) {
    ctx.save();
    ctx.globalAlpha = 0.16;
    ctx.drawImage(cover, 0, -40, width, width);
    ctx.restore();

    const overlay = ctx.createLinearGradient(0, 0, width, 0);
    overlay.addColorStop(0, 'rgba(10, 18, 38, 0.78)');
    overlay.addColorStop(1, 'rgba(9, 16, 36, 0.92)');
    ctx.fillStyle = overlay;
    ctx.fillRect(0, 0, width, height);
  }

  // Subtle card border
  drawRoundedRect(ctx, 1, 1, width - 2, height - 2, 21);
  ctx.strokeStyle = 'rgba(148, 163, 184, 0.22)';
  ctx.lineWidth = 2;
  ctx.stroke();

  // Album artwork box
  const artX = 28;
  const artY = 28;
  const artSize = 184;

  ctx.save();
  drawRoundedRect(ctx, artX, artY, artSize, artSize, 18);
  ctx.clip();
  if (cover) {
    // Center crop cover image
    const scale = Math.max(artSize / cover.width, artSize / cover.height);
    const dw = cover.width * scale;
    const dh = cover.height * scale;
    ctx.drawImage(cover, artX + (artSize - dw) / 2, artY + (artSize - dh) / 2, dw, dh);
  } else {
    const artFallback = ctx.createLinearGradient(artX, artY, artX + artSize, artY + artSize);
    artFallback.addColorStop(0, '#1e3a8a');
    artFallback.addColorStop(1, '#312e81');
    ctx.fillStyle = artFallback;
    ctx.fillRect(artX, artY, artSize, artSize);

    ctx.fillStyle = '#E0F2FE';
    ctx.font = '700 64px "Segoe UI", sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('♪', artX + artSize / 2, artY + artSize / 2);
  }
  ctx.restore();

  drawRoundedRect(ctx, artX, artY, artSize, artSize, 18);
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.16)';
  ctx.lineWidth = 1.5;
  ctx.stroke();

  // Top-right badges (VIOLA + Quality + Active Filter)
  const qualityBadge = (AUDIO_QUALITIES[player.quality] || AUDIO_QUALITIES.hifi).badge;
  let rightX = width - 26;

  ctx.save();
  ctx.font = '700 13px "Segoe UI", sans-serif';
  const brandLabel = `VIOLA • ${qualityBadge}`;
  const brandW = ctx.measureText(brandLabel).width + 26;
  rightX -= brandW;
  drawPill(ctx, rightX, 24, brandLabel, {
    bg: 'rgba(56, 189, 248, 0.16)',
    fg: '#7DD3FC',
    border: 'rgba(56, 189, 248, 0.35)',
  });

  if (player.filterId && player.filterId !== 'off') {
    const f = FILTERS[player.filterId];
    const filterText = `FX: ${f?.name || player.filterId}`;
    const fw = ctx.measureText(filterText).width + 32;
    rightX -= fw + 8;
    drawPill(ctx, rightX, 24, filterText, {
      bg: 'rgba(168, 85, 247, 0.22)',
      fg: '#E9D5FF',
      border: 'rgba(192, 132, 252, 0.40)',
    });
  }
  ctx.restore();

  // Text column
  const textX = artX + artSize + 26;
  const maxTextW = width - textX - 28;

  // Song Title
  ctx.fillStyle = '#FFFFFF';
  ctx.font = '700 32px "Segoe UI", "Noto Sans", sans-serif';
  ctx.textBaseline = 'top';
  ctx.fillText(fitText(ctx, track.title, maxTextW - 140), textX, 46);

  // Artist(s)
  ctx.fillStyle = '#CBD5E1';
  ctx.font = '500 20px "Segoe UI", "Noto Sans", sans-serif';
  ctx.fillText(fitText(ctx, track.artist || 'Unknown Artist', maxTextW), textX, 92);

  // Progress Bar
  const barY = 140;
  const barW = maxTextW;
  const barH = 7;
  const elapsedSec = player.getElapsedMs() / 1000;
  const ratio = track.isLive || !track.durationSec
    ? 1
    : Math.max(0, Math.min(1, elapsedSec / track.durationSec));

  drawRoundedRect(ctx, textX, barY, barW, barH, 4);
  ctx.fillStyle = 'rgba(255, 255, 255, 0.15)';
  ctx.fill();

  if (ratio > 0) {
    drawRoundedRect(ctx, textX, barY, Math.max(8, barW * ratio), barH, 4);
    const barGrad = ctx.createLinearGradient(textX, barY, textX + barW, barY);
    barGrad.addColorStop(0, '#38BDF8');
    barGrad.addColorStop(1, '#818CF8');
    ctx.fillStyle = barGrad;
    ctx.fill();
  }

  // Status Pills Row
  const pillY = 172;
  let pillX = textX;

  const statusText = player.paused ? 'Paused' : track.isLive ? 'Live' : 'Playing';
  const statusDot = player.paused ? '#F59E0B' : '#22C55E';
  pillX += drawPill(ctx, pillX, pillY, statusText, { dotColor: statusDot }) + 10;

  const timeLabel = track.isLive
    ? 'LIVE'
    : `${formatDuration(elapsedSec, { allowZero: true })} / ${formatDuration(track.durationSec)}`;
  pillX += drawPill(ctx, pillX, pillY, timeLabel) + 10;

  const reqName = track.requestedBy?.username || (track.source === 'Autoplay' ? 'Autoplay' : 'Viola');
  const reqText = `Requested by ${reqName}`;
  if (pillX + 190 < width - 20) {
    pillX += drawPill(ctx, pillX, pillY, fitText(ctx, reqText, width - pillX - 95)) + 10;
  }

  if (pillX + 75 < width - 20) {
    drawPill(ctx, pillX, pillY, `Vol ${player.volume}%`);
  }

  return canvas.toBuffer('image/png');
}

module.exports = {
  renderNowPlayingCard,
};
