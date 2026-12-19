// Writes ota.json at the repo root (served by GitHub Pages). The app reads it to see if a newer web bundle exists,
// then downloads only the files whose hash changed, from the same GitHub Pages site (https only).
// Run by .github/workflows/ota-manifest.yml on every push to main; `node app/scripts/ota-manifest.js` by hand works too.
const fs = require('fs'), path = require('path');
const { root, manifest } = require('./ota-lib');
const m = manifest(), out = path.join(root, 'ota.json');
let old = null; try { old = JSON.parse(fs.readFileSync(out, 'utf8')); } catch (e) {}
if (old && old.v === m.v) { console.log('ota.json up to date', m.v); process.exit(0); }
fs.writeFileSync(out, JSON.stringify({ v: m.v, nat: 1, files: m.files }) + '\n');
console.log('ota.json written', m.v, m.files.length, 'files');
