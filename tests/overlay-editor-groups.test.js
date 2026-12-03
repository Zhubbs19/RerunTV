// The overlay editor's element list (docs/design/18 §4.2): every placeable
// element (display/mode.js OVERLAY_LAYOUT_TARGETS) is in one of the editor's
// groups and has a short name, so a new element can't land in the list
// unnamed or ungrouped. mode.js needs a DOM, so this reads its source.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const src = fs.readFileSync(path.join(__dirname, '..', 'renderer', 'js', 'display', 'mode.js'), 'utf8');
const block = (name) => {
  const start = src.indexOf(`export const ${name} = [`);
  assert.ok(start >= 0, `${name} is exported`);
  return src.slice(start, src.indexOf('\n];', start));
};

test('every overlay target has a known group and a short name', () => {
  const groups = [...block('OVERLAY_LAYOUT_GROUPS').matchAll(/\['([a-z]+)', '([^']+)'\]/g)].map((m) => m[1]);
  assert.deepEqual(groups, ['branding', 'cards', 'popups', 'ticker']);
  const targets = block('OVERLAY_LAYOUT_TARGETS').split('\n').filter((line) => /^\s*\{ id: '/.test(line));
  assert.ok(targets.length >= 14, `${targets.length} targets`);
  for (const line of targets) {
    const id = /id: '([^']+)'/.exec(line)[1];
    const group = (/group: '([^']+)'/.exec(line) || [])[1];
    const short = (/short: '([^']+)'/.exec(line) || [])[1];
    assert.ok(groups.includes(group), `${id}: group ${group}`);
    assert.ok(short && short.length <= 28, `${id}: a short name`);
  }
});
