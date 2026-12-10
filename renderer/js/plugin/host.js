// Renderer-side plugin loading — the other half of main-plugins.js.
//
// At boot (see loadPlugins(), called once from app.js's init()):
//   1. Fetch the manifest list from the main process (window.api.pluginsList).
//   2. For each enabled plugin with a `style`, inject a <link> that loads it
//      from app://plugins/<dir>/<style> in Electron or /plugins/<dir>/<style>
//      in the LAN viewer (see main-protocol.js/main-viewer-server.js).
//   3. For each enabled plugin with a `renderer` entry, dynamic-import it as
//      an ES module from the same plugin asset origin. The module runs
//      with the RCBPlugins API already on `window` (set up before any
//      import), so it can call registerChannelType() etc. at top level.
//
// A plugin channel registered via registerChannelType participates in the
// existing virtual-channel system (see virtual.js) — it gets a channel
// number and shows up in the guide. definition shape:
//   { number, label, nowText, badge: {bg, label},
//     render(container, ctx),  // called every time the box tunes to `number`
//     stop(ctx),                // called when tuning away — clear timers etc.
//     onOk(ctx),                 // optional — called when Enter/Space is
//                                 // pressed while this channel is tuned in
//                                 // (see app.js's keydown handler), for a
//                                 // channel with a remote-triggerable
//                                 // action — same OK-button gesture a
//                                 // remote sends
//     onKey(key, ctx),           // optional — called for every keydown
//                                 // while this channel is tuned in, before
//                                 // any of app.js's own key handling (e.g.
//                                 // for a channel with its own arrow-key
//                                 // navigation). Return true to mark the
//                                 // key as handled (app.js's handler
//                                 // returns immediately after), false/
//                                 // undefined to let normal key handling
//                                 // continue. Be sparing: a `true` return
//                                 // swallows the key outright, so claiming
//                                 // ArrowUp/ArrowDown takes away CHANGE
//                                 // CHANNEL and strands the viewer on your
//                                 // channel. Claim only keys you handle.
//     supportsTimeMachine,       // optional — set true when what this
//                                 // channel plays is a pure function of a
//                                 // timestamp (i.e. it reads ctx.viewNow()
//                                 // rather than keeping its own playback
//                                 // log). Core then allows the time machine
//                                 // here instead of refusing it outright,
//                                 // and scrubbing works because your own
//                                 // render/tick re-derives from the shifted
//                                 // clock like everything else.
//     timeMachineNowText(nowMs, ctx), // optional companion to the flag —
//                                 // what the VCR on-screen display should
//                                 // name as playing at the scrubbed
//                                 // instant. Core cannot work that out for
//                                 // a plugin channel, so without this the
//                                 // OSD's programme line is blank.
//     enabled(ctx) }             // optional — gates whether this channel
//                                 // shows up in the channel list at all
//                                 // (beyond just "is the plugin installed"),
//                                 // for a channel with its own independent
//                                 // on/off toggle on top of that (see
//                                 // virtualChannelNumbers, virtual.js).
//                                 // Omit for "always available whenever the
//                                 // plugin's enabled," which is what most
//                                 // channels want.
// ctx is window.RCBPlugins.ctx (see installGlobalApi() below) — the same
// app state/clock/video-element access the built-in virtual channels use, so
// a plugin channel can read the live config, the box's (possibly
// time-machine-shifted) current time, and even drive the shared <video>
// element if it wants real playback. Also available synchronously at
// window.RCBPlugins.ctx from a plugin's own top-level code (e.g. an IPC
// listener registered outside render()).
import { PRIMARY_THEME_IDS, isSelectableTheme } from '../display/theme-ids.js';
import { getAudioCtx, playNoiseBurst, playTone } from '../core/audio.js';
import { addFilesToChannel, addInterstitialPoolEntry, buildChannelBadge, getChannel, sortedChannels } from '../core/channels.js';
import { getChannelSchedule } from '../core/schedule.js';
import { nextBreakBoundary, resolveBreakAt } from '../core/interstitials.js';
import { mapFitAir } from '../core/fit.js';

/**
 * Maps seconds into a schedule row's air time to seconds into its video. A row's file can be a
 * planned or fitted copy whose duration is its air time (breaks included, core/fit.js): seconds
 * into that air time are not seconds into the video. This maps one to the other for a plugin that
 * seeks.
 * @param {?object} file The schedule row's file.
 * @param {number} airSeconds Seconds into the file's air time.
 * @returns {number} Seconds into the video file.
 */
function videoSecondsAt(file, airSeconds) {
  const s = Math.max(0, Number(airSeconds) || 0);
  return file && file.fit ? mapFitAir(file.fit, s).contentS : s;
}
import { alertDialog } from '../setup/dialogs.js';
import { MONTHS, S, WEEKDAYS, commitConfigPatch, commitInPlace, dispatch, saveConfigDebounced, viewNow } from '../core/state.js';
import { registerEra } from '../display/eras.js';
import { registerTemplate } from '../library/channel-builder.js';
import { pluginCommandType, registerPluginCommand } from '../core/commands.js';
import { escapeHtml, formatClock, formatDuration, formatSlotLabel, getDisplayTitle } from '../core/util.js';
import { player } from '../core/dom.js';
import { PLUGIN_CHANNEL_ACTIONS, keyForAction } from '../remote/input.js';
import { usageMode } from '../tv/usage-mode.js';
import {
  applyPluginSettingsSchema, normalizePluginSettingsSchema, normalizeSettingsFields, redactPluginSettings, validatePluginSettings,
} from './settings-schema.js';
import { Badge, Button, Chip, EmptyState, IconButton } from '../ui/button.js';
import { ColorPick, NumberStepper, Segmented, Select, Slider, Toggle } from '../ui/controls.js';
import { Dialog } from '../ui/dialog.js';
import { Field, SettingRow } from '../ui/field.js';
import { FocusScope, SpatialFocus } from '../ui/focus.js';
import { ListDetail } from '../ui/list-detail.js';
import { Menu, MenuButton } from '../ui/menu.js';
import { Tabs } from '../ui/tabs.js';
import { Toast } from '../ui/toast.js';
import * as titleMatch from '../library/title-match.js';
import { registerDetailsSource, registerTextReader } from '../library/details-sources.js';

// Plugin registries: each maps a plugin (or theme, provider or hook event) id to what it registered.
const channelTypeRegistry = new Map();
const settingsPanelRegistry = new Map();
const settingsSectionRegistry = new Map();
const settingsSearchRegistry = new Map();
// id -> { name, description } for every installed plugin, enabled or not,
// so the setup search can find a plugin without listing plugins again.
const installedPluginSummaries = new Map();
const settingsSchemaRegistry = new Map();
const mediaSourcePickerRegistry = new Map();
const themePackRegistry = new Map();
const interruptRegistry = new Map();
const tuneGateRegistry = new Map();
const overlayAudioRegistry = new Map();
const titleRowActionRegistry = new Map();
const coreHookRegistry = new Map(); // event name -> Set<fn>
const rendererServiceRegistry = new Map();
let loadErrors = []; // [{id, name, error}] — surfaced once via a themed alert, not per-plugin

/**
 * Registers a plugin channel type (see the definition shape in the file header).
 * @param {string} id The plugin's channel type id.
 * @param {object} definition The channel definition; `render` and an integer `number` are required.
 * @throws {Error} When the id or a required definition field is missing.
 */
export function registerChannelType(id, definition) {
  if (!id || typeof id !== 'string') throw new Error('registerChannelType: id must be a non-empty string');
  if (!definition || typeof definition.render !== 'function') {
    throw new Error(`registerChannelType("${id}"): definition.render(container, ctx) is required`);
  }
  if (!Number.isInteger(definition.number)) {
    throw new Error(`registerChannelType("${id}"): definition.number (an integer channel number) is required`);
  }
  channelTypeRegistry.set(id, definition);
}

/**
 * Looks up a registered plugin channel type.
 * @param {string} id The channel type id.
 * @returns {?object} Its definition, or null.
 */
export function getPluginChannelType(id) {
  return channelTypeRegistry.get(id) || null;
}

/**
 * Lists every registered plugin channel type id.
 * @returns {string[]} The ids.
 */
export function pluginChannelTypeIds() {
  return Array.from(channelTypeRegistry.keys());
}

/**
 * Renderer-local counterpart to main-process registerService/callService.
 * This keeps plugin-to-plugin UI collaboration behind a generic named
 * contract instead of encouraging plugins to attach one-off globals.
 * @param {string} id Service name.
 * @param {object} service The service object other plugins will receive.
 * @throws {Error} When the id or service is invalid.
 */
export function registerRendererService(id, service) {
  if (!id || typeof id !== 'string') throw new Error('registerRendererService: id must be a non-empty string');
  if (!service || typeof service !== 'object') throw new Error(`registerRendererService("${id}"): service must be an object`);
  rendererServiceRegistry.set(id, service);
}

/**
 * Looks up a renderer service registered by another plugin.
 * @param {string} id Service name.
 * @returns {?object} The service, or null.
 */
