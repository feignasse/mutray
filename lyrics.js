// Lyrics: where they come from (.lrc file, tag of the audio file, lrclib.net) and the small window that shows them
const { BrowserWindow, screen, ipcMain, net, app } = require('electron');
const path = require('path');
const fs = require('fs');

const GAP = 10;          // between the lyrics window and the MuTray window
const RATIO = 1.6;       // width / height
const MIN_LINES = 4;     // fewer lines = "no lyrics"
const RETRY = 7 * 864e5; // a track with nothing found is asked again after a week

/* ---------- text -> lines ---------- */
const stamp = (m, s) => +m * 60 + +s;
function parseLrc(txt) { // [mm:ss.xx]line, optionally with word stamps <mm:ss.xx>
  const lines = []; let offset = 0;
  for (const raw of String(txt || '').split(/\r?\n/)) {
    const o = raw.match(/^\[offset:\s*(-?\d+)\]/i); if (o) { offset = +o[1] / 1000; continue; }
    const times = []; let rest = raw, m;
    while ((m = rest.match(/^\s*\[(\d+):(\d+(?:\.\d+)?)\]/))) { times.push(stamp(m[1], m[2])); rest = rest.slice(m[0].length); }
    if (!times.length) continue;
    let words = null; const parts = rest.split(/<(\d+):(\d+(?:\.\d+)?)>/);
    if (parts.length > 1) { words = []; for (let i = 1; i < parts.length; i += 3) if (parts[i + 2].trim()) words.push({ t: stamp(parts[i], parts[i + 1]) - offset, w: parts[i + 2] }); }
    const text = rest.replace(/<\d+:\d+(?:\.\d+)?>/g, '').trim();
    for (const t of times) lines.push({ t: Math.max(0, t - offset), text, words: words && words.length && times.length === 1 ? words : null });
  }
  return lines.sort((a, b) => a.t - b.t);
}
const count = (lines) => lines.filter((l) => l.text).length;
function fromText(txt, source) { // -> { status: 'synced' | 'plain', lines, source } or null
  if (!txt) return null;
  const synced = parseLrc(txt);
  if (count(synced) >= MIN_LINES) return { status: 'synced', lines: synced, source };
  const plain = String(txt).split(/\r?\n/).map((s) => s.replace(/^\[[^\]]*\]/, '').trim());
  return plain.filter(Boolean).length >= MIN_LINES ? { status: 'plain', lines: plain.map((text) => ({ text })), source } : null;
}

/* ---------- sources ---------- */
function localLyrics(file) {
  try { const r = fromText(fs.readFileSync(file.slice(0, -path.extname(file).length) + '.lrc', 'utf8'), 'lrc file'); if (r) return r; } catch {}
  try {
    const { File } = require('node-taglib-sharp'); const f = File.createFromPath(file);
    try { return fromText(f.tag.lyrics, 'file tag'); } finally { f.dispose(); }
  } catch { return null; }
}
const UA = 'MuTray/1.0 (https://github.com/ronandelafargue/mutray)';
async function api(route, params) {
  const r = await net.fetch('https://lrclib.net/api/' + route + '?' + new URLSearchParams(params), { headers: { 'User-Agent': UA, 'Lrclib-Client': UA }, signal: AbortSignal.timeout(9000) });
  if (r.status === 404) return null;
  if (!r.ok) throw new Error('lrclib ' + r.status);
  return r.json();
}
async function webLyrics(q) { // -> { synced, plain, instrumental }, throws when the service cannot be reached
  const title = String(q.title).replace(/\s*[([][^)\]]*(remaster|version|edit|feat\.?|ft\.?)[^)\]]*[)\]]/ig, '').trim() || q.title;
  const exact = q.album && q.duration ? await api('get', { track_name: title, artist_name: q.artist, album_name: q.album, duration: Math.round(q.duration) }) : null;
  if (exact && (exact.syncedLyrics || exact.instrumental)) return { synced: exact.syncedLyrics, plain: exact.plainLyrics, instrumental: !!exact.instrumental };
  const list = (await api('search', { track_name: title, artist_name: q.artist })) || [];
  const near = list.filter((x) => !q.duration || Math.abs(x.duration - q.duration) <= 3).sort((a, b) => Math.abs(a.duration - q.duration) - Math.abs(b.duration - q.duration));
  const synced = near.find((x) => x.syncedLyrics); // a synced version must match the length, or it would drift
  const plain = (exact && exact.plainLyrics) || (synced || near.find((x) => x.plainLyrics) || list.find((x) => x.plainLyrics) || {}).plainLyrics;
  return { synced: synced && synced.syncedLyrics, plain, instrumental: false };
}

const cacheFile = () => path.join(app.getPath('userData'), 'lyrics.json');
let cache = null;
function loadCache() { if (!cache) { try { cache = JSON.parse(fs.readFileSync(cacheFile(), 'utf8')); } catch { cache = {}; } } return cache; }
let saveTimer = null;
const saveCache = () => { clearTimeout(saveTimer); saveTimer = setTimeout(() => fs.writeFile(cacheFile(), JSON.stringify(cache), () => {}), 1500); };

