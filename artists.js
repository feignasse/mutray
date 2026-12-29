// Artist pictures (optional): a small photo from Deezer's public API, kept on disk
const { ipcMain, net, app } = require('electron');
const path = require('path');
const fs = require('fs');

const RETRY = 7 * 864e5; // an artist without a picture is asked again after a week
const norm = (v) => String(v || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/&/g, ' and ').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
const file = () => path.join(app.getPath('userData'), 'artist-pictures.json');
let cache = null, timer = null;
const load = () => { if (!cache) { try { cache = JSON.parse(fs.readFileSync(file(), 'utf8')); } catch { cache = {}; } } return cache; };
const save = () => { clearTimeout(timer); timer = setTimeout(() => fs.writeFile(file(), JSON.stringify(cache), () => {}), 1500); };

async function picture(name) { // -> data URL or null
  const key = norm(name); if (!key) return null;
  const hit = load()[key];
  if (hit && (hit.img || Date.now() - hit.at < RETRY)) return hit.img;
  const r = await net.fetch('https://api.deezer.com/search/artist?' + new URLSearchParams({ q: name, limit: '8' }), { signal: AbortSignal.timeout(9000) });
  if (!r.ok) throw new Error('deezer ' + r.status);
  const body = await r.json(); if (body.error) throw new Error('deezer busy');
  const best = (body.data || []).filter((a) => norm(a.name) === key && a.picture_small && !a.picture_small.includes('/artist//')) // same name only, and a real photo
    .sort((a, b) => (b.nb_fan || 0) - (a.nb_fan || 0))[0];
  let img = null;
  if (best && best.picture_small.startsWith('https://')) {
    const p = await net.fetch(best.picture_small, { signal: AbortSignal.timeout(9000) });
    if (!p.ok) throw new Error('picture ' + p.status);
    img = 'data:image/jpeg;base64,' + Buffer.from(await p.arrayBuffer()).toString('base64');
  }
  cache[key] = { img, at: Date.now() }; save();
  return img;
}
ipcMain.handle('artist-image', (_e, name) => picture(String(name || '')).catch(() => undefined)); // undefined: try again later