export function getRendererService(id) {
  return rendererServiceRegistry.get(id) || null;
}

/**
 * A plugin channel's authored `number`/`label` are just defaults — the
 * Channel Setup screen's PLUGIN CHANNELS section (setup-channels.js) lets a
 * user rename/renumber one the same way a real channel row does, without
 * touching the plugin's own code or its dedicated PLUGINS-tab settings.
 * Stored in the same generic per-plugin namespace as channelDisplay above,
 * so it survives config export/import and undo/redo like everything else
 * that flows through updatePluginSettings.
 * @param {string} id The plugin channel type id.
 * @param {?object} [definition] Its definition; looked up when omitted.
 * @returns {object} `{ name, number }` in effect for the channel.
 */
export function getPluginChannelOverride(id, definition = getPluginChannelType(id)) {
  const stored = getPluginSettings(id).channelOverride;
  const hasStored = stored && typeof stored === 'object' && !Array.isArray(stored);
  const hasName = hasStored && typeof stored.name === 'string' && stored.name.trim();
  const hasNumber = hasStored && Number.isInteger(stored.number);
  return {
    name: hasName ? stored.name.trim() : ((definition && definition.label) || id),
    number: hasNumber ? stored.number : ((definition && definition.number) || 0),
  };
}

/**
 * Merges a patch into a plugin channel's stored name/number override and saves it.
 * @param {string} id The plugin channel type id.
 * @param {object} patch Fields to set, `name` and/or `number`.
 * @returns {object} The plugin's updated settings.
 */
export function updatePluginChannelOverride(id, patch) {
  const previous = getPluginSettings(id);
  const channelOverride = previous.channelOverride && typeof previous.channelOverride === 'object' && !Array.isArray(previous.channelOverride)
    ? previous.channelOverride
    : {};
  return updatePluginSettings(id, { channelOverride: { ...channelOverride, ...patch } });
}

/**
 * The channel number actually in effect for a registered channel-type plugin
 * right now — its own definition.number, unless the user has overridden it
 * via getPluginChannelOverride above. Every place that needs to know "what
 * number does this plugin currently live at" (virtual.js's guide/tune-in
 * logic, display-mode.js's per-channel override lookup) goes through this
 * single function rather than reading definition.number directly, so an
 * override takes effect everywhere consistently.
 * @param {number} number A channel number.
 * @returns {?object} `{ id, definition }` of the plugin channel at that number, or null.
 */
export function getPluginChannelEntryForNumber(number) {
  for (const [id, definition] of channelTypeRegistry) {
    if (getPluginChannelOverride(id, definition).number === number) return { id, definition };
  }
  return null;
}

/**
 * Generic persisted settings owned by the plugin platform. Plugin-specific
 * legacy config can keep living where it already does; shared/type-provided
 * settings use this namespace so core never needs to know a plugin's private
 * config shape. Reads are non-mutating, while writes always use the renderer's
 * normal save funnel so configGeneration and undo/redo stay correct.
 * @param {string} id The plugin id.
 * @returns {object} The plugin's stored settings, or an empty object.
 */
export function getPluginSettings(id) {
  const root = S.config && S.config.pluginSettings;
  const settings = root && Object.prototype.hasOwnProperty.call(root, id) ? root[id] : null;
  return settings && typeof settings === 'object' && !Array.isArray(settings) ? settings : {};
}

/**
 * Shallow-merges a patch into a plugin's settings, validates it against the plugin's schema and records it as an undoable command.
 * @param {string} id The plugin id.
 * @param {object} patch Top-level fields to set.
 * @returns {object} The plugin's updated settings.
 * @throws {Error} When the id or patch is invalid or the result fails validation.
 */
export function updatePluginSettings(id, patch) {
  if (!id || typeof id !== 'string') throw new Error('updatePluginSettings: id must be a non-empty string');
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) {
    throw new Error(`updatePluginSettings("${id}"): patch must be an object`);
  }
  if (!S.config.pluginSettings || typeof S.config.pluginSettings !== 'object' || Array.isArray(S.config.pluginSettings)) {
    S.config.pluginSettings = {};
  }
  const previous = getPluginSettings(id);
  const next = { ...previous, ...patch };
  validatePluginSettings(id, next, settingsSchemaRegistry.get(id));
  Object.defineProperty(S.config.pluginSettings, id, {
    value: next, enumerable: true, configurable: true, writable: true,
  });
  commitInPlace({ type: 'plugin.setSettings', id, settings: next });
  return S.config.pluginSettings[id];
}

// ---------- First-party plugins that predate pluginSettings ----------
// A few bundled plugins keep their settings in an older top-level section
// (config.breakingNews, config.closedCaptions, config.network.companionEnabled)
// that other code, main-process code included, already reads. Moving that
// storage needs a migration, so for now these plugins edit it through here
// rather than assigning to ctx.S.config themselves: only the section a plugin
// owns is reachable (the table below, not a name the plugin supplies freely), and
// the edit is recorded as one labelled step in the undo history.
const LEGACY_CONFIG_OWNERS = {
  'breaking-news': { section: 'breakingNews' },
  'closed-captions': { section: 'closedCaptions' },
  'companion-app': { section: 'network', fields: ['companionEnabled'] },
};

/**
 * Looks up which legacy config section a first-party plugin owns.
 * @param {string} id The plugin id.
 * @param {string} where Calling function name, for the error message.
 * @returns {object} `{ section, fields? }` from `LEGACY_CONFIG_OWNERS`.
 * @throws {Error} When the plugin owns no legacy section.
 */
function legacyOwner(id, where) {
  const owner = LEGACY_CONFIG_OWNERS[id];
  if (!owner) throw new Error(`ctx.settings.${where}: "${id}" has no legacy config section`);
  return owner;
}

/**
 * The plugin's section object, created (empty or from `defaults`) when missing.
 * Seeding defaults is not an edit, so nothing is saved here.
 * @param {string} id The plugin id.
 * @param {object} [defaults={}] Values to seed a missing section with.
 * @returns {object} The live section object in `S.config`.
 * @throws {Error} When the plugin owns no legacy section.
 */
export function ensureLegacyConfig(id, defaults = {}) {
  const { section } = legacyOwner(id, 'ensureLegacyConfig');
  if (!S.config[section] || typeof S.config[section] !== 'object' || Array.isArray(S.config[section])) {
    S.config[section] = { ...defaults };
  }
  return S.config[section];
}

/**
 * Applies `patch` (a value of undefined removes the key) to the plugin's legacy
 * section as a single labelled, undoable change.
 * @param {string} id The plugin id.
 * @param {object} patch Fields to set; undefined removes a key.
 * @param {object} [opts] Save options.
 * @param {string} [opts.label] Undo history label.
 * @param {number} [opts.delay] Save debounce delay.
 * @returns {object} The live section object.
 * @throws {Error} When the patch is invalid or touches a field the plugin does not own.
 */
export function updateLegacyConfig(id, patch, opts = {}) {
  const owner = legacyOwner(id, 'updateLegacyConfig');
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) throw new Error(`updateLegacyConfig("${id}"): patch must be an object`);
  const keys = Object.keys(patch);
  if (owner.fields) {
    const stray = keys.find((key) => !owner.fields.includes(key));
    if (stray) throw new Error(`updateLegacyConfig("${id}"): "${stray}" isn't a field this plugin owns`);
  }
  if (keys.some((key) => key === '__proto__' || key === 'constructor' || key === 'prototype')) {
    throw new Error(`updateLegacyConfig("${id}"): invalid key`);
  }
  const target = ensureLegacyConfig(id);
  keys.forEach((key) => { if (patch[key] === undefined) delete target[key]; else target[key] = patch[key]; });
  commitConfigPatch(opts.label || `Change ${id} settings`, { delay: opts.delay });
  return target;
}

// ---------- A plugin's own commands (docs/design/05 §3) ----------
// Before this, a plugin's settings edits went through ctx.saveConfigDebounced
// and landed in undo history as an anonymous structural patch — "Edit", with no
// way for the plugin to say what the step was. A registered command names it,
// undoes precisely, and is recorded exactly the way core's own commands are.
//
// The plugin states its own id, as it already does for registerChannelType and
// registerPluginSettings. That is deliberately not where the safety lives: a
// renderer plugin shares this page, so it could always claim a different name.
// What actually confines it is the SCOPE — registerPluginCommand (commands.js)
// hands a plugin's apply/validate/describe that plugin's settings object and
// nothing else, so there is no route from a plugin command to the channel
// lineup, to box settings, or to another plugin's settings. Not a rule it is
// asked to follow; a thing it is never handed.
export const pluginCommands = {
  // register(id, name, { validate, apply, describe, touches }) -> the full
  // `plugin:<id>.<name>` type. apply(settings, cmd) mutates that settings
  // object in place and returns the inverse as { name, ...payload } objects,
  // in the plugin's own vocabulary.
  register(id, name, definition) {
    requirePluginId('commands.register', id);
    return registerPluginCommand(id, name, definition);
  },
  // dispatch(id, name, payload, opts) — applies it and records one undo step,
  // exactly as a core edit does. opts takes label/coalesce/skipUndo/delay.
  dispatch(id, name, payload = {}, opts = {}) {
    requirePluginId('commands.dispatch', id);
    return dispatch({ type: pluginCommandType(id, name), ...payload }, opts);
  },
  // The type string, for a plugin batching several of its own commands into
  // one undo step through ctx.core.dispatch.
  type(id, name) {
    requirePluginId('commands.type', id);
    return pluginCommandType(id, name);
  },
};

