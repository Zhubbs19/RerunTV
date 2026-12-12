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

test('sizes follow the screen\'s real pixels, not Windows display scaling', () => {
  // A 4K TV at 300 % reports 1280x720 but looks like a 4K TV at 100 %: a 1920x1080 page.
  assert.equal(resolveUiScale('auto', { width: 1280, height: 720 }, 3), 2 / 3);
  assert.equal(1280 / resolveUiScale('auto', { width: 1280, height: 720 }, 3), 1920);
  assert.equal(resolveUiScale('auto', { width: 3840, height: 2160 }, 1), 2);
  // 1080p at 150 % gets the same page as 1080p at 100 % (1536 wide).
  assert.equal(1280 / resolveUiScale('auto', { width: 1280, height: 720 }, 1.5), 1920 / resolveUiScale('auto', { width: 1920, height: 1080 }, 1));
  // A manual size is in real pixels too, and the new large steps are accepted.
  assert.equal(resolveUiScale('300', { width: 1280, height: 720 }, 3), 1);
  assert.equal(normalizeUiScalePreference('250'), '250');
  // No scale factor (or a bad one) is 100 %.
  assert.equal(resolveUiScale('auto', { width: 1920, height: 1080 }), 1.25);
  assert.equal(resolveUiScale('auto', { width: 1920, height: 1080 }, 0), 1.25);
});

test('the window zoom divides by the display\'s scale factor', () => {
  let zoomFactor = 1;
  const window = {
    isDestroyed: () => false,
    getContentBounds: () => ({ width: 1280, height: 720 }),
    webContents: { getZoomFactor: () => zoomFactor, setZoomFactor: (value) => { zoomFactor = value; } },
  };
  assert.equal(applyWindowUiScale(window, 'auto', 1, 3), 2 / 3);
  assert.equal(applyWindowUiScale(window, '100', 1, 3), 1 / 3);
});
