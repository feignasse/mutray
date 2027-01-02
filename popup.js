// Small "now playing" pop-up, created only while it is on screen (so it costs no memory the rest of the time)
const { BrowserWindow, screen } = require('electron');
const path = require('path');

const BASE_W = 300, BASE_H = 76, MARGIN = 10;
let W = BASE_W, H = BASE_H, zoom = 1; // follow the interface size of Settings
let win = null, hideTimer = null, anim = null, closing = false;
const ease = (t) => 1 - Math.pow(1 - t, 3);

function animate(ms, step, done) {
  clearInterval(anim); const t0 = Date.now();
  anim = setInterval(() => {
    const t = Math.min(1, (Date.now() - t0) / ms); step(t);
    if (t >= 1) { clearInterval(anim); anim = null; if (done) done(); }
  }, 12);
}

let above = null; // bounds of the small cover, when MuTray is shrunk
function position() {
  if (above) { // right over the small cover (under it when there is no room above)
    const wa = screen.getDisplayMatching(above).workArea, right = above.x + above.width / 2 >= wa.x + wa.width / 2;
    let y = above.y - H - MARGIN; if (y < wa.y) y = above.y + above.height + MARGIN;
    return { x: Math.max(wa.x, Math.min(right ? above.x + above.width - W : above.x, wa.x + wa.width - W)), y };
  }
  const wa = screen.getPrimaryDisplay().workArea; // bottom-right corner, above the taskbar
  return { x: wa.x + wa.width - W - MARGIN, y: wa.y + wa.height - H - MARGIN };
}

function fadeOut() {
  if (!win || closing) return; closing = true;
  const p = position();
  animate(160, (t) => { if (win && !win.isDestroyed()) { win.setOpacity(1 - ease(t)); win.setBounds({ x: p.x, y: Math.round(p.y + 8 * ease(t)), width: W, height: H }); } },
    () => { if (win && !win.isDestroyed()) win.destroy(); win = null; closing = false; });
}

function show(data, seconds, scale = 1, over = null) {
  clearTimeout(hideTimer);
  if (JSON.stringify(over) !== JSON.stringify(above)) { hideNow(); above = over; }
  if (scale !== zoom) { hideNow(); zoom = scale; W = Math.round(BASE_W * scale); H = Math.round(BASE_H * scale); }
  const arm = () => { hideTimer = setTimeout(fadeOut, seconds * 1000); };
  if (win && !win.isDestroyed() && !closing) { win.webContents.send('popup-data', data); arm(); return; } // already visible: just update it
  if (win && !win.isDestroyed()) { clearInterval(anim); win.destroy(); win = null; closing = false; }
  const p = position();
  win = new BrowserWindow({
    width: W, height: H, x: p.x, y: p.y + 10, show: false, frame: false, resizable: false, movable: false, minimizable: false, maximizable: false,
    fullscreenable: false, focusable: false, skipTaskbar: true, alwaysOnTop: true, backgroundColor: data.bg || '#000000',
    webPreferences: { partition: 'popup', zoomFactor: zoom, preload: path.join(__dirname, 'popup-preload.js'), contextIsolation: true, spellcheck: false, backgroundThrottling: false }
  });
  const w = win; w.setIgnoreMouseEvents(true);
  w.webContents.once('did-finish-load', () => {
    if (w.isDestroyed()) return;
    w.webContents.setZoomFactor(zoom);
    w.webContents.send('popup-data', data); w.setOpacity(0); w.showInactive();
    animate(170, (t) => { if (!w.isDestroyed()) { w.setOpacity(ease(t)); w.setBounds({ x: p.x, y: Math.round(p.y + 10 * (1 - ease(t))), width: W, height: H }); } });
    arm();
  });
  w.loadFile(path.join(__dirname, 'popup.html'));
}

function hideNow() { clearTimeout(hideTimer); clearInterval(anim); if (win && !win.isDestroyed()) win.destroy(); win = null; closing = false; }

module.exports = { show, hideNow };