/**
 * Checks that a plugin passed its id to a `ctx.commands` call.
 * @param {string} where The `ctx` method name, for the error message.
 * @param {string} id The plugin id.
 * @throws {Error} When the id is missing.
 */
function requirePluginId(where, id) {
  if (!id || typeof id !== 'string') throw new Error(`ctx.${where}: a plugin id is required`);
}

/**
 * A plugin's settings with its schema's sensitive values redacted.
 * @param {string} id The plugin id.
 * @returns {object} The redacted copy.
 */
export function getRedactedPluginSettings(id) {
  return redactPluginSettings(getPluginSettings(id), settingsSchemaRegistry.get(id));
}

/**
 * Definition fields remain a compatibility/default fallback for plugins
 * written before core-owned channel settings existed. Once a user chooses a
 * value in the generated panel, even an explicit null (INHERIT) wins over the
 * old definition value and is persisted in the generic namespace.
 * @param {string} id The plugin channel type id.
 * @param {?object} [definition] Its definition; looked up when omitted.
 * @returns {object} `{ resolutionOverride, displayAspectOverride }`.
 */
export function getPluginChannelDisplaySettings(id, definition = getPluginChannelType(id)) {
  const stored = getPluginSettings(id).channelDisplay;
  const hasStored = stored && typeof stored === 'object' && !Array.isArray(stored);
  const hasResolution = hasStored && Object.prototype.hasOwnProperty.call(stored, 'resolutionOverride');
  const hasAspect = hasStored && Object.prototype.hasOwnProperty.call(stored, 'displayAspectOverride');
  return {
    resolutionOverride: hasResolution ? stored.resolutionOverride : ((definition && definition.resolutionOverride) || null),
    displayAspectOverride: hasAspect ? stored.displayAspectOverride : ((definition && definition.displayAspectOverride) || null),
  };
}

/**
 * Merges a patch into a plugin channel's stored display settings and saves it.
 * @param {string} id The plugin channel type id.
 * @param {object} patch Fields to set, `resolutionOverride` and/or `displayAspectOverride`.
 * @returns {object} The plugin's updated settings.
 */
export function updatePluginChannelDisplaySettings(id, patch) {
  const previous = getPluginSettings(id);
  const channelDisplay = previous.channelDisplay && typeof previous.channelDisplay === 'object' && !Array.isArray(previous.channelDisplay)
    ? previous.channelDisplay
    : {};
  return updatePluginSettings(id, { channelDisplay: { ...channelDisplay, ...patch } });
}

/**
 * A plugin that wants its own settings UI (a toggle, a path field, whatever)
 * registers one of these instead of the app hardcoding a panel for it in
 * index.html — mirrors registerChannelType's shape. render(container, ctx)
 * is called every time the plugin's own SETTINGS toggle (in its PLUGINS tab
 * row — see setup-plugins.js's renderPluginsList) is expanded, same
 * "rebuild from scratch each time" contract as a channel type's render() —
 * so it should clear/rebuild `container`'s contents each call rather than
 * assuming it's empty only the first time.
 * @param {string} id The plugin id.
 * @param {object} definition `{ render(container, ctx) }`.
 * @throws {Error} When the id or `render` is missing.
 */
export function registerSettingsPanel(id, definition) {
  if (!id || typeof id !== 'string') throw new Error('registerSettingsPanel: id must be a non-empty string');
  if (!definition || typeof definition.render !== 'function') {
    throw new Error(`registerSettingsPanel("${id}"): definition.render(container, ctx) is required`);
  }
  settingsPanelRegistry.set(id, definition);
}

/**
 * Looks up a plugin's legacy single settings panel.
 * @param {string} id The plugin id.
 * @returns {?object} The panel definition, or null.
 */
export function getPluginSettingsPanel(id) {
  return settingsPanelRegistry.get(id) || null;
}

/**
 * New composable settings API. Type-provided sections are assembled by core;
 * plugins contribute only their own sections. registerSettingsPanel above is
 * intentionally retained as a legacy single-section contract.
 * Applies the definition's schema (migrations and defaults) to stored settings before recording its sections; can be called more than once per plugin.
 * @param {string} id The plugin id.
 * @param {object} definition `{ sections, schemaVersion?, defaults?, validate?, sensitivePaths?, migrations? }`.
 * @throws {Error} When the definition, a section or its schema is malformed.
 */
export function registerPluginSettings(id, definition) {
  if (!id || typeof id !== 'string') throw new Error('registerPluginSettings: id must be a non-empty string');
  if (!definition || !Array.isArray(definition.sections) || !definition.sections.length) {
    throw new Error(`registerPluginSettings("${id}"): definition.sections must be a non-empty array`);
  }
  const schema = normalizePluginSettingsSchema(id, definition);
  if (schema) {
    const metaRoot = S.config.pluginSettingsMeta && typeof S.config.pluginSettingsMeta === 'object' && !Array.isArray(S.config.pluginSettingsMeta)
      ? S.config.pluginSettingsMeta
      : {};
    const storedMeta = metaRoot[id] && typeof metaRoot[id] === 'object' ? metaRoot[id] : {};
    const applied = applyPluginSettingsSchema(id, getPluginSettings(id), storedMeta.schemaVersion, schema);
    settingsSchemaRegistry.set(id, schema);
    if (applied.changed) {
      if (!S.config.pluginSettings || typeof S.config.pluginSettings !== 'object' || Array.isArray(S.config.pluginSettings)) S.config.pluginSettings = {};
      S.config.pluginSettings[id] = applied.settings;
      S.config.pluginSettingsMeta = metaRoot;
      metaRoot[id] = { schemaVersion: applied.version };
      commitInPlace([
        { type: 'plugin.setSettings', id, settings: applied.settings },
        { type: 'settings.set', path: ['pluginSettingsMeta'], value: metaRoot },
      ], { skipUndo: true, delay: 0 });
    }
  }
  const existing = settingsSectionRegistry.get(id) || [];
  const seen = new Set(existing.map((section) => section.id));
  const allowedLayouts = new Set(['stack', 'two-column', 'wide']);
  const sections = definition.sections.map((section) => {
    if (!section || !section.id || typeof section.id !== 'string') {
      throw new Error(`registerPluginSettings("${id}"): every section needs a string id`);
    }
    if (seen.has(section.id)) throw new Error(`registerPluginSettings("${id}"): duplicate section id "${section.id}"`);
    // A section either draws itself (render) or lists fields core builds from
    // the component kit (docs/design/04 §5).
    const fields = section.fields != null ? normalizeSettingsFields(id, section.id, section.fields) : null;
    if (!fields && typeof section.render !== 'function') {
      throw new Error(`registerPluginSettings("${id}", "${section.id}"): render(container, ctx) or fields is required`);
    }
    const layout = section.layout || 'stack';
    if (!allowedLayouts.has(layout)) {
      throw new Error(`registerPluginSettings("${id}", "${section.id}"): layout must be stack, two-column, or wide`);
    }
    seen.add(section.id);
    return { id: section.id, label: section.label || '', layout, render: typeof section.render === 'function' ? section.render : null, fields };
  });
  settingsSectionRegistry.set(id, [...existing, ...sections]);
}

/**
 * Setup search entries for settings a plugin draws itself (docs/design/03 §6).
 * Each is { label, keywords?, section? }: label is what the user reads,
 * keywords are extra words to match, section is a registerPluginSettings
 * section id to scroll to. Replaces the plugin's earlier entries.
 * @param {string} id The plugin id.
 * @param {Array<object>} entries The search entries.
 * @throws {Error} When the id or an entry is invalid.
 */
export function registerSettingsSearchEntries(id, entries) {
  if (!id || typeof id !== 'string') throw new Error('registerSettingsSearchEntries: id must be a non-empty string');
  if (!Array.isArray(entries)) throw new Error(`registerSettingsSearchEntries("${id}"): entries must be an array`);
  const clean = entries.map((entry, index) => {
    if (!entry || typeof entry.label !== 'string' || !entry.label.trim()) {
      throw new Error(`registerSettingsSearchEntries("${id}"): entry ${index} needs a label`);
    }
    return {
      label: entry.label.trim(),
      keywords: typeof entry.keywords === 'string' ? entry.keywords : '',
      section: typeof entry.section === 'string' ? entry.section : null,
    };
  });
  settingsSearchRegistry.set(id, clean);
}

