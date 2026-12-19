// Shared by copy-web.js (app build) and ota-manifest.js (GitHub Action): the list of web files the app runs,
// their SHA-256, and one short version id over all of them. The app's live update (OTA) compares that id.
const fs = require('fs'), path = require('path'), crypto = require('crypto');
const root = path.resolve(__dirname, '..', '..');
const KEEP = ['index.html', 'media', 'bgm', 'sfx', 'fonts', 'vendor'];
const SKIP = /(^|\/)(CREDITS\.md|\.DS_Store)$/;
function list() {
  const out = [];
  const walk = rel => {
    const abs = path.join(root, rel), st = fs.statSync(abs);
    if (st.isDirectory()) { for (const f of fs.readdirSync(abs).sort()) walk(rel + '/' + f); return; }
    if (SKIP.test(rel)) return;
    out.push(rel);
  };
  for (const k of KEEP) if (fs.existsSync(path.join(root, k))) walk(k);
  return out.sort();
}
const sha = buf => crypto.createHash('sha256').update(buf).digest('hex');
function manifest() {
  const files = list().map(n => [n, sha(fs.readFileSync(path.join(root, n)))]);
  const v = sha(files.map(f => f.join(':')).join('\n')).slice(0, 12);
  return { v, files };
}
module.exports = { root, KEEP, SKIP, list, manifest };
