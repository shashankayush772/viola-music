# 🎶 Viola Music Bot

A fast, lightweight, **100% free** Discord music bot inspired by **Amla**, **Atom Music**, and **Rythm** — with crystal-clear 48kHz audio, 14 real-time FFmpeg studio filters, interactive Now Playing PNG cards & buttons, live synced lyrics, and automatic Voice Channel status updates.

## ✨ Highlights
- **Zero Paid Services:** Uses free YouTube/YT Music (`yt-dlp` + `youtubei.js`), free Spotify link/playlist resolution (`spotify-url-info`), SoundCloud, direct FLAC/WAV/MP3 URLs & attachments, curated 24/7 Radio, and free **LRCLIB** synced lyrics.
- **High-Quality / Lossless Audio Pipeline:** 48kHz stereo FFmpeg processing, `alimiter` anti-clipping protection, dynamic VC max-bitrate Opus sync (up to 384kbps on boosted servers), and selectable mastering modes (`Lossless / Pure`, `Hi-Fi Crystal`, `Balanced`).
- **14 Real-Time Studio Filters:** `Hi-Fi Crystal`, `Bass Boost`, `Super Bass`, `8D Audio`, `Nightcore`, `Slowed + Reverb`, `Vaporwave`, `Karaoke`, `Treble Boost`, `Tremolo`, `Vibrato`, `Soft / Lofi`, `Party / Club`, plus custom `/speed`, `/pitch`, and `/bassboost` — all applied at the exact current playback timestamp without restarting the song!
- **Amla-Style Visual Card & Interactive Controls:** Generated dark-glass Now Playing PNG card with transport buttons, volume, loop, shuffle, queue, lyrics, autoplay, VC status toggle, and an instant Filter dropdown (with zero bloated per-user memory caches).
- **Live Synced Lyrics:** Highlights the active vocal line in real time (`LRCLIB` + `Lyrics.ovh` fallback).
- **Voice Channel Status System:** Automatically updates your VC status (`🎵 Heroine — Artist`, `⏸️ Paused: ...`, and clears on stop).
- **24/7 Mode & Persistence:** Built-in Node 24 SQLite (`node:sqlite`) remembers 24/7 channels and server settings across restarts.

---

## 🚀 Setup on Windows

### 1. Discord Developer Portal Requirements
1. Open [Discord Developer Portal](https://discord.com/developers/applications) → select your bot → **Bot** tab:
   - **Regenerate/Reset your Bot Token** if it was ever shared, and put the new token in `.env`.
   - Enable **Message Content Intent** (required for `!` prefix commands).
2. Under **OAuth2 → URL Generator**, select `bot` and `applications.commands`, and grant permissions:
   - `Send Messages`, `Embed Links`, `Attach Files`, `Connect`, `Speak`, `Use Voice Activity`, `Set Voice Channel Status`.

### 2. Install & Run
`yt-dlp` is already installed via Python `pip`. Now install Node packages and start the bot:

```powershell
cd "c:\Users\shash\Downloads\Ayush-1\Viola Music"
npm install
npm start
```

---

## 🎛️ Main Commands (`/` Slash or `!` Prefix)
| Command | Alias | Description |
|---|---|---|
| `/play <query/url/file>` | `!p` | Play song, playlist, Spotify/YT/SoundCloud link, or FLAC/MP3 file |
| `/insert <query>` | `!ins` | Insert track next in queue (#1) |
| `/playtop <query>` | `!pt` | Play immediately at top of queue |
| `/search <query>` | `!find` | Pick from top 5 search results |
| `/radio` | `!rad` | Stream curated 24/7 ad-free radio stations |
| `/filter <preset>` | `!f` | Apply 14 studio FFmpeg filters in real time |
| `/bassboost <dB>` | `!bb` | Custom bass gain (`-15` to `+20`) |
| `/speed` / `/pitch` | — | Custom tempo & vocal pitch (`0.5` to `2.0`) |
| `/quality` | — | Switch between `Lossless / Pure`, `Hi-Fi Crystal`, `Balanced` |
| `/lyrics [query]` | `!ly` | Live synced & full paginated lyrics |
| `/vcstatus toggle\|format` | — | Configure automatic Voice Channel status updates |
| `/247` | — | Stay in voice channel 24/7 across restarts |
| `/autoplay` | `!ap` | Auto-play related songs when queue empties |
| `/sleep <minutes>` | — | Auto-stop timer |
| `/settings` / `/stats` / `/help` | `!cfg` / `!h` | Server settings, resource usage & command guide |

---

## ☁️ Deploying to Render.com (Free Web Service + Live Dashboard)
- `.gitignore` and `.dockerignore` already exclude `.env`, `node_modules/`, and `data/` so your **token is never pushed to GitHub**.
- **Steps to host on Render:**
  1. Push this project to a GitHub repository.
  2. In your [Render Dashboard](https://dashboard.render.com), click **New + → Blueprint** (or **New + → Web Service**) and select your GitHub repo.
  3. Render automatically picks up [render.yaml](file:///c:/Users/shash/Downloads/Ayush-1/Viola%20Music/render.yaml) and [Dockerfile](file:///c:/Users/shash/Downloads/Ayush-1/Viola%20Music/Dockerfile) (which bundles **Node 24**, **`ffmpeg`**, **`yt-dlp`**, and fonts for Canvas Now Playing cards).
  4. Add your `DISCORD_TOKEN` in Render's **Environment** variables (reset your token in Discord Developer Portal if it was ever shared).
  5. Once deployed, Render checks `/health` on `$PORT`, and opening your Render URL (`https://<your-service>.onrender.com`) shows the live **Viola Music Web Dashboard** (`/` and `/api/status`).
  6. *(Free Tier Tip)* Render Free Web Services sleep after 15 minutes without HTTP traffic — point a free uptime monitor (such as UptimeRobot or Cron-Job.org) to `https://<your-service>.onrender.com/health` every 5–10 minutes to help keep it awake.