/**
 * Everything the setup search knows about plugins: one entry per installed
 * plugin (its name and description, plus its section labels) and the
 * entries plugins registered for individual settings.
 * @returns {Array<object>} Search results with `pluginId`, `pluginName`, `kind`, `label`, `section`, `preview` and `haystack`.
 */
export function getPluginSearchEntries() {
  const results = [];
  installedPluginSummaries.forEach((summary, id) => {
    const sectionLabels = (settingsSectionRegistry.get(id) || []).map((section) => section.label).filter(Boolean);
    results.push({
      pluginId: id, pluginName: summary.name, kind: 'plugin', label: summary.name, section: null,
      preview: summary.description || '',
      haystack: [summary.name, id, summary.description, ...sectionLabels].filter(Boolean).join(' ').toLowerCase(),
    });
    // Declarative fields are searchable without the plugin naming them.
    (settingsSectionRegistry.get(id) || []).forEach((section) => (section.fields || []).forEach((field) => {
      results.push({
        pluginId: id, pluginName: summary.name, kind: 'setting', label: field.label, section: section.id,
        preview: summary.name,
        haystack: [field.label, field.help, field.synonyms, summary.name].filter(Boolean).join(' ').toLowerCase(),
      });
    }));
    (settingsSearchRegistry.get(id) || []).forEach((entry) => {
      results.push({
        pluginId: id, pluginName: summary.name, kind: 'setting', label: entry.label, section: entry.section,
        preview: summary.name,
        haystack: [entry.label, entry.keywords, summary.name].filter(Boolean).join(' ').toLowerCase(),
      });
    });
  });
  return results;
}

/**
 * A plugin's registered settings sections, with its legacy panel appended as a last section when it has one.
 * @param {string} id The plugin id.
 * @returns {Array<object>} The sections.
 */
export function getPluginSettingsSections(id) {
  const sections = settingsSectionRegistry.get(id) || [];
  const legacy = getPluginSettingsPanel(id);
  return legacy ? [...sections, { id: 'legacy-panel', label: '', render: legacy.render, legacy: true }] : [...sections];
}

/**
 * A media-source provider plugin's own "browse for a folder" UI —
 * PLUGIN_DEVELOPMENT.md's "Media sources" section documents the four core
 * verbs (list/probe/readRange/checkAvailable, called via ctx.callService
 * from the plugin's MAIN process) plus an optional main-process pickFolder
 * verb; this is a second, richer alternative to that plain pickFolder verb,
 * registered from the plugin's *renderer.js* instead — since a plugin's
 * renderer.js already runs in this same window/process (same reason
 * registerSettingsPanel/registerChannelType are plain function calls, not
 * IPC), `pickerFn` can build and show a real modal (breadcrumbs, a
 * clickable folder list, whatever the provider's own data shape needs)
 * directly, with none of the cross-process UI choreography a main-process
 * pickFolder verb would need to show anything. setup-channels.js's CHOOSE
 * SOURCE flow tries this first, falls back to the main-process pickFolder
 * verb, then finally to a plain text-input prompt if neither is
 * registered. `pickerFn(): Promise<folderRef | null>` — same
 * null-means-cancelled contract as the plain-prompt fallback.
 * @param {string} providerId The media-source provider id.
 * @param {Function} pickerFn Shows the picker; resolves to a folder ref or null when cancelled.
 * @throws {Error} When either argument is invalid.
 */
export function registerMediaSourcePicker(providerId, pickerFn) {
  if (!providerId || typeof providerId !== 'string') throw new Error('registerMediaSourcePicker: providerId must be a non-empty string');
  if (typeof pickerFn !== 'function') throw new Error(`registerMediaSourcePicker("${providerId}"): pickerFn must be a function`);
  mediaSourcePickerRegistry.set(providerId, pickerFn);
}

/**
 * Looks up a provider's renderer-side folder picker.
 * @param {string} providerId The media-source provider id.
 * @returns {?Function} The picker, or null.
 */
export function getMediaSourcePicker(providerId) {
  return mediaSourcePickerRegistry.get(providerId) || null;
}

/**
 * A "pack" plugin bundles one CRT theme's look (`html[data-theme="<id>"]`
 * CSS, shipped in the plugin's own style.css — same app://plugins/ delivery
 * every other plugin stylesheet already uses, nothing new needed there)
 * with the behavioral bits a handful of themes also carry beyond CSS: CRT
 * bias defaults, a channel-change static style, channel/power SFX, ambient
 * audio texture, and an optional border/bezel image for non-16:9 content.
 * `safeAreaPct` (optional, only meaningful alongside `borderImage`) is
 * `{ top, right, bottom, left }`, each a 0-1 fraction of the screen that
 * border's artwork visually occupies — applyTvBezel (power.js) shrinks/
 * repositions the video into the remaining space so it doesn't render
 * underneath the frame. Omitted entirely, a modest default inset is used
 * instead (DEFAULT_SAFE_AREA_PCT, power.js) so every existing pack still
 * gets this "content auto-fits inside the border" behavior for free.
 * `id` is the theme id (`S.config.theme` value, e.g. "wood-console-70s"),
 * NOT the plugin id — mirrors how CSS already keys off the theme id via
 * `[data-theme]`, so a pack plugin's manifest id can differ from its theme
 * id (e.g. plugin id "theme-wood-console-70s", theme id
 * "wood-console-70s") without the two needing to be kept in sync by hand.
 * Every field but `label` is optional — a color-only theme (most of them)
 * registers just `{ label }` (plus maybe `borderImage`), and core's own
 * lookups (crtBias/staticStyle/sfx/ambientTexture) all fall back to today's
 * generic defaults when a field is absent, exactly as if no pack were
 * registered for that theme at all.
 * `group` (optional) is a plain UI-categorization string — setup-settings.js's
 * theme `<select>` (18 entries and counting) groups options under an
 * `<optgroup>` per distinct value instead of one long flat list. Purely
 * cosmetic, no behavioral effect; a pack that omits it falls into a generic
 * "OTHER" group. Existing values in use: 'ERA (BY DECADE)', 'REAL CABLE-BOX
 * UI', 'BROADCAST/STUDIO', 'STYLIZED' — reuse one of these for a new pack
 * where it fits rather than inventing a near-duplicate.
 * `captionStyle` (optional) is read by the closed-captions plugin, not core
 * — an era-appropriate `#player::cue` styling object (background, color,
 * fontFamily, fontSize, textTransform, padding, textShadow). Core has no
 * idea captions exist; this field just sits here unread unless that plugin
 * is installed, same as every other optional field on this object.
 * `preview` (optional) gives the theme browser a stable, representative
 * three-color swatch without applying the theme. Use CSS color strings for
 * `background`, `accent`, and `secondary`. Packs that omit it receive a
 * neutral preview so third-party themes remain selectable.
 * `guidePreviewDefault` (optional, boolean) sets the *default* for whether
 * the full-page program guide (DOCKED/FULL, guide.js's toggleGuideDockMode)
 * shrinks the live picture into a top-right preview box while this theme is
 * active — a look that's anachronistic for a pre-picture-in-picture era.
 * Read by guide.js's guideLivePreviewEnabled, same lookup shape as crtBias
 * above. Omitted (or any value other than `false`) keeps today's behavior,
 * the preview box on. This is only ever a *default* — DISPLAY > GUIDE LIVE
 * PREVIEW (S.config.display.guideLivePreview) lets the user set an explicit
 * value that always overrides it, the same "explicit user choice beats
 * theme default" rule getPluginChannelDisplaySettings's INHERIT semantics
 * already use for per-channel overrides.
 * @param {string} id The theme id.
 * @param {object} definition The theme pack; `label` is required.
 * @throws {Error} When the id or label is missing.
 */
export function registerThemePack(id, definition) {
  if (!id || typeof id !== 'string') throw new Error('registerThemePack: id must be a non-empty string');
  if (!definition || typeof definition.label !== 'string') {
    throw new Error(`registerThemePack("${id}"): definition.label is required`);
  }
  themePackRegistry.set(id, definition);
}

/**
 * Looks up a registered theme pack.
 * @param {string} id The theme id.
 * @returns {?object} The pack definition, or null.
 */
export function getThemePack(id) {
  return themePackRegistry.get(id) || null;
}

/**
 * For the theme <select> (setup-settings.js) to build its option list from
 * whatever pack plugins are actually installed+enabled, instead of a
 * hardcoded 10-option HTML block — always includes 'digital-2000s' even
 * with zero pack plugins installed, since that theme's look is just core's
 * own base :root palette (no override CSS, no plugin required) and must
 * stay available as the safe zero-plugins default.
 * @returns {Array<object>} `{ id, label, group, preview, ... }` per theme.
 */
