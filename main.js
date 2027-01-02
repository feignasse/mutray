const { app, BrowserWindow, Tray, nativeImage, screen, ipcMain, dialog, shell, globalShortcut } = require('electron');
const path = require('path');
const fs = require('fs');
const mm = { parseFile: (...a) => require('music-metadata').parseFile(...a), selectCover: (p) => require('music-metadata').selectCover(p) }; // loaded on first use
const { readTags, applyTags } = require('./tags');
const popup = require('./popup');
const lyrics = require('./lyrics');
require('./artists'); // artist pictures (optional)

// Low-memory settings: no GPU process, small JS heap, no spellcheck
app.disableHardwareAcceleration();
app.commandLine.appendSwitch('in-process-gpu');
app.commandLine.appendSwitch('js-flags', '--max-old-space-size=128 --optimize-for-size');
app.commandLine.appendSwitch('disable-features', 'SpareRendererForSitePerProcess,CalculateNativeWinOcclusion');

const EXT = new Set(['.mp3', '.m4a', '.opus']);
const BASE_W = 294, BASE_H = 457; // size at 100 %: the 360x560 layout scaled by 0.8167 (zoom)
let W = BASE_W, H = BASE_H;        // current size (Settings > Interface size, 50 - 150 %)
const MARGIN = 10; // gap to the screen edge and to the taskbar
let win, tray, quitting = false, busy = false, lastHide = 0;
let anim = null, base = null, shown = false;
let cfg = { swapClicks: false, popupSec: 0, mode: 'tray', pos: null, pin: false }; // sent by the page (Settings); mode: 'tray' | 'taskbar'
const cfgFile = () => path.join(app.getPath('userData'), 'config.json');
function loadCfg() { try { Object.assign(cfg, JSON.parse(fs.readFileSync(cfgFile(), 'utf8'))); } catch {} } // the mode must be known before the window exists
function saveCfg() { try { fs.writeFileSync(cfgFile(), JSON.stringify(cfg)); } catch {} }
const inTaskbar = () => cfg.mode === 'taskbar';
const scale = () => Math.max(50, Math.min(150, +cfg.scale || 100)) / 100;
function sizeFromCfg() { W = Math.round(BASE_W * scale()); H = Math.round(BASE_H * scale()); }
const onTop = () => (inTaskbar() ? !!cfg.pin : true); // the tray pop-up is always on top; a taskbar window only when pinned

if (!app.requestSingleInstanceLock()) app.quit();
else app.on('second-instance', () => showWindow());
app.setAppUserModelId('local.mutray');

const libFile = () => path.join(app.getPath('userData'), 'library.json');
function readLib() { try { return JSON.parse(fs.readFileSync(libFile(), 'utf8')); } catch { return { folder: null, tracks: [] }; } }
function writeLib(lib) { fs.writeFileSync(libFile(), JSON.stringify(lib)); }

async function* walk(dir) {
  let entries;
  try { entries = await fs.promises.readdir(dir, { withFileTypes: true }); } catch { return; }
  for (const e of entries) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) yield* walk(p);
    else if (EXT.has(path.extname(e.name).toLowerCase())) yield p;
  }
}
const rootsOf = (lib) => (Array.isArray(lib.folders) ? lib.folders : lib.folder ? [lib.folder] : []);
// Reads the music folders. Files that have not changed since the last scan are not read again (unless "full").
async function scan(folders, { full = false, quiet = false } = {}) {
  const before = new Map(full ? [] : readLib().tracks.map((t) => [t.file, t])), tracks = [], changed = [], seen = new Set();
  for (const root of folders) {
    for await (const file of walk(root)) {
      if (seen.has(file)) continue; seen.add(file); // one folder may be inside another
      let mtime = 0; try { mtime = Math.round((await fs.promises.stat(file)).mtimeMs); } catch { continue; }
      const old = before.get(file);
      if (old && old.mtime === mtime) { tracks.push(old); continue; }
      let c = {}, dur = 0;
      try {
        const m = await mm.parseFile(file, { skipCovers: true, duration: false }); c = m.common; dur = m.format.duration || 0;
        if (!dur) dur = (await mm.parseFile(file, { skipCovers: true, duration: true })).format.duration || 0;
      } catch {}
      tracks.push({
        file, mtime,
        title: c.title || path.basename(file, path.extname(file)),
        artist: c.albumartist || c.artist || 'Unknown artist',
        album: c.album || 'Unknown album',
        track: (c.track && c.track.no) || 0,
        disc: (c.disk && c.disk.no) || 1,
        year: c.year || 0,
        dur: Math.round(dur)
      });
      changed.push(file);
      if (!quiet && changed.length % 25 === 0 && win) win.webContents.send('progress', tracks.length);
    }
  }
  const lib = { folder: folders[0] || null, folders, tracks, v: 3 };
  writeLib(lib);
  return Object.assign({ changed, removed: [...before.keys()].filter((f) => !seen.has(f)).length }, lib);
}
let scanning = Promise.resolve();
const queued = (job) => { const r = scanning.then(job, job); scanning = r.catch(() => {}); return r; }; // one scan at a time

