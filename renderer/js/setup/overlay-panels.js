// Per-channel overlay panels: logo bug, end-credits speedup, dynamic overlays and
// ticker layout. Split out of panels.js; panels.js re-exports the builders.
import { foldLogoBugCorner } from '../core/channels.js';
import { applyLogoBugPlacement, updateLogoBug } from '../playback/broadcast-fx.js';
import { S, commitInPlace } from '../core/state.js';
import { commitOwnerFields, buildDynamicOverlaysEditor, buildIconOverridesEditor, buildLogoBugProfileEditor, openLiveLogoBugEditor } from './util.js';

/**
 * Builds a channel's logo bug placement panel.
 * Per-channel override for the logo bug's placement profiles, layered over
 * the box-wide DISPLAY-tab default the same way a block's SETTINGS button
 * overrides the channel default — null means "inherit."
 * @param {object} ch The channel config (edited in place).
 * @param {HTMLElement} panelEl The panel to draw into.
 */
export function buildLogoBugPanel(ch, panelEl) {
  function render() {
    panelEl.innerHTML = '';

    const inheritLabel = document.createElement('label');
    inheritLabel.className = 'shuffle-toggle';
    const inheritCheckbox = document.createElement('input');
    inheritCheckbox.type = 'checkbox';
    inheritCheckbox.checked = ch.logoBugProfiles != null;
    inheritCheckbox.addEventListener('change', () => {
      if (inheritCheckbox.checked) {
        // Seed the override starting from the box-wide default (a plain
        // copy, not a shared reference) rather than a fresh corner — the
        // channel's placement doesn't visibly change the instant OVERRIDE is
        // checked, only once actually dragged.
        const display = S.config.display || {};
        ch.logoBugProfiles = (display.logoBugProfiles || foldLogoBugCorner(null, null)).map((p) => ({ ...p }));
      } else {
        ch.logoBugProfiles = null;
      }
      applyLogoBugPlacement(ch);
      render();
      commitOwnerFields(ch, ['logoBugProfiles']);
    });
    inheritLabel.appendChild(inheritCheckbox);
    inheritLabel.appendChild(document.createTextNode('OVERRIDE LOGO BUG FOR THIS CHANNEL'));
    panelEl.appendChild(inheritLabel);

    // Some real networks drop their corner bug during commercial/bumper
    // breaks, some keep it up through them — independent of placement
    // override above, so it works whether or not this channel overrides the
    // box-wide profile. Default off (today's "always visible" behavior).
    const hideOnBreakRow = document.createElement('div');
    hideOnBreakRow.className = 'block-row';
    const hideOnBreakLabel = document.createElement('span');
    hideOnBreakLabel.className = 'block-count';
    hideOnBreakLabel.textContent = 'LOGO BUG DURING BREAKS';
    const hideOnBreakSelect = document.createElement('select');
    hideOnBreakSelect.className = 'block-hour-select';
    [['', 'BOX DEFAULT'], ['hide', 'HIDE IT'], ['show', 'KEEP IT UP']].forEach(([value, name]) => {
      const opt = document.createElement('option');
      opt.value = value;
      opt.textContent = name;
      hideOnBreakSelect.appendChild(opt);
    });
    hideOnBreakSelect.value = ch.logoBugHidesOnBreak === true ? 'hide' : ch.logoBugHidesOnBreak === 'show' ? 'show' : '';
    hideOnBreakSelect.addEventListener('change', () => {
      if (hideOnBreakSelect.value === '') delete ch.logoBugHidesOnBreak;
      else ch.logoBugHidesOnBreak = hideOnBreakSelect.value === 'hide' ? true : 'show';
      commitOwnerFields(ch, ['logoBugHidesOnBreak']);
    });
    hideOnBreakRow.appendChild(hideOnBreakLabel);
    hideOnBreakRow.appendChild(hideOnBreakSelect);
    panelEl.appendChild(hideOnBreakRow);

    // The channel number chip under a logo: this channel can show it or hide
    // it whatever the box-wide setting says (DISPLAY › Logo bug), or inherit.
    const numberRow = document.createElement('div');
    numberRow.className = 'block-row';
    const numberLabel = document.createElement('span');
    numberLabel.className = 'block-count';
    numberLabel.textContent = 'CHANNEL NUMBER ON THE BUG';
    const numberSelect = document.createElement('select');
    numberSelect.className = 'block-hour-select';
    [['', 'BOX DEFAULT'], ['show', 'SHOW'], ['hide', 'HIDE']].forEach(([value, name]) => {
      const opt = document.createElement('option');
      opt.value = value;
      opt.textContent = name;
      numberSelect.appendChild(opt);
    });
    numberSelect.value = ch.logoBugHideNumber === true ? 'hide' : ch.logoBugHideNumber === false ? 'show' : '';
    numberSelect.addEventListener('change', () => {
      if (numberSelect.value === '') delete ch.logoBugHideNumber;
      else ch.logoBugHideNumber = numberSelect.value === 'hide';
      commitOwnerFields(ch, ['logoBugHideNumber']);
      if (ch.number === S.currentNumber) updateLogoBug(ch);
    });
    numberRow.appendChild(numberLabel);
    numberRow.appendChild(numberSelect);
    panelEl.appendChild(numberRow);

    // Seasonal icon overrides (ch.iconOverrides, channels.js) — independent
    // of the placement-override checkbox above, since the icon is always
    // per-channel to begin with (no box-wide default icon to inherit from).
    const seasonalHeading = document.createElement('div');
    seasonalHeading.className = 'panel-toggle';
    seasonalHeading.textContent = 'SEASONAL ICON OVERRIDES';
    panelEl.appendChild(seasonalHeading);
    panelEl.appendChild(buildIconOverridesEditor(
      () => ch.iconOverrides,
      (overrides) => {
        ch.iconOverrides = overrides;
        commitInPlace({ type: 'channel.set', channel: ch.number, field: 'iconOverrides', value: overrides }, { coalesce: `ch:${ch.number}:iconOverrides` });
        applyLogoBugPlacement(ch);
      },
    ));

    if (ch.logoBugProfiles == null) {
      const hint = document.createElement('div');
      hint.className = 'titles-empty';
      hint.textContent = 'Uses the box-wide logo settings (Guide & theme)';
      panelEl.appendChild(hint);
      return;
    }

    panelEl.appendChild(buildLogoBugProfileEditor(
      () => ch.logoBugProfiles,
      (profiles) => {
        ch.logoBugProfiles = profiles;
        commitInPlace({ type: 'channel.set', channel: ch.number, field: 'logoBugProfiles', value: profiles }, { coalesce: `ch:${ch.number}:logoBugProfiles` });
      },
      () => applyLogoBugPlacement(ch),
      ch,
    ));
  }

  render();
}

