const test = require('node:test');
const assert = require('node:assert/strict');

const {
  applyWindowUiScale,
  autoUiScaleForBounds,
  normalizeUiScalePreference,
  resolveUiScale,
} = require('../main/ui/scale');

test('automatic interface scale grows on high-resolution display canvases', () => {
  assert.equal(autoUiScaleForBounds({ width: 1600, height: 900 }), 1);
  assert.equal(autoUiScaleForBounds({ width: 1920, height: 1080 }), 1.25);
  assert.equal(autoUiScaleForBounds({ width: 2560, height: 1440 }), 1.5);
  assert.equal(autoUiScaleForBounds({ width: 3840, height: 2160 }), 2);
});

test('interface scale uses the limiting dimension and accepts manual overrides', () => {
  assert.equal(autoUiScaleForBounds({ width: 3840, height: 900 }), 1);
  assert.equal(resolveUiScale('175', { width: 1280, height: 720 }), 1.75);
  assert.equal(normalizeUiScalePreference('999'), 'auto');
});

test('window scaling applies only when the resolved factor changes', () => {
  let zoomFactor = 1;
  let updates = 0;
  const window = {
    isDestroyed: () => false,
    getContentBounds: () => ({ width: 3840, height: 2160 }),
    webContents: {
      getZoomFactor: () => zoomFactor,
      setZoomFactor: (value) => { zoomFactor = value; updates += 1; },
    },
  };
  assert.equal(applyWindowUiScale(window, 'auto'), 2);
  assert.equal(applyWindowUiScale(window, 'auto'), 2);
  assert.equal(updates, 1);
});

test('a multiplier (setup in TV mode) stacks on the interface size, capped at 3x', () => {
  const { normalizeUiScaleMultiplier } = require('../main/ui/scale');
  let zoomFactor = 1;
  const window = {
    isDestroyed: () => false,
    getContentBounds: () => ({ width: 1920, height: 1080 }),
    webContents: { getZoomFactor: () => zoomFactor, setZoomFactor: (value) => { zoomFactor = value; } },
  };
  assert.equal(applyWindowUiScale(window, '100', 1.5), 1.5);
  assert.equal(applyWindowUiScale(window, '100'), 1);
  const { zoomWithMultiplier } = require('../main/ui/scale');
  // A 4K TV at 100 % Windows scaling (Auto 2x): 2 x 1.5 is capped at 3.
  assert.equal(zoomWithMultiplier(2, 1.5, 3840), 3);
  // A 4K TV at 300 % Windows scaling is a 1280-wide canvas: setup stays 1100 wide.
  assert.equal(zoomWithMultiplier(1, 1.5, 1280), 1280 / 1100);
  // Never smaller than the interface size itself.
  assert.equal(zoomWithMultiplier(1.25, 1.5, 1000), 1.25);
  assert.equal(zoomWithMultiplier(1.25, 1, 1000), 1.25);
  assert.equal(normalizeUiScaleMultiplier('1.25'), 1.25);
  assert.equal(normalizeUiScaleMultiplier(5), 1);
  assert.equal(normalizeUiScaleMultiplier(undefined), 1);
});