/* ---------- the music folders are watched: new, changed and deleted files show up by themselves ---------- */
let watchers = [], watchTimer = null, watched = '';
function refreshLibrary() {
  return queued(async () => {
    const roots = rootsOf(readLib());
    if (!roots.length || !roots.every((f) => fs.existsSync(f))) return; // a drive that is unplugged must not empty the library
    const lib = await scan(roots, { quiet: true });
    if ((lib.changed.length || lib.removed) && win && !win.isDestroyed()) win.webContents.send('library', lib);
  }).catch((e) => console.error('watch', e));
}
function watchFolders() {
  const roots = cfg.watch === false ? [] : rootsOf(readLib()), key = roots.join('|');
  if (key === watched) return; watched = key;
  watchers.forEach((w) => w.close()); watchers = []; clearTimeout(watchTimer);
  for (const root of roots) {
    try {
      const w = fs.watch(root, { recursive: true }, () => { clearTimeout(watchTimer); watchTimer = setTimeout(refreshLibrary, 3000); }); // wait until the copy is over
      w.on('error', () => {}); watchers.push(w);
    } catch (e) { console.error('watch', root, e.message); }
  }
  if (roots.length) refreshLibrary(); // what changed while it was not watching
}

/* ---------- fenêtre et icône de notification ---------- */
const icon = () => nativeImage.createFromPath(path.join(__dirname, 'logo-256.png')).resize({ width: 32, height: 32, quality: 'best' });

// Like the flyouts of the Windows taskbar (clock, volume...): against the edge of the screen, just above the taskbar
function anchorFor(d) {
  const wa = d.workArea, bd = d.bounds;
  const bottom = wa.y + wa.height < bd.y + bd.height, top = wa.y > bd.y, left = wa.x > bd.x, right = wa.x + wa.width < bd.x + bd.width;
  let x = wa.x + wa.width - W - MARGIN, y = wa.y + wa.height - H - MARGIN, dir = 1; // bottom-right corner of the free area
  if (top && !bottom) { y = wa.y + MARGIN; dir = -1; }                              // taskbar on top: top-right corner
  else if (left && !right && !bottom) x = wa.x + MARGIN;                            // taskbar on the left: bottom-left corner
  return { x, y, dir };
}
function place() {
  const b = tray ? tray.getBounds() : { width: 0 };
  return anchorFor(b.width ? screen.getDisplayNearestPoint({ x: b.x, y: b.y }) : screen.getPrimaryDisplay());
}

