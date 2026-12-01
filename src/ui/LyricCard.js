const { createCanvas, loadImage } = require('@napi-rs/canvas');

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

function wrapLines(ctx, text, maxWidth) {
  const words = String(text || '').split(/\s+/);
  const lines = [];
  let current = '';
  for (const word of words) {
    const test = current ? `${current} ${word}` : word;
    if (ctx.measureText(test).width > maxWidth && current) {
      lines.push(current);
      current = word;
    } else {
      current = test;
    }
  }
  if (current) lines.push(current);
  return lines.slice(0, 2);
}

async function fetchCover(url) {
  if (!url) return null;
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(4000) });
    if (!res.ok) return null;
    return await loadImage(Buffer.from(await res.arrayBuffer()));
  } catch {
    return null;
  }
}

/**
 * Render an on-demand Spotify-style Share Lyric Card PNG (zero cached buffers in RAM).
 */
async function renderLyricShareCard({ title, artist, thumbnail, lines = [] }) {
  const width = 840;
  const height = 400;
  const canvas = createCanvas(width, height);
  const ctx = canvas.getContext('2d');

  const cover = await fetchCover(thumbnail);

  drawRoundedRect(ctx, 0, 0, width, height, 26);
  ctx.clip();

  // Rich Gen-Z midnight-indigo gradient
  const grad = ctx.createLinearGradient(0, 0, width, height);
  grad.addColorStop(0, '#0f172a');
  grad.addColorStop(0.5, '#1e1b4b');
  grad.addColorStop(1, '#090d1e');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, width, height);

  if (cover) {
    ctx.save();
    ctx.globalAlpha = 0.14;
    ctx.drawImage(cover, 0, -140, width, width);
    ctx.restore();

    const shade = ctx.createLinearGradient(0, 0, 0, height);
    shade.addColorStop(0, 'rgba(15, 23, 42, 0.72)');
    shade.addColorStop(1, 'rgba(9, 13, 30, 0.90)');
    ctx.fillStyle = shade;
    ctx.fillRect(0, 0, width, height);
  }

  drawRoundedRect(ctx, 1, 1, width - 2, height - 2, 25);
  ctx.strokeStyle = 'rgba(148, 163, 184, 0.24)';
  ctx.lineWidth = 2;
  ctx.stroke();

  // Header: Cover + Song Title + Artist + Pill
  const artSize = 58;
  ctx.save();
  drawRoundedRect(ctx, 36, 30, artSize, artSize, 12);
  ctx.clip();
  if (cover) {
    const scale = Math.max(artSize / cover.width, artSize / cover.height);
    const dw = cover.width * scale;
    const dh = cover.height * scale;
    ctx.drawImage(cover, 36 + (artSize - dw) / 2, 30 + (artSize - dh) / 2, dw, dh);
  } else {
    ctx.fillStyle = '#312e81';
    ctx.fillRect(36, 30, artSize, artSize);
  }
  ctx.restore();

  ctx.fillStyle = '#F8FAFC';
  ctx.font = '700 22px "Segoe UI", "Noto Sans", sans-serif';
  ctx.textBaseline = 'top';
  ctx.fillText(String(title || 'Unknown').slice(0, 42), 110, 34);

  ctx.fillStyle = '#94A3B8';
  ctx.font = '500 16px "Segoe UI", "Noto Sans", sans-serif';
  ctx.fillText(String(artist || 'Unknown Artist').slice(0, 48), 110, 62);

  // Badge top-right
  ctx.font = '700 12px "Segoe UI", sans-serif';
  const badge = 'VIOLA LYRICS';
  const bw = ctx.measureText(badge).width + 24;
  drawRoundedRect(ctx, width - 36 - bw, 38, bw, 28, 999);
  ctx.fillStyle = 'rgba(56, 189, 248, 0.16)';
  ctx.fill();
  ctx.strokeStyle = 'rgba(56, 189, 248, 0.35)';
  ctx.lineWidth = 1;
  ctx.stroke();
  ctx.fillStyle = '#7DD3FC';
  ctx.textBaseline = 'middle';
  ctx.fillText(badge, width - 36 - bw + 12, 52);

  // Lyric lines center stage
  let y = 128;
  const maxTextW = width - 80;
  for (const item of lines.slice(0, 4)) {
    ctx.font = item.active
      ? '800 32px "Segoe UI", "Noto Sans", sans-serif'
      : '600 22px "Segoe UI", "Noto Sans", sans-serif';
    ctx.fillStyle = item.active
      ? '#FFFFFF'
      : item.past
        ? 'rgba(148, 163, 184, 0.45)'
        : 'rgba(226, 232, 240, 0.72)';

    const wrapped = wrapLines(ctx, item.text, maxTextW);
    for (const line of wrapped) {
      if (y > height - 76) break;
      ctx.textBaseline = 'top';
      ctx.fillText(line, 40, y);
      y += item.active ? 42 : 30;
    }
    y += 10;
  }

  // Footer
  ctx.fillStyle = 'rgba(148, 163, 184, 0.65)';
  ctx.font = '600 14px "Segoe UI", sans-serif';
  ctx.textBaseline = 'bottom';
  ctx.fillText('♪ synced live via Viola Music', 40, height - 24);

  return canvas.toBuffer('image/png');
}

module.exports = {
  renderLyricShareCard,
};
