// Read / write audio tags and cover art (mp3, m4a, opus) with node-taglib-sharp (pure JS, no native code)
const { File, Picture, PictureType, ByteVector } = require('node-taglib-sharp');

const first = (a) => (Array.isArray(a) && a.length ? String(a[0]) : '');
const snapshot = (t) => ({
  title: t.title || '', artist: first(t.performers), albumArtist: first(t.albumArtists), album: t.album || '',
  track: t.track || 0, disc: t.disc || 0, year: t.year || 0, genre: first(t.genres)
});

function readTags(file) {
  const f = File.createFromPath(file);
  try { return snapshot(f.tag); } finally { f.dispose(); }
}

// changes: only the fields to modify (others are left untouched). cover: { remove: true } | { bytes, mime } | null
function applyTags(file, changes, cover) {
  const f = File.createFromPath(file);
  try {
    const t = f.tag, has = (k) => Object.prototype.hasOwnProperty.call(changes, k);
    const num = (v) => Math.max(0, parseInt(v, 10) || 0);
    if (has('title')) t.title = changes.title || undefined;
    if (has('artist')) t.performers = changes.artist ? [changes.artist] : [];
    if (has('albumArtist')) t.albumArtists = changes.albumArtist ? [changes.albumArtist] : [];
    if (has('album')) t.album = changes.album || undefined;
    if (has('track')) t.track = num(changes.track);
    if (has('disc')) t.disc = num(changes.disc);
    if (has('year')) t.year = num(changes.year);
    if (has('genre')) t.genres = changes.genre ? [changes.genre] : [];
    if (cover) {
      if (cover.remove) t.pictures = [];
      else if (cover.bytes) t.pictures = [Picture.fromFullData(ByteVector.fromByteArray(cover.bytes), PictureType.FrontCover, cover.mime, 'Cover')];
    }
    f.save();
    return snapshot(t);
  } finally { f.dispose(); }
}

module.exports = { readTags, applyTags };
