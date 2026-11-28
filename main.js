const { app, BrowserWindow, ipcMain, dialog } = require('electron');
const path = require('path');
const fs = require('fs');
const mm = require('music-metadata');

const EXT = new Set(['.mp3', '.m4a', '.opus']);
let win;
const libFile = () => path.join(app.getPath('userData'), 'library.json');

function readLib() {
  try { return JSON.parse(fs.readFileSync(libFile(), 'utf8')); } catch { return { folder: null, tracks: [] }; }
}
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

async function scan(folder) {
  const tracks = [];
  for await (const file of walk(folder)) {
    let c = {};
    try { c = (await mm.parseFile(file, { skipCovers: true, duration: false })).common; } catch {}
    const base = path.basename(file, path.extname(file));
    tracks.push({
      file,
      title: c.title || base,
      artist: c.albumartist || c.artist || 'Artiste inconnu',
      album: c.album || 'Album inconnu',
      track: (c.track && c.track.no) || 0,
      disc: (c.disk && c.disk.no) || 1,
      year: c.year || 0
    });
    if (tracks.length % 25 === 0 && win) win.webContents.send('progress', tracks.length);
  }
  const lib = { folder, tracks };
  writeLib(lib);
  return lib;
}

ipcMain.handle('get-library', () => readLib());
ipcMain.handle('choose-folder', async () => {
  const r = await dialog.showOpenDialog(win, { properties: ['openDirectory'], title: 'Choisir le dossier de musique' });
  if (r.canceled || !r.filePaths[0]) return null;
  return scan(r.filePaths[0]);
});
ipcMain.handle('rescan', async () => {
  const { folder } = readLib();
  return folder ? scan(folder) : null;
});
ipcMain.handle('cover', async (_e, file) => {
  try {
    const m = await mm.parseFile(file, { skipCovers: false, duration: false });
    const pic = mm.selectCover(m.common.picture);
    if (!pic) return null;
    return `data:${pic.format};base64,${Buffer.from(pic.data).toString('base64')}`;
  } catch { return null; }
});

function createWindow() {
  win = new BrowserWindow({
    width: 420, height: 780, minWidth: 340, minHeight: 560,
    backgroundColor: '#17131f', autoHideMenuBar: true, title: 'Music Tray',
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true }
  });
  win.removeMenu();
  win.loadFile('index.html');
}
app.whenReady().then(createWindow);
app.on('window-all-closed', () => app.quit());