// Quick open/close animation: slide + fade (native window opacity)
const ease = (t) => 1 - Math.pow(1 - t, 3);
function animate(ms, step, done) {
  clearInterval(anim); const t0 = Date.now();
  anim = setInterval(() => {
    const t = Math.min(1, (Date.now() - t0) / ms);
    step(t);
    if (t >= 1) { clearInterval(anim); anim = null; if (done) done(); }
  }, 12);
}
const put = (dy) => win.setBounds({ x: base.x, y: Math.round(base.y + dy), width: W, height: H });
function showWindow() {
  if (!win) return;
  if (inTaskbar()) { if (win.isMinimized()) win.restore(); win.show(); win.focus(); return; }
  if (shown) { win.focus(); return; }
  if (closingSmall) closingSmall();
  base = place(); shown = true; armed = false; lostFocus = false;
  win.setOpacity(0); put(base.dir * 14); win.show(); win.focus(); win.webContents.send('vis', true, true); // true, true = shown, reopened from the tray
  animate(120, (t) => { const e = ease(t); win.setOpacity(e); put(base.dir * 14 * (1 - e)); });
}
let closingSmall = null;
function closeSmall() {
  stopTimers(); miniRunId++; miniOn = false; away = false; armed = false; lostFocus = false; leftAt = 0;
  shown = false; lastHide = Date.now(); lyrics.hide(); popup.hideNow();
  const m = miniWin, t0 = Date.now(); let timer = null;
  const done = () => {
    clearInterval(timer); closingSmall = null;
    if (m && !m.isDestroyed()) { m.hide(); m.setOpacity(1); }
    if (!win || win.isDestroyed()) return;
    win.hide(); unpark(); // put back in place only once it is hidden
    win.webContents.send('away', false); win.webContents.send('vis', false);
  };
  closingSmall = done;
  timer = setInterval(() => { const k = Math.min(1, (Date.now() - t0) / 90); if (m && !m.isDestroyed()) m.setOpacity(1 - k); if (k >= 1) done(); }, 10);
}
function closeWindow() {
  if (inTaskbar() || !shown) return; // in taskbar mode the window stays where it is
  if (home && miniWin && !miniWin.isDestroyed() && miniWin.isVisible()) { closeSmall(); return; }
  setAway(false, true); armed = false; lostFocus = false;
  shown = false; lastHide = Date.now(); lyrics.hide();
  animate(90, (t) => { const e = ease(t); win.setOpacity(1 - e); put(base.dir * 10 * e); }, () => { win.hide(); win.setOpacity(1); win.webContents.send('vis', false); });
}

function positionTaskbar() { // last position if it is still on a screen, otherwise centred
  const wa = screen.getPrimaryDisplay().workArea;
  let { x, y } = cfg.pos || {};
  const ok = Number.isFinite(x) && Number.isFinite(y) && screen.getAllDisplays().some((d) => x >= d.bounds.x - 50 && x < d.bounds.x + d.bounds.width - 50 && y >= d.bounds.y && y < d.bounds.y + d.bounds.height - 50);
  if (!ok) { x = Math.round(wa.x + (wa.width - W) / 2); y = Math.round(wa.y + (wa.height - H) / 2); }
  win.setBounds({ x, y, width: W, height: H });
}
// switching between the tray pop-up and a normal taskbar window, without reloading the page (the music keeps playing)
function applyMode() {
  if (!win) return;
  clearInterval(anim); win.setOpacity(1);
  win.setMinimizable(inTaskbar()); win.setSkipTaskbar(!inTaskbar()); win.setAlwaysOnTop(onTop());
  if (inTaskbar()) {
    if (tray) { tray.destroy(); tray = null; }
    shown = true; positionTaskbar(); win.show(); win.focus(); win.webContents.send('vis', true);
  } else {
    if (!tray) createTray();
    shown = true; base = place(); put(0); win.show(); win.focus(); win.webContents.send('vis', true); // pop-up again, above the tray icon
  }
}

// new interface size: resize the window and zoom the page, without reloading it
function applyScale() {
  sizeFromCfg(); if (!win) return;
  clearInterval(anim); anim = null; win.setOpacity(1);
  const [x, y] = win.getPosition();
  win.setResizable(true); // a non-resizable window can refuse to change size
  win.webContents.setZoomFactor(W / 360);
  if (inTaskbar()) {
    const wa = screen.getDisplayNearestPoint({ x, y }).workArea;
    win.setBounds({ x: Math.max(wa.x, Math.min(x, wa.x + wa.width - W)), y: Math.max(wa.y, Math.min(y, wa.y + wa.height - H)), width: W, height: H });
  } else { base = place(); put(0); if (!shown) win.hide(); }
  win.setResizable(false);
}

