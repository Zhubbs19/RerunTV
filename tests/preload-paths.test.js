// Every BrowserWindow preload under main/ must point at a file that exists.
// When main/updater/updater.js moved into its own folder, its
// `path.join(__dirname, 'update-progress-preload.js')` kept the old
// same-folder path, so the update popup loaded with no bridge and sat on its
// placeholder text (no progress, no theme) in every release until it was
// noticed. Electron doesn't fail loudly on a missing preload, so this does.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const MAIN = path.join(__dirname, '..', 'main');

function jsFiles(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === 'node_modules' ? [] : jsFiles(full);
    return entry.name.endsWith('.js') ? [full] : [];
  });
}

// path.join(__dirname, 'a', '..', 'b-preload.js') with only string literals.
const JOIN = /path\.join\(\s*__dirname\s*((?:,\s*['"][^'"]+['"]\s*)+)\)/g;

test('every preload path under main/ resolves to a real file', () => {
  const found = [];
  for (const file of jsFiles(MAIN)) {
    const src = fs.readFileSync(file, 'utf8');
    for (const m of src.matchAll(JOIN)) {
      const parts = [...m[1].matchAll(/['"]([^'"]+)['"]/g)].map((p) => p[1]);
      const target = path.join(path.dirname(file), ...parts);
      if (!/preload[^/\\]*\.js$/.test(target)) continue;
      found.push(path.relative(MAIN, file));
      assert.ok(fs.existsSync(target), `${path.relative(MAIN, file)} points its preload at ${path.relative(MAIN, target)}, which doesn't exist`);
    }
  }
  // The main window's and the update popup's preloads are both checked.
  assert.ok(found.includes('main.js'), `main.js preload not found among ${found.join(', ')}`);
  assert.ok(found.includes(path.join('updater', 'updater.js')), `updater.js preload not found among ${found.join(', ')}`);
});