async function getLyrics(q, online) {
  const local = localLyrics(q.file);
  if (local && local.status === 'synced') return local;
  const key = [q.artist, q.title, Math.round(q.duration || 0)].join('|').toLowerCase();
  let hit = loadCache()[key];
  if (hit && !hit.synced && !hit.plain && !hit.instrumental && Date.now() - hit.at > RETRY) hit = null;
  if (!hit) {
    if (!online) return local || { status: 'offline' };
    if (!q.title || !q.artist || q.artist === 'Unknown artist') return local || { status: 'none' };
    try { hit = Object.assign(await webLyrics(q), { at: Date.now() }); cache[key] = hit; saveCache(); }
    catch { return local || { status: 'offline' }; }
  }
  if (hit.instrumental) return { status: 'none' };
  const web = fromText(hit.synced, 'lrclib.net');
  if (web && web.status === 'synced') return web;
  return local || web || fromText(hit.plain, 'lrclib.net') || { status: 'none' };
}

/* ---------- window ---------- */
let win = null, ready = false, host = null, getScale = () => 1, data = null, last = null, open = false, closing = false, zoom = 0;

function bounds() { // same width as MuTray, 10 px above it (below when there is no room above)
  const b = host.getBounds(), wa = screen.getDisplayMatching(b).workArea;
  const height = Math.round(b.width / RATIO);
  let y = b.y - height - GAP;
  if (y < wa.y) y = b.y + b.height + GAP + height <= wa.y + wa.height ? b.y + b.height + GAP : wa.y;
  return { x: b.x, y, width: b.width, height };
}
const send = (channel, v) => { if (win && ready && !win.isDestroyed()) win.webContents.send(channel, v); };
function refresh() {
  if (!host || host.isDestroyed()) return;
  const visible = open && data && !closing && host.isVisible() && !host.isMinimized();
  if (!visible) { if (win && !win.isDestroyed()) win.hide(); return; }
  if (!win || win.isDestroyed()) {
    ready = false;
    win = new BrowserWindow({
      ...bounds(), show: false, frame: false, resizable: false, maximizable: false, minimizable: false, focusable: false, // never takes the focus: MuTray stays open
      skipTaskbar: true, alwaysOnTop: host.isAlwaysOnTop(), fullscreenable: false, backgroundColor: data.colors.bg || '#000000',
      webPreferences: { partition: 'lyrics', preload: path.join(__dirname, 'lyrics-preload.js'), contextIsolation: true, spellcheck: false, zoomFactor: getScale() }
    });
    win.removeMenu();
    win.webContents.once('did-finish-load', () => { ready = true; win.webContents.setZoomFactor(getScale()); send('data', data); if (last) send('sync', last); refresh(); });
    win.loadFile(path.join(__dirname, 'lyrics.html'));
    return;
  }
  if (!ready) return;
  const nb = bounds(), ob = win.getBounds();
  if (nb.width !== ob.width || nb.height !== ob.height) { win.setResizable(true); win.setBounds(nb); win.setResizable(false); } else if (nb.x !== ob.x || nb.y !== ob.y) win.setPosition(nb.x, nb.y);
  if (zoom !== getScale()) { zoom = getScale(); win.webContents.setZoomFactor(zoom); }
  if (win.isAlwaysOnTop() !== host.isAlwaysOnTop()) win.setAlwaysOnTop(host.isAlwaysOnTop());
  if (!win.isVisible()) { win.showInactive(); if (last) send('sync', last); }
}
function destroy() { if (win && !win.isDestroyed()) win.destroy(); win = null; ready = false; }

exports.attach = (mainWindow, scale) => {
  host = mainWindow; getScale = scale;
  host.on('show', () => { closing = false; });
  for (const ev of ['show', 'hide', 'move', 'resize', 'minimize', 'restore', 'always-on-top-changed']) host.on(ev, refresh);
  host.on('focus', () => { if (win && !win.isDestroyed() && win.isVisible()) win.moveTop(); }); // stays with MuTray when other windows overlap
  host.on('closed', destroy);
};
exports.hide = () => { closing = true; if (win && !win.isDestroyed()) win.hide(); };
exports.parseLrc = parseLrc;

ipcMain.handle('lyrics-get', (_e, q, online) => getLyrics(q || {}, online).catch(() => ({ status: 'none' })));
ipcMain.on('lyrics-view', (_e, v) => { // v: { open, data: { lines, synced, colors } | null }
  open = !!(v && v.open); data = (v && v.data) || null;
  if (!open) return destroy(); // switched off: give the memory back
  if (data) send('data', data);
  refresh();
});
ipcMain.on('lyrics-sync', (_e, s) => { last = s; send('sync', s); });
