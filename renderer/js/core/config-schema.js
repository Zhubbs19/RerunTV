// Schema-versioning scaffold for the top-level app config (S.config, the
// contents of channels.json) — mirrors the pattern plugin-settings-schema.js
// already gives per-plugin settings (schemaVersion + a version->migration
// function map, applied in order) but for core config itself, which has
// never had one: every feature so far has added its own field via an ad hoc
// `if (!config.x) config.x = default` in applyConfigDefaults (app.js).
//
// This intentionally does NOT retrofit that existing 200+ lines of ad hoc
// defaulting into numbered migrations — each of those checks is already
// idempotent and safe to keep re-running exactly as written, and rewriting
// hard-won migration ordering for channels/blocks/interstitials risks
// corrupting a real user's config for no behavioral gain. What this adds is
// the landing zone: a NEW top-level config reshape from this point forward
// should register a numbered migration here instead of another ad hoc
// default, so config.schemaVersion actually reflects what shape the file is
// in — avoiding the "missing field = undefined" landmines a purely ad hoc
// scheme risks as the config keeps growing.

import { migrateShuffleSwitch } from './play-order.js';
import { identityThemeToAccent } from '../display/theme-ids.js';
import { randomInterstitialId } from './util.js';

// The smallest guide and menu size either usage mode allows, in percent (settings registry).
const MIN_GUIDE_SIZE = 75;

export const CONFIG_SCHEMA_VERSION = 5;

// Per-channel reshapes (docs/design/19 G10), append-only: each one is idempotent and runs, in
// order, on every channel when config loads (MIGRATIONS[1] below) and on every channel that
// arrives later in an old shape (a channel package, a preset, an undo of a delete), through
// normalizeChannel. Never reorder or remove a row; add a new one at the end.
export const CHANNEL_MIGRATIONS = [
  // 2026-12-02: the SHUFFLE ORDER switch became Play order (core/play-order.js).
  { id: 'shuffle-to-play-order', run: migrateShuffleSwitch },
  // 2026-12-09: a channel's identity theme became its accent colour (docs/design/22 R3); config
  // on disk is moved on load by main/config/renamed-plugins.js, this catches channels arriving later.
  { id: 'identity-theme-to-accent', run: identityThemeToAccent },
];

/**
 * Brings one channel up to the current shape (CHANNEL_MIGRATIONS, in order). Idempotent.
 * @param {object} ch The channel config (changed in place).
 * @returns {object} The same channel.
 */
export function migrateChannel(ch) {
  if (ch && typeof ch === 'object') CHANNEL_MIGRATIONS.forEach((m) => m.run(ch));
  return ch;
}

/**
 * Whether a config was saved by a newer RerunTV than this one (its schemaVersion is ahead).
 * @param {?object} config The config.
 * @returns {boolean} True when it is newer.
 */
export function configIsNewer(config) {
  return !!config && Number.isInteger(config.schemaVersion) && config.schemaVersion > CONFIG_SCHEMA_VERSION;
}

// sourceVersion (integer) -> (config) => config. Keyed by the version being
// migrated FROM, same convention as plugin-settings-schema.js's migrations
// map. The fields older than this scaffold aren't retroactively assigned
// migrations (see the header comment above).
const MIGRATIONS = {
  // 1 -> 2: channel fields get their own migration list (CHANNEL_MIGRATIONS).
  1: (config) => {
    (config.channels || []).forEach(migrateChannel);
    return config;
  },
  // 2 -> 3: every ad pool entry has a stable id, because a channel's or block's own "how often each
  // ad airs" (adWeights, core/ad-weights.js) is keyed on it.
  2: (config) => {
    const pool = config.interstitials && Array.isArray(config.interstitials.pool) ? config.interstitials.pool : [];
    pool.forEach((entry) => { if (entry && typeof entry === 'object' && (entry.id == null || entry.id === '')) entry.id = randomInterstitialId(); });
    return config;
  },
  // 3 -> 4: the one guide and menu size became one for a desk and one for TV mode (docs/design/22
  // R4). A size someone set is the desk one (no one tunes a TV-mode-only value at a desk); the TV
  // size starts at its default. Both now start at 75 %.
  3: (config) => {
    const display = config.display && typeof config.display === 'object' ? config.display : null;
    if (!display || !Object.prototype.hasOwnProperty.call(display, 'cableGuideScale')) return config;
    const old = Number(display.cableGuideScale);
    if (display.cableGuideScaleDesktop == null && Number.isFinite(old) && old > 0) {
      display.cableGuideScaleDesktop = Math.min(200, Math.max(MIN_GUIDE_SIZE, Math.round(old / 5) * 5));
    }
    delete display.cableGuideScale;
    return config;
  },
  // 4 -> 5: the volume leveler's target became the house level, which has to sit below most shows
  // (playback/leveler-model.js). An old target (up to -16 LUFS) asked for shows to be raised past
  // what the player can do and leveled almost nothing, so it goes back to Auto.
  4: (config) => {
    delete config.audioLevelerTarget;
    return config;
  },
};

/**
 * Run once per applyConfigDefaults() call, before its own field-by-field
 * defaulting — a config with no schemaVersion yet (every config that
 * predates this scaffold) starts at 0 and walks forward through any
 * registered migrations before landing on CONFIG_SCHEMA_VERSION. Mutates
 * and returns the same object, matching applyConfigDefaults' own contract.
 * @param {object} config The app config (S.config, the contents of channels.json).
 * @returns {object} The same config object, migrated and stamped with `CONFIG_SCHEMA_VERSION`.
 */
export function runConfigMigrations(config) {
  let version = Number.isInteger(config.schemaVersion) ? config.schemaVersion : 0;
  if (version > CONFIG_SCHEMA_VERSION) {
    // A config saved by a newer app version than this one — don't guess at
    // reversing anything; leave it untouched and let the rest of
    // applyConfigDefaults' existing null-checks paper over whatever a
    // downgrade doesn't understand, same as it always has.
    console.error(`config.json is schema v${version}, newer than this app version supports (v${CONFIG_SCHEMA_VERSION}) — leaving it as-is`);
    return config;
  }
  while (version < CONFIG_SCHEMA_VERSION) {
    const migrate = MIGRATIONS[version];
    if (migrate) config = migrate(config);
    version += 1;
  }
  config.schemaVersion = CONFIG_SCHEMA_VERSION;
  return config;
}