export function themePackEntries() {
  const entries = Array.from(themePackRegistry.entries())
    .map(([themeId, def]) => ({
      id: themeId,
      label: def.label,
      group: def.group || 'OTHER',
      preview: def.preview || null,
      contrastExempt: def.contrastExempt && typeof def.contrastExempt === 'object' ? def.contrastExempt : null,
      guideLayout: typeof def.guideLayout === 'string' ? def.guideLayout : null,
      // 'cable-guide' turns on the cable-guide layout (cable-guide/mode.js).
      ui: def.ui === 'cable-guide' ? 'cable-guide' : 'legacy',
    }));
  if (!themePackRegistry.has('digital-2000s')) {
    entries.unshift({
      id: 'digital-2000s',
      label: 'DIGITAL CABLE (MID 2000s BLUE)',
      group: 'ERA (BY DECADE)',
      preview: { background: '#000d1a', accent: '#00bfff', secondary: '#7fd4ff' },
    });
  }
  return entries;
}

/**
 * The theme packs a theme picker may offer: every registered pack except the retired ones
 * (display/theme-ids.js, docs/design/22 §5), the three primary skins first in their order. A
 * retired pack still registers until it is removed, so a stored id keeps painting; it is just
 * never offered.
 * @returns {Array<object>} Entries in themePackEntries' shape.
 */
export function selectableThemeEntries() {
  const entries = themePackEntries().filter((entry) => isSelectableTheme(entry.id));
  const rank = (id) => { const i = PRIMARY_THEME_IDS.indexOf(id); return i === -1 ? PRIMARY_THEME_IDS.length : i; };
  return entries.sort((a, b) => rank(a.id) - rank(b.id));
}

/**
 * A full-screen (or otherwise attention-grabbing) interrupt a plugin can
 * trigger on top of whatever's tuned — an alert slate, a news crawl, or any
 * other third-party equivalent. Generalizes what used to be a couple of
 * hand-wired special cases (each independently hardcoded by name in
 * app.js/power.js/playback.js/tv-menu.js) into one registry any plugin can
 * join.
 *   label         — shown as a TV-menu button (tv-menu.js).
 *   hintKey       — matches a hint-bar item's data-hintKey (power.js), so
 *                   that item auto-hides when this plugin is disabled.
 *   hotkey        — optional single letter; app.js's key handler runs
 *                   .run({manual: true}) when it's pressed on live TV.
 *   run(opts)     — trigger the interrupt.
 *   cancel()      — called on power-off and whenever the box tunes to a new
 *                   channel (playback.js) — clear timers, hide the overlay.
 *   scheduleNext() — called after a tune-in completes, so a plugin that
 *                   auto-fires periodically (e.g. "roll EAS test every N
 *                   minutes") can re-arm its own timer for the new channel.
 *   cancelScheduled() — optional; stops a pending scheduleNext() timer
 *                   without touching an in-progress alert (distinct from
 *                   cancel()) — called when entering setup, so a random
 *                   test doesn't fire while there's no live TV to interrupt.
 *   isActive()    — optional; returns whether THIS interrupt is currently
 *                   showing. Lets one interrupt plugin (e.g. eas-alerts)
 *                   politely defer to another (e.g. breaking-news) via
 *                   anyOtherInterruptActive() below without either plugin
 *                   hardcoding the other's name or private state field —
 *                   each plugin only ever describes itself.
 * @param {string} id The interrupt id.
 * @param {object} definition The interrupt; `run` is required.
 * @throws {Error} When the id or `run` is missing.
 */
export function registerInterrupt(id, definition) {
  if (!id || typeof id !== 'string') throw new Error('registerInterrupt: id must be a non-empty string');
  if (!definition || typeof definition.run !== 'function') {
    throw new Error(`registerInterrupt("${id}"): definition.run(opts) is required`);
  }
  interruptRegistry.set(id, definition);
}

/**
 * Looks up a registered interrupt.
 * @param {string} id The interrupt id.
 * @returns {?object} Its definition, or null.
 */
export function getInterrupt(id) {
  return interruptRegistry.get(id) || null;
}

/**
 * Lists every registered interrupt.
 * @returns {Array<object>} Each definition with its `id` added.
 */
export function interruptEntries() {
  return Array.from(interruptRegistry.entries()).map(([id, def]) => ({ id, ...def }));
}

/**
 * True if any REGISTERED interrupt other than excludeId reports itself
 * active via its own optional isActive() — generic stand-in for a plugin
 * that would otherwise have to hardcode another specific plugin's id/state
 * field (e.g. "don't fire if breaking-news happens to be up") to avoid two
 * full-screen/overlay interrupts colliding. A plugin that never defines
 * isActive() simply never blocks anything this way, exactly as if it didn't
 * exist for this check.
 * @param {string} excludeId The caller's own interrupt id.
 * @returns {boolean} True when another interrupt is showing.
 */
export function anyOtherInterruptActive(excludeId) {
  for (const [id, def] of interruptRegistry) {
    if (id !== excludeId && typeof def.isActive === 'function' && def.isActive()) return true;
  }
  return false;
}

/**
 * Calls every interrupt's `cancel()`.
 */
export function cancelAllInterrupts() {
  interruptRegistry.forEach((def) => { if (def.cancel) def.cancel(); });
}

/**
 * Calls every interrupt's `scheduleNext()`, after a tune-in completes.
 */
export function scheduleAllInterrupts() {
  interruptRegistry.forEach((def) => { if (def.scheduleNext) def.scheduleNext(); });
}

/**
 * Calls every interrupt's `cancelScheduled()`, leaving any interrupt already showing alone.
 */
export function cancelAllScheduledInterrupts() {
  interruptRegistry.forEach((def) => { if (def.cancelScheduled) def.cancelScheduled(); });
}

/**
 * A gate a plugin can register to block tuning into a channel until some
 * condition is met — generalizes pin-lock's isPinLocked/showPinLockScreen
 * (previously the one hardcoded lock system playback.js's tuneToChannel
 * knew about by direct import) into a registry any plugin can join, e.g. a
 * bedtime lock or a PPV-credit gate.
 *   isBlocked(number) — return true to block the tune.
 *   onBlocked(number) — called instead of tuning; owns showing whatever UI
 *                       resolves the block (a PIN pad, a purchase prompt)
 *                       and calling window.tuneToChannel(number,
 *                       {bypassGateIds: [id]}) once satisfied.
 * @param {string} id The gate id.
 * @param {object} definition `{ isBlocked(number), onBlocked(number) }`.
 * @throws {Error} When the id or either function is missing.
 */
export function registerTuneGate(id, definition) {
  if (!id || typeof id !== 'string') throw new Error('registerTuneGate: id must be a non-empty string');
  if (!definition || typeof definition.isBlocked !== 'function' || typeof definition.onBlocked !== 'function') {
    throw new Error(`registerTuneGate("${id}"): definition.isBlocked(number) and onBlocked(number) are required`);
  }
  tuneGateRegistry.set(id, definition);
}

/**
 * Lists every registered tune gate.
 * @returns {Array<object>} Each definition with its `id` added.
 */
export function tuneGateEntries() {
  return Array.from(tuneGateRegistry.entries()).map(([id, def]) => ({ id, ...def }));
}

/**
 * A background <audio> element that plays independently of whatever's tuned
 * (an overlay music source, e.g. a channel that opts to keep playing under
 * other channels) and needs master-volume/mute/power coordination from core
 * the same way the shared #player does. Generalizes what used to be a single
 * hardcoded single-plugin `.overlayAudioEl` special case in power.js into a
 * registry any plugin can join.
 *   el              — the plugin's own persistent <audio> element.
 *   overlayVolume()  — optional; returns this source's own 0-1 volume
 *                      slider value (multiplied with master volume). Falls
 *                      back to 0.6 if omitted.
 *   resumeIfNeeded() — optional; called on power-on, so a plugin whose
 *                      overlay was paused for power-off can resume it.
 * @param {string} id The source id.
 * @param {object} definition `{ el, overlayVolume?, resumeIfNeeded? }`.
 * @throws {Error} When the id or `el` is missing.
 */
export function registerOverlayAudioSource(id, definition) {
  if (!id || typeof id !== 'string') throw new Error('registerOverlayAudioSource: id must be a non-empty string');
  if (!definition || !definition.el) {
    throw new Error(`registerOverlayAudioSource("${id}"): definition.el (the <audio> element) is required`);
  }
  overlayAudioRegistry.set(id, definition);
}

/**
 * Lists every registered overlay audio source.
 * @returns {Array<object>} Each definition with its `id` added.
 */
export function overlayAudioEntries() {
  return Array.from(overlayAudioRegistry.entries()).map(([id, def]) => ({ id, ...def }));
}

