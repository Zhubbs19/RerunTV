// Theme pack for the Cloud '16 skin of the cable-guide layout: palette (style.css),
// layout choice, CRT bias and sounds. See plugins.js's registerThemePack doc comment
// for the fields, and docs/design/22 §4 for the skin.

const { playTone } = window.RCBPlugins.ctx;

// Skin for the cable-guide layout (renderer/css/cable-guide.css). `ui` turns
// that layout on while this is the box theme; `guideLayout: 'cloud'` picks the
// cloud-era structure: a top tab bar for the Quick Menu, a large clock in the
// grid's corner, the focused row tinted, rounded cards.
window.RCBPlugins.registerThemePack('cloud-guide-16', {
  label: "CLOUD GUIDE '16",
  group: 'CABLE GUIDE',
  preview: { background: '#111a29', accent: '#4f83ff', secondary: '#48d17a' },
  // One line under the theme page's card (setup/theme-browser.js).
  description: 'A 2016 cloud guide: tabs along the top, posters, rounded cells and large light type.',
  ui: 'cable-guide',
  guideLayout: 'cloud',
  // An HD box: it puts out 16:9 whatever the show, so a 4:3 show is
  // pillarboxed inside it (Auto screen shape, display/mode.js).
  screenShape: '16:9',
  // A modern flat panel showing a guide drawn in the cloud: next to no CRT character.
  crtBias: { scanlines: 0.2, vignette: 0.3, grain: 0.15, flicker: 0.1, curvatureFloor: 0 },
  staticStyle: 'acquire',
  guidePreviewDefault: true,
  captionStyle: {
    background: 'rgba(11, 17, 24, .85)', color: '#ffffff',
    fontFamily: "'Barlow', 'Archivo Narrow', system-ui, sans-serif", fontSize: '1.05em', padding: '.15em .45em',
  },
  channelChangeSfx() {
    playTone({ freq: 720, endFreq: 940, duration: 85, type: 'sine', gain: 0.035 });
  },
  powerSfx(isOn) {
    playTone({ freq: isOn ? 380 : 760, endFreq: isOn ? 760 : 320, duration: 160, type: 'sine', gain: 0.035 });
  },
});
