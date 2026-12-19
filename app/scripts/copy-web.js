// Copies the live web game (repo root) into app/www so Capacitor can bundle it.
// Only what the game loads at runtime: index.html, media, bgm, sfx, fonts, vendor.
const fs = require('fs'), path = require('path');
const root = path.resolve(__dirname, '..', '..'), out = path.resolve(__dirname, '..', 'www');
const { KEEP, SKIP, manifest } = require('./ota-lib');
fs.rmSync(out, { recursive: true, force: true });
fs.mkdirSync(out, { recursive: true });
let n = 0, bytes = 0;
const copy = (src, dst) => {
  const st = fs.statSync(src);
  if (st.isDirectory()) { fs.mkdirSync(dst, { recursive: true }); for (const f of fs.readdirSync(src)) copy(path.join(src, f), path.join(dst, f)); return; }
  if (SKIP.test(src)) return;
  fs.copyFileSync(src, dst); n++; bytes += st.size;
};
for (const k of KEEP) copy(path.join(root, k), path.join(out, k));
console.log(`www: ${n} files, ${(bytes / 1048576).toFixed(1)} MB`);
// version id of this bundle, so the app's live update knows whether GitHub Pages has something newer
fs.writeFileSync(path.join(out, 'ota-v.json'), JSON.stringify({ v: manifest().v }));