/* ---------- the mouse leaves a window that stays open: tell the page, and (option) shrink to the cover only ---------- */
let away = false, armed = false, hold = false, lostFocus = false, outSeen = false, miniDisc = false, miniOk = false, miniWin = null, miniReady = false, miniOn = false, miniSide = 0, miniCorner = null, miniCover = null, miniBar = null, miniTimers = [], miniRunId = 0, leftAt = 0;
const inRect = (p, b) => p.x >= b.x && p.x < b.x + b.width && p.y >= b.y && p.y < b.y + b.height;
const later = (ms, fn) => miniTimers.push(setTimeout(fn, ms));
const stopTimers = () => { miniTimers.forEach(clearTimeout); miniTimers = []; };
const miniRun = (code) => { if (miniWin && !miniWin.isDestroyed() && miniReady) miniWin.webContents.executeJavaScript(code).catch(() => {}); };
/* While the small cover is shown, MuTray is moved off the screen. Making it transparent instead (opacity + click-through)
   could leave it invisible for a while on Windows when coming back. */
let home = null, entrySnap = null, entryCover = null;
const homeBounds = () => home || win.getBounds();
function park() {
  if (home) return; home = win.getBounds();
  const left = Math.min(...screen.getAllDisplays().map((d) => d.bounds.x));
  win.setBounds({ x: left - home.width - 400, y: home.y, width: home.width, height: home.height });
}
function unpark() { if (!home) return; const b = home; home = null; if (win && !win.isDestroyed()) win.setBounds(b); }
const WIN_RADIUS = process.platform === 'win32' && +require('os').release().split('.')[2] >= 22000 ? 8 : 0; // Windows 11
function looksBlank(im) { // a picture taken before the page was drawn again: the lower part is one flat colour
  const b = im.toBitmap(), seen = new Set();
  for (let i = Math.floor(b.length / 4 * 0.66) * 4; i < b.length && seen.size < 4; i += 4 * 97) seen.add((b[i] >> 4) | ((b[i + 1] >> 4) << 4) | ((b[i + 2] >> 4) << 8));
  return seen.size < 4;
}
function miniRect() { const b = homeBounds(); return { x: miniCorner.right ? b.x + b.width - miniSide : b.x, y: miniCorner.bottom ? b.y + b.height - miniSide : b.y, width: miniSide, height: miniSide }; }
function makeMini() {
  if (miniWin && !miniWin.isDestroyed()) return;
  miniReady = false;
  miniWin = new BrowserWindow({ width: W, height: H, show: false, frame: false, transparent: true, resizable: false, focusable: false, skipTaskbar: true, alwaysOnTop: true, hasShadow: false, fullscreenable: false,
    webPreferences: { partition: 'mini', contextIsolation: true, spellcheck: false, backgroundThrottling: false } }); // its timers must run while hidden
  miniWin.removeMenu();
  miniWin.setIgnoreMouseEvents(true); // only a picture: the mouse is followed by checkAway()
  miniWin.webContents.once('did-finish-load', () => { miniReady = true; if (miniOn) shrink(); });
  miniWin.loadFile(path.join(__dirname, 'mini.html'));
}
// what MuTray shows right now: a picture of it, and where the cover is
async function snapshot(prepareIt) {
  const z = win.webContents.getZoomFactor(), b = homeBounds();
  const info = await win.webContents.executeJavaScript(`window.miniInfo ? miniInfo(${!!prepareIt}) : null`).catch(() => null);
  if (!info) return null;
  let shot = null;
  try { const im = await win.webContents.capturePage(); if (!im.isEmpty() && !looksBlank(im)) shot = 'data:image/jpeg;base64,' + im.toJPEG(94).toString('base64'); } catch {}
  return { shot, radius: WIN_RADIUS, w: b.width, h: b.height, bg: info.bg, stageBg: info.stageBg, spin: info.spin, stage: { x: info.x * z, y: info.y * z, w: info.w * z, h: info.h * z } };
}
async function shrink() { // the small window keeps the full size: resizing a transparent window makes Windows flash its old picture
  if (!miniReady || !miniOn) return;
  const my = ++miniRunId, stale = () => my !== miniRunId || !miniOn || !win || win.isDestroyed();
  if (!miniWin.isVisible()) { // starting from the full window (otherwise: turn round in the middle of the way back)
    const snap = await snapshot(true); if (stale()) return;
    if (!snap) { miniOn = false; lyrics.show(); return; }
    miniWin.setBounds(homeBounds());
    entrySnap = snap; entryCover = miniCover;
    miniRun(`bar(${JSON.stringify(miniBar)})`);
    const animate = cfg.miniAnim !== false;
    await miniWin.webContents.executeJavaScript(`prepare(${JSON.stringify(Object.assign(snap, { cover: miniCover, corner: miniCorner, side: miniSide, animate }))})`).catch(() => {});
    if (stale()) return;
    miniWin.showInactive(); // on top, and identical to MuTray
    later(50, () => { if (stale()) return; park(); if (animate) miniRun('shrink()'); });
  } else { park(); miniRun('shrink()'); }
}
function enterMini() {
  if (miniOn) return;
  const b = homeBounds(), wa = screen.getDisplayMatching(b).workArea;
  stopTimers(); miniOn = true;
  miniCorner = { right: b.x + b.width / 2 >= wa.x + wa.width / 2, bottom: b.y + b.height / 2 >= wa.y + wa.height / 2 };
  miniSide = Math.round(b.width / Math.max(1, Math.min(3, +cfg.miniSize || 2)));
  lyrics.hide(); makeMini(); shrink();
}
async function exitMini(instant) {
  if (miniOn) popup.hideNow(); // it was placed for the small cover
  if (!miniOn) { if (instant && home) { stopTimers(); miniRunId++; unpark(); if (miniWin && !miniWin.isDestroyed()) miniWin.hide(); } return; }
  stopTimers(); miniOn = false; const my = ++miniRunId;
  const gone = () => { if (miniWin && !miniWin.isDestroyed()) miniWin.hide(); };
  if (instant || !miniWin || miniWin.isDestroyed() || !miniWin.isVisible()) { unpark(); gone(); if (!instant) lyrics.show(); return; }
  const syncRecord = async () => { // MuTray's record takes the angle of the small one
    const at = await miniWin.webContents.executeJavaScript('phase()').catch(() => null);
    if (at !== null && win && !win.isDestroyed()) await win.webContents.executeJavaScript(`window.syncSpin && syncSpin(${+at})`).catch(() => {});
  };
  const swap = async () => { await syncRecord(); if (my !== miniRunId) return; unpark(); later(80, () => { gone(); lyrics.show(); }); }; // MuTray comes back under the identical picture
  if (cfg.miniAnim === false) { later(0, swap); return; }
  const snap = await snapshot(false); // up to date: the track may have changed
  if (my !== miniRunId || !win || win.isDestroyed()) return;
  // no usable new picture: the one taken when leaving is used again (without its cover if the track has changed since)
  const pic = snap && snap.shot ? snap : Object.assign({}, entrySnap, snap ? { spin: snap.spin } : null, entryCover === miniCover ? null : { shot: null, stale: true });
  miniRun(`grow(${JSON.stringify(pic.stage ? { shot: pic.shot, stale: !!pic.stale, stage: pic.stage, bg: pic.bg, stageBg: pic.stageBg, spin: pic.spin } : null)})`);
  later(320, swap);
}
function setAway(v, instant) {
  away = v; if (!win || win.isDestroyed()) return;
  win.webContents.send('away', v);
  if (v && cfg.miniCover && miniOk) enterMini(); else if (!v) exitMini(instant); // the small cover only replaces the Player tab
}
function leaving() { // the chosen delay before MuTray reacts (coming back is always immediate)
  if (!leftAt) leftAt = Date.now();
  if (Date.now() - leftAt >= Math.max(0, Math.min(1000, +cfg.leaveDelay || 0))) { leftAt = 0; setAway(true); }
}
function checkAway() {
  if (!win || win.isDestroyed()) return;
  const open = cfg.pin && !busy && (inTaskbar() ? win.isVisible() && !win.isMinimized() : shown);
  if (!open) { armed = false; if (away || miniOn) setAway(false, true); return; }
  if (cfg.miniCover) makeMini(); // ready before it is needed
  const p = screen.getCursorScreenPoint(), l = !miniOn && lyrics.bounds();
  let area = miniOn ? miniRect() : homeBounds();
  if (cfg.awayOn === 'focus') { // leaving = another application gets the keyboard; back = the keyboard returns, or the mouse comes over MuTray
    if (!lostFocus) { leftAt = 0; if (away) setAway(false); return; }
    const over = inRect(p, miniOn ? miniRect() : area);
    if (!over) outSeen = true; // a mouse that was already there when the focus went does not count
    if (over && outSeen) { leftAt = 0; if (away) setAway(false); } else if (!hold && !away) leaving();
    return;
  }
  if (l) { const y = Math.min(l.y, area.y); area = { x: area.x, y, width: area.width, height: Math.max(l.y + l.height, area.y + area.height) - y }; } // the lyrics window belongs to it
  if (inRect(p, area)) { armed = true; leftAt = 0; if (away) setAway(false); }
  else if (armed && !hold && !away) leaving(); // armed: the mouse has been over it, or it has lost the focus
  else leftAt = 0;
}
ipcMain.on('hold', (_e, v) => { hold = !!v; });
ipcMain.on('mini-bar', (_e, v) => { miniBar = v && typeof v.at === 'number' ? { at: v.at, color: String(v.color || ''), playing: !!v.playing } : null; if (miniOn) miniRun(`bar(${JSON.stringify(miniBar)})`); });
ipcMain.on('mini-ok', (_e, v) => { miniOk = !!v; });
ipcMain.on('mini-cover', (_e, url, disc) => { miniCover = typeof url === 'string' && url.startsWith('data:image/') ? url : null; miniDisc = !!disc; if (miniOn) miniRun(`cover(${JSON.stringify(miniCover)}, ${miniDisc})`); });