/**
 * A plugin can inject its own per-file action into the TITLES tab's file
 * rows (setup-panels.js) — and, since that same row renderer is reused for a
 * SCHEDULE block's own file list (setup-schedule.js), there too — without
 * core needing to know that plugin exists at all. Generalizes what used to
 * be a single hardcoded metadata-lookup button built directly into
 * setup-panels.js (core had no business knowing that specific plugin
 * existed, let alone building its whole UI).
 *   renderRowCell(container, file, ctx)  — called once per visible file row;
 *                                          build this action's own UI (a
 *                                          button, a poster thumbnail,
 *                                          whatever) into `container`, an
 *                                          empty cell core creates and
 *                                          appends into the row. Same
 *                                          "clear/rebuild on every call, own
 *                                          `container` fully" contract every
 *                                          other registry here already uses.
 *   renderBulkAction(container, ctx)     — optional; called once per panel
 *                                          build to add a control into the
 *                                          bulk-action bar (acts on every
 *                                          currently-selected file at once).
 * ctx (both hooks) is the standard window.RCBPlugins.ctx, plus:
 *   getSelectedFiles()  — (renderBulkAction only) the Set of files currently
 *                         bulk-selected on this panel.
 *   rerender()          — re-renders every row (e.g. after a bulk action
 *                         mutates many files at once).
 * @param {string} id The action id.
 * @param {object} definition `{ renderRowCell, renderBulkAction? }`.
 * @throws {Error} When the id or `renderRowCell` is missing.
 */
export function registerTitleRowAction(id, definition) {
  if (!id || typeof id !== 'string') throw new Error('registerTitleRowAction: id must be a non-empty string');
  if (!definition || typeof definition.renderRowCell !== 'function') {
    throw new Error(`registerTitleRowAction("${id}"): definition.renderRowCell(container, file, ctx) is required`);
  }
  titleRowActionRegistry.set(id, definition);
}

/**
 * Lists every registered title row action.
 * @returns {Array<object>} Each definition with its `id` added.
 */
export function titleRowActionEntries() {
  return Array.from(titleRowActionRegistry.entries()).map(([id, def]) => ({ id, ...def }));
}

/**
 * Generic core-to-plugin event hook — closes the last ad-hoc gap in plugin
 * agnosticism: before this, a handful of core call sites reached into a
 * specific plugin by hardcoded name (window.RCBPlugins.screensaver?.
 * cancelTimer?.(), .vintageAudio?.applyThemeAudio?.(), .smpteTestPattern?.
 * draw?.()) — safe (null-checked) but still meant core had to know that
 * exact plugin's property name existed. A plugin now subscribes to a named
 * event instead (e.g. 'power-off', 'idle-reset', 'draw-test-pattern' — see
 * PLUGIN_DEVELOPMENT.md for the current event list) and core fires the
 * event generically, with zero knowledge of who (if anyone) is listening.
 * Multiple plugins may subscribe to the same event; one plugin may
 * subscribe to several. A throw in one handler is caught and logged, same
 * per-plugin failure isolation every other registry here already gives —
 * it doesn't stop the remaining handlers for that event from running.
 * @param {string} event The core event name.
 * @param {Function} fn Handler called with the event's arguments.
 * @throws {Error} When the event name or handler is invalid.
 */
export function registerCoreHook(event, fn) {
  if (!event || typeof event !== 'string') throw new Error('registerCoreHook: event must be a non-empty string');
  if (typeof fn !== 'function') throw new Error(`registerCoreHook("${event}"): fn must be a function`);
  if (!coreHookRegistry.has(event)) coreHookRegistry.set(event, new Set());
  coreHookRegistry.get(event).add(fn);
}

/**
 * Calls every handler subscribed to a core event, logging and skipping any that throws.
 * @param {string} event The core event name.
 * @param {...*} args Arguments passed to each handler.
 */
export function runCoreHooks(event, ...args) {
  const fns = coreHookRegistry.get(event);
  if (!fns) return;
  fns.forEach((fn) => {
    try { fn(...args); } catch (e) { console.error(`[core hook "${event}"] a plugin's handler threw`, e); }
  });
}

/**
 * Functions and DOM nodes never cross the diagnostics boundary. This is an
 * inventory of registration ids/counts only, safe to display and export.
 * @returns {object} Registered ids and counts per registry, plus load errors.
 */
export function pluginDiagnosticsSnapshot() {
  return {
    channelTypes: Array.from(channelTypeRegistry.keys()),
    settingsPanels: Array.from(settingsPanelRegistry.keys()),
    settingsSections: Array.from(settingsSectionRegistry.entries()).map(([id, sections]) => ({ id, sections: sections.map((s) => s.id) })),
    settingsSchemas: Array.from(settingsSchemaRegistry.keys()),
    mediaSourcePickers: Array.from(mediaSourcePickerRegistry.keys()),
    themePacks: Array.from(themePackRegistry.keys()),
    interrupts: Array.from(interruptRegistry.keys()),
    tuneGates: Array.from(tuneGateRegistry.keys()),
    overlayAudioSources: Array.from(overlayAudioRegistry.keys()),
    titleRowActions: Array.from(titleRowActionRegistry.keys()),
    coreHooks: Array.from(coreHookRegistry.entries()).map(([event, handlers]) => ({ event, count: handlers.size })),
    loadErrors: loadErrors.map((entry) => ({ ...entry })),
  };
}

// ctx started as one flat object of ~15 unrelated keys (state access, audio
// primitives, channel helpers, settings helpers) and was calcifying that way
// as more got bolted on. CTX_VERSION/minCtxVersion below exist so a FUTURE
// breaking reshape (e.g. actually removing the flat top-level aliases) can
// fail a too-old plugin with a clear message at load time instead of an
// undefined-property crash deep inside its render(). This pass only adds the
// grouped namespaces (ctx.audio/ctx.channels/ctx.settings) alongside the
// existing flat keys — every flat key stays exactly as it was, so no
// existing plugin's renderer.js needs to change. New plugin code should
// prefer the grouped form; the flat aliases are the deprecated-but-supported
// path until a version bump actually retires them.
// v3 added resolveBreakAt/nextBreakBoundary to ctx.channels — the pair a
// plugin needs to walk a channel's real broadcast (content AND the breaks
// between it) across a time range, rather than only the content the guide
// lists.
// v4 added ctx.search.registerEntries (setup search entries for a plugin's
// own settings).
// v5 added ctx.input (usageMode, keyForAction) and channel types' onAction.
// v6 added ctx.ui, the component kit (docs/design/04 §5), and declarative
// settings fields.
// v7 added ctx.commands (docs/design/05 §3) — a plugin registers its own named,
// undoable commands over its own settings, instead of writing them through
// ctx.saveConfigDebounced as anonymous patches.
// v8 added the transport actions to onAction ('media.playPause',
// 'media.rewind', 'media.fastForward', 'media.previous', 'media.next') and
// ctx.input.openKeyboard, the D-pad on-screen keyboard.
// v9 added ctx.ui.escapeHtml / ctx.ui.formatDuration and ctx.settings.
// updateLegacyConfig / ensureLegacyConfig (labelled edits to a first-party plugin's
// older top-level config section, instead of mutating ctx.S.config directly).
// v10 added ctx.ipc, the generic plugin bridge (main/plugins/bridge.js):
// invoke(pluginId, channel, ...args) and on(pluginId, channel, cb), so a
// plugin's on-screen code reaches its own declared, approved main-process
// channels without a named bridge in preload.js.
// v11 added ctx.titleMatch (library/title-match.js): how a metadata plugin
// reads a file — episodeOf, searchQueryFor, preferredKind, splitYear,
// rankByYear, plainSummary — so every catalogue lookup agrees.
// v12 added ctx.channels.videoSecondsAt(file, airSeconds): with shows pausing
// for breaks, a schedule row's span includes its breaks, so a plugin seeking
// into one maps the row offset to a video position with it.
// v13 added ctx.library: registerDetailsSource (a metadata plugin answers the
// importer's online lookups: series, episodes, movies) and registerTextReader
// (an OCR plugin reads title cards), library/details-sources.js.
const CTX_VERSION = 13;

// ctx.ipc.on listeners, keyed "pluginId\u0000channel". One window.api
// listener feeds them all; ipcRenderer listeners can't be removed through
// the preload bridge, so this map is what makes unsubscribing possible.
const pluginEventListeners = new Map();
let pluginEventsBound = false;

/**
 * Subscribes once to the main process's plugin events and fans each one out to its `ctx.ipc.on` listeners.
 */
function bindPluginEvents() {
  if (pluginEventsBound || !window.api || typeof window.api.onPluginEvent !== 'function') return;
  pluginEventsBound = true;
  window.api.onPluginEvent((envelope) => {
    if (!envelope || typeof envelope.pluginId !== 'string') return;
    const set = pluginEventListeners.get(`${envelope.pluginId}\u0000${envelope.channel}`);
    if (!set) return;
    set.forEach((cb) => {
      try { cb(envelope.data); } catch (e) { console.error(`[plugin:${envelope.pluginId}] ${envelope.channel} listener failed`, e); }
    });
  });
}

