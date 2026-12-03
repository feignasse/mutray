<p align="center">
  <img src="docs/logo.png" width="120" alt="MuTray logo">
</p>

<h1 align="center">MuTray</h1>

<p align="center">
  A small, fast music player for Windows that lives in your system tray (or your taskbar).<br>
  Browse by artist and album, play <b>mp3</b>, <b>m4a</b> and <b>opus</b>, shape the sound, and edit tags and covers without leaving the player.
</p>

<p align="center">
  <img src="docs/library.png" width="19%" alt="Library">
  <img src="docs/player.png" width="19%" alt="Player with the Cover theme">
  <img src="docs/player-vinyl.png" width="19%" alt="Spinning vinyl">
  <img src="docs/sound.png" width="19%" alt="Sound effects">
  <img src="docs/settings.png" width="19%" alt="Settings">
</p>

## Highlights

**Always at hand**
- Lives in the notification area: **left click** plays / pauses, **right click** opens the window (the two buttons can be swapped). The tray icon shows the cover of the current track with a play / pause badge.
- Or run it as a regular window in the **taskbar** instead: switch any time in *Settings*, the music keeps playing.
- The window opens against the screen edge, just above the taskbar, like the Windows flyouts, with a quick slide-and-fade animation.
- Optional **pop-up** (1, 2 or 3 s) with the cover, title and artist each time a track starts while the window is closed or minimized.
- Switch tabs with a **two-finger swipe** on the touchpad or a swipe on a touch screen.

**Library**
- Artists → albums → tracks, built from your tags. Sort albums by name or year, tracks by track number or name.
- Long names scroll instead of overflowing; list scrolling speed is adjustable.
- **Right click** a track or an album to edit its metadata: title, artist, album artist, album, track, disc, year, genre. Editing an album changes every track at once, and you can pick a **cover image** from disk to embed in one track or a whole album. Tags are written into the files (mp3, m4a, opus).

**Player**
- Large cover with a blurred background for the controls; the progress and pause button react to the **beat** of the music.
- Round covers (CD, vinyl) are detected, cropped and **spin** while the music plays.
- Hover **Next** to see which track comes next. **Shuffle never repeats a title** before the whole queue has been played. Repeat all / repeat one.
- Three themes: **Dark**, **Light**, and **Cover**, which takes its colours from the cover of the playing track (black and white included).

**Sound**
- **Tempo** 50 – 150 % without changing the pitch, **pitch** ±3 semitones (phase vocoder).
- **Delay**, **reverb**, a **bass boost** knob and a **stereo spread** knob (0 % = mono, 200 % = extra wide), each with its own on / off switch.
- **10-band equalizer** (31.5 Hz – 16 kHz, ±12 dB in 0.5 dB steps), a gain control, 10 built-in presets and your own saved presets.
- **Gain normalization** (Normal / Strong / Max): tracks are measured in the background and the next ones are prepared while you listen, so playback always starts instantly.

## Get the app (no install needed)

The `.exe` is built by GitHub from this repository:

1. Open the **Actions** tab of the repository and click the latest **Build MuTray** run (green check).
2. At the bottom of the run page, under **Artifacts**, download **MuTray**: it is a zip containing the portable `MuTray.exe`.
3. To start a new build without changing anything: *Actions → Build MuTray → Run workflow*.

`MuTray.exe` is portable (nothing to install). Windows SmartScreen may warn about an unsigned app the first time: *More info → Run anyway*.

On first launch, open **Settings → Music folder → Choose** and pick the folder that contains your music; sub-folders are scanned.

## Build it yourself

Requirements: [Node.js](https://nodejs.org) 20 or newer.

```bash
npm install
npm start        # run from source
npm run dist     # build dist/MuTray.exe
```

## How it works

| File | Role |
|---|---|
| `main.js` | Main process: window, tray icon, library scan and cache, tag writing, track pop-up |
| `index.html` | The whole interface and the audio engine (Web Audio: equalizer, effects, pitch shifter, beat detection, loudness measure) |
| `preload.js` | Safe bridge between the interface and the main process |
| `tags.js` | Reading and writing tags and cover art ([node-taglib-sharp](https://github.com/mono/taglib-sharp)) |
| `popup.js`, `popup.html`, `popup-preload.js` | The "now playing" pop-up |
| `trayicons/`, `logo*.png`, `build/icon.ico` | Icons |
| `.github/workflows/build.yml` | Builds the `.exe` on GitHub |

Built with [Electron](https://www.electronjs.org), [music-metadata](https://github.com/Borewit/music-metadata) and [node-taglib-sharp](https://github.com/mono/taglib-sharp). The library, settings and caches are stored on your computer only; your audio files are modified only when you edit tags or covers.