function createWindow() {
  win = new BrowserWindow({
    width: W, height: H, useContentSize: true, show: false, frame: false, resizable: false, maximizable: false,
    minimizable: inTaskbar(), fullscreenable: false, skipTaskbar: !inTaskbar(), alwaysOnTop: onTop(),
    backgroundColor: '#000000', title: 'MuTray', icon: path.join(__dirname, 'logo-256.png'), // taskbar button / Alt+Tab
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, autoplayPolicy: 'no-user-gesture-required', backgroundThrottling: false, spellcheck: false, zoomFactor: W / 360 }
  });
  win.removeMenu();
  lyrics.attach(win, scale); // the lyrics window follows this one
  setInterval(checkAway, 80);
  win.on('closed', () => { if (miniWin && !miniWin.isDestroyed()) miniWin.destroy(); });
  win.webContents.once('did-finish-load', () => {
    win.webContents.setZoomFactor(W / 360);
    if (inTaskbar()) { shown = true; positionTaskbar(); win.show(); win.webContents.send('vis', true); }
    else win.webContents.send('vis', false); // starts hidden in the tray
  });
  win.loadFile('index.html');
  win.on('blur', () => { if (!busy && !cfg.pin) closeWindow(); else if (cfg.pin) { armed = true; lostFocus = !busy; outSeen = false; } });
  win.on('focus', () => { lostFocus = false; }); // pinned: the window stays open
  win.on('close', (e) => {
    if (quitting) return;
    e.preventDefault();
    if (inTaskbar()) { quitting = true; popup.hideNow(); app.quit(); } else closeWindow();
  });
  win.on('minimize', () => { if (inTaskbar()) { shown = false; win.webContents.send('vis', false); } }); // minimized = hidden (pop-ups work)
  win.on('restore', () => { if (inTaskbar()) { shown = true; win.webContents.send('vis', true); } });
  win.on('moved', () => { if (!home && inTaskbar() && !win.isMinimized()) { const [x, y] = win.getPosition(); cfg.pos = { x, y }; saveCfg(); } });
}