/**
 * Builds a channel's dynamic overlays panel.
 * Per-channel override for dynamic-overlay rules, same inherit/override
 * convention as buildLogoBugPanel above — null means "use the box-wide
 * DISPLAY-tab default list."
 * @param {object} ch The channel config (edited in place).
 * @param {HTMLElement} panelEl The panel to draw into.
 */
export function buildDynamicOverlaysPanel(ch, panelEl) {
  function render() {
    panelEl.innerHTML = '';

    const inheritLabel = document.createElement('label');
    inheritLabel.className = 'shuffle-toggle';
    const inheritCheckbox = document.createElement('input');
    inheritCheckbox.type = 'checkbox';
    inheritCheckbox.checked = ch.dynamicOverlays != null;
    inheritCheckbox.addEventListener('change', () => {
      if (inheritCheckbox.checked) {
        // Seed from the box-wide default (a plain copy) so the channel's
        // effective rules don't silently change the instant OVERRIDE is
        // checked — same reasoning as buildLogoBugPanel above.
        ch.dynamicOverlays = ((S.config.display && S.config.display.dynamicOverlays) || []).map((r) => ({ ...r }));
      } else {
        ch.dynamicOverlays = null;
      }
      render();
      commitOwnerFields(ch, ['dynamicOverlays']);
    });
    inheritLabel.appendChild(inheritCheckbox);
    inheritLabel.appendChild(document.createTextNode('Override dynamic overlays for this channel'));
    panelEl.appendChild(inheritLabel);

    if (ch.dynamicOverlays == null) {
      const hint = document.createElement('div');
      hint.className = 'titles-empty';
      hint.textContent = 'Uses the box-wide dynamic overlays (Guide & theme)';
      panelEl.appendChild(hint);
      return;
    }

    panelEl.appendChild(buildDynamicOverlaysEditor(
      () => ch.dynamicOverlays,
      (rules) => {
        ch.dynamicOverlays = rules;
        commitInPlace({ type: 'channel.set', channel: ch.number, field: 'dynamicOverlays', value: rules }, { coalesce: `ch:${ch.number}:dynamicOverlays` });
      },
      ch,
    ));
  }

  render();
}