// `ctx.ipc`: the generic bridge from a plugin's on-screen code to its own main-process channels.
const pluginIpc = Object.freeze({
  // Resolves with the handler's answer, or the plugin's fallbackIpc value
  // while it is disabled or unapproved. Rejects when the plugin has no
  // approved handler for the channel, or this window has no bridge (a LAN
  // viewer).
  invoke(pluginId, channel, ...args) {
    if (!window.api || typeof window.api.pluginInvoke !== 'function') {
      return Promise.reject(new Error('Plugin calls only work on the box itself.'));
    }
    return window.api.pluginInvoke(pluginId, channel, ...args);
  },
  // Messages the plugin's main side sends with ctx.sendToMainWindow(channel,
  // data). Returns a function that removes the listener.
  on(pluginId, channel, cb) {
    if (typeof cb !== 'function') throw new Error('ctx.ipc.on needs a callback');
    bindPluginEvents();
    const key = `${pluginId}\u0000${channel}`;
    if (!pluginEventListeners.has(key)) pluginEventListeners.set(key, new Set());
    pluginEventListeners.get(key).add(cb);
    return () => { const set = pluginEventListeners.get(key); if (set) set.delete(cb); };
  },
  available() {
    return !!(window.api && typeof window.api.pluginInvoke === 'function');
  },
});

/**
 * Builds `window.RCBPlugins`: the register functions and the `ctx` object plugins receive.
 */
function installGlobalApi() {
  const core = { S, viewNow, player, saveConfigDebounced };
  const audio = { playTone, playNoiseBurst, getAudioCtx };
  const channels = {
    sortedChannels, buildChannelBadge, getChannel, getChannelSchedule, getDisplayTitle, formatSlotLabel,
    addFilesToChannel, addInterstitialPoolEntry,
    resolveBreakAt, nextBreakBoundary, videoSecondsAt,
  };
  const settings = { getPluginSettings, updatePluginSettings, getRedactedPluginSettings, updateLegacyConfig, ensureLegacyConfig };
  const commands = pluginCommands;
  const util = { formatClock, WEEKDAYS, MONTHS };
  const search = { registerEntries: registerSettingsSearchEntries };
  // docs/design/01 §6.6: which mode this device is in, and the keyboard key an
  // action corresponds to (so onAction can forward to an existing onKey).
  // openKeyboard resolves the typed text, or null when cancelled. Imported on
  // first use: nothing needs the keyboard until a plugin actually asks.
  const openKeyboard = (opts) => import('../ui/on-screen-keyboard.js').then((m) => m.openOnScreenKeyboard(opts));
  const input = { usageMode, keyForAction, openKeyboard, actions: Object.values(PLUGIN_CHANNEL_ACTIONS) };
  // The component kit (docs/design/04 §3): the same controls core's own
  // screens are built from, with TV density and D-pad focus built in.
  const ui = Object.freeze({
    Button, IconButton, Field, SettingRow, Toggle, Slider, Select, Segmented, NumberStepper, ColorPick,
    Tabs, ListDetail, Menu, MenuButton, Dialog, Toast, EmptyState, Badge, Chip, FocusScope, SpatialFocus,
    // Plain helpers for plugin-built markup: escape every interpolated value that
    // isn't a number you produced yourself (tests/plugin-template-safety.test.js).
    escapeHtml, formatDuration,
  });

  window.RCBPlugins = {
    registerChannelType,
    registerSettingsPanel,
    registerPluginSettings,
    registerSettingsSearchEntries,
    registerMediaSourcePicker,
    registerThemePack,
    getThemePack,
    registerEra,
    registerTemplate,
    registerInterrupt,
    getInterrupt,
    anyOtherInterruptActive,
    registerTuneGate,
    registerOverlayAudioSource,
    registerTitleRowAction,
    registerCoreHook,
    registerRendererService,
    getRendererService,
    // Same shape as the ctx a channel type's render()/stop() receives —
    // exposed here too so a plugin's top-level code (e.g. registering an
    // IPC listener that needs to update S.<pluginField> even before the
    // user ever tunes to its channel) can read S/viewNow/player
    // synchronously at module-load time, before its own render() has ever
    // been called. Set before any plugin renderer.js is imported below, so
    // it's always safe to read at a plugin's own top level.
    // playTone/playNoiseBurst/getAudioCtx are here so a theme-pack plugin's
    // channelChangeSfx/powerSfx hooks (registerThemePack) can build custom
    // sound effects with the app's own SFX primitives — a plugin can't
    // import audio.js directly (app://plugins is a different origin than
    // app://bundle, and only app://plugins responses carry the
    // Access-Control-Allow-Origin header a cross-origin import needs).
    // sortedChannels/buildChannelBadge/getChannelSchedule/getDisplayTitle/
    // formatSlotLabel/saveConfigDebounced are here for the same
    // can't-import-core-directly reason, needed by a program-listing-style
    // channel's render() (it has to read the box's real channel lineup
    // and live schedule, not something a plugin could reasonably reimplement
    // on its own without duplicating — and risking drifting out of sync
    // with — core's actual scheduling engine).
    // resolveBreakAt/nextBreakBoundary (interstitials.js) are the break-side
    // counterparts to getChannelSchedule: the first answers "what, if
    // anything, is interrupting content at this instant," the second "when
    // does that answer next change." Together with getChannelSchedule they
    // let a plugin reconstruct a channel's ENTIRE broadcast across a range —
    // shows plus the bumpers and commercials between them — which is what
    // recording one needs and what the guide alone can't give. Exposed
    // rather than reimplemented for the usual reason: break resolution is
    // several hundred lines of cadence, pod and flow logic that must not
    // drift out of sync with what actually airs.
    // addFilesToChannel/addInterstitialPoolEntry (channels.js) let a plugin
    // add real content to a channel or the interstitials pool without
    // knowing the config object's shape — same dedupe/shuffle/anchor and
    // pool-entry-default logic core's own setup-dragdrop.js/
    // setup-interstitials.js use for the identical job.
    // formatClock/WEEKDAYS/MONTHS are here so a listing-style channel (e.g.
    // guide-channel, public-access) doesn't need its own copy of this exact
    // clock-formatting/day-name/month-name logic — same can't-import-core-
    // directly reason as everything else on this object.
    ctx: {
      ...core, ...audio, ...channels, ...settings, ...util,
      // Grouped namespaces — the shape new plugin code should read from.
      // Each group is its own object (not just a re-export of the flat
      // keys) so a plugin can destructure `const { channels } = ctx`
      // without pulling in everything else.
      core, audio, channels, settings, util, search, input, ui, commands,
      ipc: pluginIpc,
      titleMatch,
      library: { registerDetailsSource, registerTextReader },
    },
    // Bumped whenever ctx's shape changes in a way a plugin might care
    // about (see CTX_VERSION above) — a plugin can declare manifest.json's
    // optional `minCtxVersion` and loadPlugins() (below) will refuse to
    // import it with a clear error instead of letting it crash on a
    // property that doesn't exist yet in this app version.
    version: CTX_VERSION,
  };
}

// Resolves once every plugin stylesheet added by loadPlugins has loaded (or
// failed), so work that reads theme CSS (theme-check.js) sees all of it.
let styleLoads = [];
/**
 * Waits for every plugin stylesheet added by `loadPlugins`.
 * @returns {Promise<Array>} Resolves once each has loaded or failed.
 */
export function pluginStylesReady() {
  return Promise.all(styleLoads);
}

/**
 * Installs the plugin API, then loads every enabled plugin's stylesheet and imports its renderer and settings modules, reporting failures in one dialog.
 * @returns {Promise<void>} Resolves once every import has settled.
 */