function trayWindow() { if (shown) closeWindow(); else if (Date.now() - lastHide > 300) showWindow(); }
function trayToggle() { win.webContents.send('toggle'); } // play / pause
function createTray() {
  try {
    tray = new Tray(icon());
    tray.setToolTip('MuTray');
    tray.on('click', () => (cfg.swapClicks ? trayWindow() : trayToggle()));
    tray.on('right-click', () => (cfg.swapClicks ? trayToggle() : trayWindow()));
  } catch (e) { console.error('tray', e); tray = null; }
}

/* ---------- IPC ---------- */
ipcMain.handle('get-library', () => {
  const l = readLib();
  if (rootsOf(l).length) {
    if (l.v !== 3) setTimeout(refreshLibrary, 1500); // made by an older version: the durations are read once, in the background
    return l;
  }
  try { // first run after the rename: reuse the folder chosen in the old version
    const old = JSON.parse(fs.readFileSync(path.join(app.getPath('appData'), 'Music Tray', 'library.json'), 'utf8'));
    if (old.folder) return queued(() => scan([old.folder]));
  } catch {}
  return l;
});
async function pickDirectory(title) {
  busy = true;
  try { const r = await dialog.showOpenDialog(win, { properties: ['openDirectory'], title }); return r.canceled ? null : r.filePaths[0] || null; }
  finally { busy = false; win.focus(); }
}
const rescanAs = async (folders, opts) => { const lib = await queued(() => scan(folders, opts)); watched = null; watchFolders(); return lib; };
ipcMain.handle('choose-folder', async () => { const d = await pickDirectory('Choose your music folder'); return d ? rescanAs([d]) : null; });
ipcMain.handle('add-folder', async () => {
  const d = await pickDirectory('Add a music folder'); if (!d) return null;
  const roots = rootsOf(readLib()); return rescanAs(roots.includes(d) ? roots : [...roots, d]);
});
ipcMain.handle('remove-folder', async (_e, folder) => rescanAs(rootsOf(readLib()).filter((f) => f !== folder)));
ipcMain.handle('rescan', async () => { const roots = rootsOf(readLib()); return roots.length ? rescanAs(roots, { full: true }) : null; });
function toDataUrl(buf, fmt) {
  const img = nativeImage.createFromBuffer(buf);
  if (img.isEmpty()) return `data:${fmt};base64,${buf.toString('base64')}`;
  const { width } = img.getSize();
  const small = width > 480 ? img.resize({ width: 480, quality: 'good' }) : img;
  return 'data:image/jpeg;base64,' + small.toJPEG(82).toString('base64');
}
ipcMain.handle('cover', async (_e, file) => {
  try {
    const mt = await mm.parseFile(file, { skipCovers: false, duration: false });
    const pic = mm.selectCover(mt.common.picture);
    if (pic) return toDataUrl(Buffer.from(pic.data), pic.format);
  } catch {}
  // no embedded cover: look for cover.jpg / folder.jpg ... next to the file
  const dir = path.dirname(file);
  for (const n of ['cover', 'folder', 'front', 'album', 'albumart']) {
    for (const e of ['.jpg', '.jpeg', '.png']) {
      try { return toDataUrl(fs.readFileSync(path.join(dir, n + e)), 'image/jpeg'); } catch {}
    }
  }
  return null;
});
ipcMain.handle('audio-data', async (_e, file) => {
  try {
    if ((await fs.promises.stat(file)).size > 250 * 1024 * 1024) return null;
    return await fs.promises.readFile(file);
  } catch { return null; }
});
ipcMain.handle('read-tags', (_e, file) => { try { return readTags(file); } catch (e) { return { error: e.message }; } });
ipcMain.handle('pick-image', async () => {
  busy = true; // the window must not close while the file dialog has the focus
  try {
    const r = await dialog.showOpenDialog(win, { title: 'Choose a cover image', properties: ['openFile'], filters: [{ name: 'Images', extensions: ['jpg', 'jpeg', 'png'] }] });
    if (r.canceled || !r.filePaths[0]) return null;
    const img = nativeImage.createFromPath(r.filePaths[0]);
    if (img.isEmpty()) return { error: 'This image could not be read.' };
    return { path: r.filePaths[0], preview: img.resize({ width: 160 }).toDataURL() };
  } finally { busy = false; if (win) win.focus(); }
});
function coverBytes(p) { // large images are scaled down to keep the audio files small
  const buf = fs.readFileSync(p), img = nativeImage.createFromBuffer(buf);
  if (!img.isEmpty() && img.getSize().width > 1200) return { bytes: img.resize({ width: 1200, quality: 'best' }).toJPEG(90), mime: 'image/jpeg' };
  return { bytes: buf, mime: path.extname(p).toLowerCase() === '.png' ? 'image/png' : 'image/jpeg' };
}
// files: paths; changes: only the tag fields to change; cover: { path } | { remove: true } | null
ipcMain.handle('write-tags-batch', async (_e, files, changes, cover) => {
  let cv = null;
  try { if (cover && cover.remove) cv = { remove: true }; else if (cover && cover.path) cv = coverBytes(cover.path); }
  catch (e) { return { error: 'Could not read the cover image: ' + e.message }; }
  const lib = readLib(), tracks = [], errors = [];
  for (const file of files) {
    try {
      const t = applyTags(file, changes || {}, cv);
      const nt = { file, title: t.title || path.basename(file, path.extname(file)), artist: t.albumArtist || t.artist || 'Unknown artist',
        album: t.album || 'Unknown album', track: t.track || 0, disc: t.disc || 1, year: t.year || 0,
        dur: (lib.tracks.find((x) => x.file === file) || {}).dur || 0 }; // same shape as the scan
      const i = lib.tracks.findIndex((x) => x.file === file); if (i >= 0) lib.tracks[i] = nt;
      tracks.push(nt);
    } catch (e) { errors.push(path.basename(file) + ': ' + e.message); }
    await new Promise((r) => setImmediate(r)); // stay responsive on big albums
  }
  if (tracks.length) writeLib(lib);
  return { tracks, errors };
});
// optional shortcuts that work even when MuTray is closed
const HOTKEYS = { 'Control+Alt+Space': 'toggle', 'Control+Alt+Right': 'next', 'Control+Alt+Left': 'prev', 'Control+Alt+Up': 'up', 'Control+Alt+Down': 'down' };
let hotkeysOn = false;
function applyHotkeys() {
  if (!!cfg.hotkeys === hotkeysOn) return; hotkeysOn = !!cfg.hotkeys;
  if (!hotkeysOn) { globalShortcut.unregisterAll(); return; }
  for (const [key, name] of Object.entries(HOTKEYS)) globalShortcut.register(key, () => { if (win && !win.isDestroyed()) win.webContents.send('hotkey', name); });
}
app.on('will-quit', () => globalShortcut.unregisterAll());
ipcMain.on('settings', (_e, s) => {
  const prev = cfg.mode, prevPin = cfg.pin, prevScale = scale(); cfg = Object.assign(cfg, s); saveCfg();
  if (scale() !== prevScale) { popup.hideNow(); applyScale(); }
  applyHotkeys(); watchFolders(); if (!cfg.miniCover && miniOn) exitMini(true);
  if (cfg.pin !== prevPin && win) win.setAlwaysOnTop(onTop());
  if (!cfg.popupSec) popup.hideNow();
  if (cfg.mode !== prev) applyMode();
});
ipcMain.on('win-min', () => { if (win) win.minimize(); });
ipcMain.on('track-changed', (_e, d) => { // while the window is closed, or above the small cover
  if (cfg.popupSec > 0 && (!shown || miniOn)) { try { popup.show(d, cfg.popupSec, scale(), shown && miniOn ? miniRect() : null); } catch (e) { console.error('popup', e); } }
});
ipcMain.on('state', (_e, s) => {
  if (!tray) return; // taskbar mode: no tray icon
  // s.icon = the cover drawn by the page (grey while paused); otherwise the logo
  const img = s.icon ? nativeImage.createFromDataURL(s.icon).resize({ width: 32, height: 32, quality: 'best' }) : null;
  tray.setImage(img || icon());
  tray.setToolTip(s.title ? `${s.title} — ${s.artist}` : 'MuTray');
});
ipcMain.on('show-window', showWindow);
ipcMain.on('show-in-folder', (_e, file) => { if (typeof file === 'string' && fs.existsSync(file)) shell.showItemInFolder(path.normalize(file)); });
ipcMain.on('open-external', (_e, url) => { if (typeof url === 'string' && url.startsWith('https://')) shell.openExternal(url); }); // cover search, in the default browser
ipcMain.on('quit', () => { quitting = true; popup.hideNow(); app.quit(); });

app.whenReady().then(() => { loadCfg(); sizeFromCfg(); createWindow(); if (!inTaskbar()) createTray(); });
app.on('window-all-closed', () => {});
app.on('before-quit', () => { quitting = true; });

// test hook (never set in normal use)
if (process.env.MUTRAY_TEST) global.__mutray = { anchorFor, win: () => win, tray: () => tray, cfg: () => cfg, shown: () => shown, showWindow, closeWindow, applyMode };