/**
 * Builds a channel's ticker placement and content panel.
 * Per-channel override for the ticker plugin's on-screen placement AND its
 * content (enabled/text/speed) — two independent inherit/override toggles,
 * same convention as buildLogoBugPanel/buildDynamicOverlaysPanel above:
 * null means "use the box-wide default." Placement
 * (ch.tickerLayout, null = inherit S.config.display.overlayLayouts
 * ['ticker-bar']) reuses the same live drag/resize editor every other HUD
 * overlay is edited with — openLiveLogoBugEditor's perChannelOverlay option
 * points its 'ticker-bar' target at ch.tickerLayout instead of the box-wide
 * list while this editor session is open. Content
 * (ch.tickerContent, null = inherit S.config.ticker) is edited inline here —
 * same enabled/text/speed fields as plugins/ticker/settings.js's box-wide
 * PLUGINS-tab panel, just scoped to this channel.
 * @param {object} ch The channel config (edited in place).
 * @param {HTMLElement} panelEl The panel to draw into.
 */
export function buildTickerLayoutPanel(ch, panelEl) {
  function render() {
    panelEl.innerHTML = '';

    // ---------- Placement ----------
    const placementInheritLabel = document.createElement('label');
    placementInheritLabel.className = 'shuffle-toggle';
    const placementInheritCheckbox = document.createElement('input');
    placementInheritCheckbox.type = 'checkbox';
    placementInheritCheckbox.checked = ch.tickerLayout != null;
    placementInheritCheckbox.addEventListener('change', () => {
      if (placementInheritCheckbox.checked) {
        // Seed from the box-wide default (a plain copy) so the channel's
        // effective placement doesn't silently change the instant OVERRIDE
        // is checked — same reasoning as buildLogoBugPanel above.
        const boxWide = (S.config.display && S.config.display.overlayLayouts && S.config.display.overlayLayouts['ticker-bar']) || [];
        ch.tickerLayout = boxWide.map((p) => ({ ...p }));
      } else {
        ch.tickerLayout = null;
      }
      render();
      commitOwnerFields(ch, ['tickerLayout']);
    });
    placementInheritLabel.appendChild(placementInheritCheckbox);
    placementInheritLabel.appendChild(document.createTextNode('Override ticker placement for this channel'));
    panelEl.appendChild(placementInheritLabel);

    if (ch.tickerLayout == null) {
      const hint = document.createElement('div');
      hint.className = 'titles-empty';
      hint.textContent = 'Uses the box-wide ticker placement (Guide & theme)';
      panelEl.appendChild(hint);
    } else {
      const explanation = document.createElement('p');
      explanation.className = 'panel-status logobug-live-description';
      explanation.textContent = `Edit the ticker bar on channel ${ch.number}. Each aspect and resolution combination keeps its own placement.`;
      const liveBtn = document.createElement('button');
      liveBtn.type = 'button';
      liveBtn.className = 'btn btn-primary logobug-live-open';
      liveBtn.textContent = `TUNE TO CHANNEL ${ch.number} & EDIT`;
      liveBtn.addEventListener('click', () => openLiveLogoBugEditor({
        getProfiles: () => ch.tickerLayout,
        setProfiles: (profiles) => {
          ch.tickerLayout = profiles;
          commitInPlace({ type: 'channel.set', channel: ch.number, field: 'tickerLayout', value: profiles }, { coalesce: `ch:${ch.number}:tickerLayout` });
        },
        perChannelOverlay: {
          targetId: 'ticker-bar',
          getProfiles: () => ch.tickerLayout,
          setProfiles: (profiles) => {
          ch.tickerLayout = profiles;
          commitInPlace({ type: 'channel.set', channel: ch.number, field: 'tickerLayout', value: profiles }, { coalesce: `ch:${ch.number}:tickerLayout` });
        },
        },
        channelNumber: ch.number,
      }));
      panelEl.append(explanation, liveBtn);
    }

    const divider = document.createElement('hr');
    divider.className = 'panel-divider';
    panelEl.appendChild(divider);

    // ---------- Content ----------
    const contentInheritLabel = document.createElement('label');
    contentInheritLabel.className = 'shuffle-toggle';
    const contentInheritCheckbox = document.createElement('input');
    contentInheritCheckbox.type = 'checkbox';
    contentInheritCheckbox.checked = ch.tickerContent != null;
    contentInheritCheckbox.addEventListener('change', () => {
      if (contentInheritCheckbox.checked) {
        const boxWide = S.config.ticker || { enabled: false, text: '', speed: 30 };
        ch.tickerContent = { ...boxWide };
      } else {
        ch.tickerContent = null;
      }
      window.applyTickerState?.();
      render();
      commitOwnerFields(ch, ['tickerContent']);
    });
    contentInheritLabel.appendChild(contentInheritCheckbox);
    contentInheritLabel.appendChild(document.createTextNode('Override ticker text/speed for this channel'));
    panelEl.appendChild(contentInheritLabel);

    if (ch.tickerContent == null) {
      const hint = document.createElement('div');
      hint.className = 'titles-empty';
      hint.textContent = 'Uses the box-wide ticker text/speed (Plug-ins tab)';
      panelEl.appendChild(hint);
      return;
    }

    const contentBody = document.createElement('div');
    contentBody.className = 'panel-body';
    const enabledLabel = document.createElement('label');
    enabledLabel.className = 'panel-toggle';
    const enabledEl = document.createElement('input');
    enabledEl.type = 'checkbox';
    enabledEl.checked = !!ch.tickerContent.enabled;
    enabledLabel.append(enabledEl, document.createTextNode('TEXT TICKER'));
    const textEl = document.createElement('textarea');
    textEl.className = 'pubaccess-slide-input';
    textEl.rows = 2;
    textEl.placeholder = 'Scrolling ticker text…';
    textEl.value = ch.tickerContent.text || '';
    const speedRow = document.createElement('div');
    speedRow.className = 'panel-interval';
    const speedEl = document.createElement('input');
    speedEl.type = 'number';
    speedEl.min = '5';
    speedEl.max = '120';
    speedEl.value = ch.tickerContent.speed || 30;
    speedRow.append('SPEED ', speedEl, ' SEC/LOOP (LOWER = FASTER)');
    contentBody.append(enabledLabel, textEl, speedRow);
    panelEl.appendChild(contentBody);

    enabledEl.addEventListener('change', () => {
      ch.tickerContent.enabled = enabledEl.checked;
      window.applyTickerState?.();
      commitOwnerFields(ch, ['tickerContent']);
    });
    textEl.addEventListener('input', () => {
      ch.tickerContent.text = textEl.value;
      window.applyTickerState?.();
      commitOwnerFields(ch, ['tickerContent'], { coalesce: `ch:${ch.number}:ticker-text` });
    });
    speedEl.addEventListener('change', () => {
      ch.tickerContent.speed = Math.min(120, Math.max(5, parseInt(speedEl.value, 10) || 30)); speedEl.value = ch.tickerContent.speed;
      window.applyTickerState?.();
      commitOwnerFields(ch, ['tickerContent']);
    });
  }

  render();
}