export async function loadPlugins() {
  installGlobalApi();
  let manifests;
  try {
    manifests = await window.api.pluginsList();
  } catch (e) {
    return; // main process couldn't enumerate plugins — nothing to load
  }

  // plugins:list (main.js) always returns every *installed* plugin,
  // disabled or not — the PLUGINS tab needs that to show an unchecked row
  // for a disabled one. Loading here is what actually has to respect
  // S.config.plugins.disabled; the main-process side already does (see
  // loadMainPlugins's own disabled-id filter, main-plugins.js) — this was
  // the one place that never did, so a "disabled" plugin's style/renderer
  // still loaded and registered its channel/settings panel exactly as if
  // it were enabled.
  const disabledIds = (S.config.plugins && S.config.plugins.disabled) || [];
  const isDisabled = (p) => disabledIds.includes(p.id);

  manifests.forEach((p) => {
    if (!p.error) installedPluginSummaries.set(p.id, { name: p.name || p.id, description: p.description || '' });
    if (p.error) { loadErrors.push({ id: p.dir, name: p.dir, error: p.error }); return; }
    if (isDisabled(p)) return;
    if (p.loadError) { loadErrors.push({ id: p.id, name: p.name, error: `(main process) ${p.loadError}` }); return; }
    if (p.needsIntegrityApproval) return;
    if (p.style) {
      const link = document.createElement('link');
      link.rel = 'stylesheet';
      const base = window.__isViewer ? '/plugins' : 'app://plugins';
      link.href = `${base}/${encodeURIComponent(p.dir)}/${p.style}`;
      link.dataset.pluginId = p.id;
      styleLoads.push(new Promise((resolve) => {
        link.addEventListener('load', resolve, { once: true });
        link.addEventListener('error', resolve, { once: true });
      }));
      document.head.appendChild(link);
    }
  });

  // Renderer/settings entries used to be imported one at a time (~96
  // sequential awaits across ~50 plugins) to keep one plugin's top-level
  // throw from interleaving with another's registration calls in a confusing
  // order. That ordering was never load-bearing for correctness though —
  // every registry a plugin's top-level code writes into (channelType,
  // settings sections, theme packs, etc.) is a plain id-keyed Map, so which
  // plugin registers first doesn't matter. Main-process activate() order
  // (which DOES matter, for ctx.services dependencies) is unaffected — that
  // sequencing lives entirely in loadMainPlugins (main-plugins.js), not here.
  // Firing every import() in the same tick lets their underlying fetches
  // overlap instead of paying for each one's latency in series; errors are
  // still collected back in manifest order for a stable-looking report.
  const importJobs = [];
  manifests.forEach((p) => {
    if (p.error || p.loadError || p.needsIntegrityApproval || isDisabled(p)) return;
    // Optional manifest field — a plugin built against a newer ctx shape
    // than this app version provides. Caught here, before import(), so the
    // failure is a clear one-line PLUGIN ERROR instead of an undefined-
    // property crash somewhere inside the plugin's own top-level code.
    if (Number.isInteger(p.minCtxVersion) && p.minCtxVersion > CTX_VERSION) {
      loadErrors.push({
        id: p.id, name: p.name,
        error: `requires plugin ctx v${p.minCtxVersion}, this app provides v${CTX_VERSION} — update RerunTV or use an older build of this plugin`,
      });
      return;
    }
    [['renderer', p.renderer], ['settings', p.settings]].forEach(([kind, entry]) => {
      if (!entry) return;
      const base = window.__isViewer ? '/plugins' : 'app://plugins';
      const url = `${base}/${encodeURIComponent(p.dir)}/${entry}`;
      importJobs.push({ p, kind, promise: import(/* webpackIgnore: true */ url) });
    });
  });
  const importResults = await Promise.allSettled(importJobs.map((job) => job.promise));
  importResults.forEach((result, i) => {
    if (result.status !== 'rejected') return;
    const { p, kind } = importJobs[i];
    loadErrors.push({ id: p.id, name: p.name, error: `(${kind}) ${result.reason.message}` });
  });

  if (loadErrors.length) {
    // First line only: a main-process error arrives with its stack, full of
    // file paths. The whole text stays on the plugin's row in PLUG-INS.
    // The "(main process) Error:" prefix is for the PLUG-INS row, not for people.
    const lines = loadErrors.map((e) => `${e.name}: ${String(e.error).split('\n')[0].replace(/^\([a-z ]+\)\s*/i, '').replace(/^Error:\s*/, '')}`).join('\n');
    alertDialog(`${loadErrors.length} plugin${loadErrors.length === 1 ? '' : 's'} failed to load:\n\n${lines}\n\nDetails are in Setup › Plug-Ins.`, { variant: 'error', title: 'PLUGIN ERROR' });
  }
  // Also notify any future caller that deliberately reloads/rebuilds plugin
  // UI outside the initial awaited boot sequence.
  window.dispatchEvent(new Event('rcb:plugins-loaded'));
  reportInstalledThemes();
}

/**
 * Pushes the current theme-pack registry to main (companion-app/main.js's
 * GET /api/themes reads it back via ctx.getInstalledThemes) — the registry
 * only ever exists here, populated by whichever pack plugins' renderer.js
 * modules happened to call registerThemePack, so main has no way to know
 * the list on its own. Called after every plugin (re)load, boot included,
 * same as renderThemeSelectOptions' own "rebuilt on every visit" comment
 * explains — the installed-pack set can change between calls.
 */
function reportInstalledThemes() {
  if (window.api.reportInstalledThemes) window.api.reportInstalledThemes(selectableThemeEntries());
}

/**
 * Re-fetches and re-registers a single plugin's renderer-side assets
 * (style.css, renderer.js, settings.js) without restarting the app —
 * cache-busts every URL with a fresh timestamp so an on-disk edit is
 * actually picked up (app://plugins/... otherwise resolves to the exact
 * same specifier Chromium already has cached, both as an HTTP response and,
 * for the JS files, as an already-evaluated ES module record). Deliberately
 * does NOT touch this plugin's main.js — a same-process main-process plugin
 * has no deactivate() hook yet, so cleanly unregistering its ipcMain
 * handlers/spawned processes isn't possible without a real architecture
 * change (see PLUGIN_DEVELOPMENT.md); a plugin with system-level changes
 * still needs a full app restart, same as before this existed.
 * Most registries here are plain id-keyed Maps, so re-running a plugin's
 * top-level register*() calls naturally replaces its old entry. The one
 * exception is settingsSectionRegistry, which *appends* (registerPluginSettings
 * supports being called more than once per plugin for a different section
 * each time) — cleared explicitly first so a reload doesn't duplicate every
 * section it already registered. registerThemePack keys off the theme id,
 * not the plugin id (a "theme-x" plugin registers theme id "x" — see that
 * function's doc comment above), so it's cleared the same way when the
 * naming convention holds.
 * Known limitation: this only cleans up what a plugin declares through the
 * register*() contract. A plugin whose top-level code has side effects
 * beyond that — a running setInterval, an <audio> element it created and
 * kept its only reference to locally, a registerCoreHook subscription (no
 * registry here tracks which plugin owns which hook handler) — can still
 * leak a stale instance across a reload. Fine for the common styling/UI/
 * settings-panel iteration loop this exists for; not a guaranteed-clean
 * unload for every possible plugin.
 * @param {string} id The plugin id.
 * @returns {Promise<object>} `{ ok: true }`, or `{ ok: false, error }`.
 */
export async function reloadPlugin(id) {
  let manifests;
  try {
    manifests = await window.api.pluginsList();
  } catch (e) {
    return { ok: false, error: `couldn't refresh plugin list: ${e.message}` };
  }
  const p = manifests.find((m) => m.id === id);
  if (!p) return { ok: false, error: 'plugin no longer found' };
  if (p.error) return { ok: false, error: p.error };
  if (p.needsIntegrityApproval) return { ok: false, error: 'plugin needs integrity approval before it can be reloaded' };
  const disabledIds = (S.config.plugins && S.config.plugins.disabled) || [];
  if (disabledIds.includes(id)) return { ok: false, error: 'plugin is disabled' };

  const base = window.__isViewer ? '/plugins' : 'app://plugins';
  const bust = Date.now();

  if (p.style) {
    const existing = document.querySelector(`link[data-plugin-id="${CSS.escape(id)}"]`);
    if (existing) existing.remove();
    const link = document.createElement('link');
    link.rel = 'stylesheet';
    link.href = `${base}/${encodeURIComponent(p.dir)}/${p.style}?t=${bust}`;
    link.dataset.pluginId = p.id;
    document.head.appendChild(link);
  }

  settingsSectionRegistry.delete(id);
  if (id.startsWith('theme-')) themePackRegistry.delete(id.slice('theme-'.length));

  const errors = [];
  for (const [kind, entry] of [['renderer', p.renderer], ['settings', p.settings]]) {
    if (!entry) continue;
    try {
      // eslint-disable-next-line no-await-in-loop
      await import(/* webpackIgnore: true */ `${base}/${encodeURIComponent(p.dir)}/${entry}?t=${bust}`);
    } catch (e) {
      errors.push(`(${kind}) ${e.message}`);
    }
  }

  window.dispatchEvent(new Event('rcb:plugins-loaded'));
  reportInstalledThemes();
  return errors.length ? { ok: false, error: errors.join('; ') } : { ok: true };
}

// A single user stylesheet, loaded dead last (appended to <head> after every
// built-in <link>/<style>, including plugin styles from loadPlugins() above)
// so anything in it wins the cascade without needing !important. Served over
// app://media the same way any other user-chosen file is (see main.js's
// path:toFileUrl) — reused rather than adding a new IPC round-trip.
const CUSTOM_CSS_LINK_ID = 'custom-css-override';

/**
 * Loads (or removes) the user's custom stylesheet last in the page, cache-busted so an edited file is re-read.
 * @returns {Promise<void>} Resolves once the link is updated.
 */
export async function applyCustomCss() {
  const existing = document.getElementById(CUSTOM_CSS_LINK_ID);
  const path = S.config.display && S.config.display.customCssPath;
  if (!path) {
    if (existing) existing.remove();
    return;
  }
  const href = await window.api.toFileUrl(path);
  let link = document.getElementById(CUSTOM_CSS_LINK_ID);
  if (!link) {
    link = document.createElement('link');
    link.id = CUSTOM_CSS_LINK_ID;
    link.rel = 'stylesheet';
    document.head.appendChild(link); // appended last — always after plugin <link>s above
  }
  // Cache-bust so re-choosing the *same* path after editing the file on disk
  // (a live "tweak and reload" workflow) actually re-fetches it instead of
  // reusing Chromium's cached response for an identical URL.
  link.href = `${href}${href.includes('?') ? '&' : '?'}t=${Date.now()}`;
}
