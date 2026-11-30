// The RerunTV file picker's pure helpers (picker/file-picker.js, docs/design/15 §5):
// sizes, lengths, joining a path, and a free "keep both" name. No DOM, so
// node:test covers them.

/**
 * A size in bytes as a short readable figure.
 * @param {number} bytes The size.
 * @returns {string} e.g. `1.4 GB`.
 */
export function formatSize(bytes) {
  if (!Number.isFinite(bytes) || bytes <= 0) return '';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let n = bytes;
  let i = 0;
  while (n >= 1024 && i < units.length - 1) { n /= 1024; i += 1; }
  return `${n >= 10 || i === 0 ? Math.round(n) : n.toFixed(1)} ${units[i]}`;
}

/**
 * A length in seconds as h:mm:ss or m:ss.
 * @param {number} seconds The length.
 * @returns {string} The length, or '' when unknown.
 */
export function formatLength(seconds) {
  if (!Number.isFinite(seconds) || seconds <= 0) return '';
  const s = Math.round(seconds);
  const hh = Math.floor(s / 3600);
  const mm = Math.floor((s % 3600) / 60);
  const ss = String(s % 60).padStart(2, '0');
  return hh ? `${hh}:${String(mm).padStart(2, '0')}:${ss}` : `${mm}:${ss}`;
}

/**
 * Joins a folder and a name with the folder's own separator.
 * @param {string} dir The folder.
 * @param {string} name The name.
 * @returns {string} The path.
 */
export function joinPath(dir, name) {
  const sep = dir.includes('\\') || /^[A-Za-z]:/.test(dir) ? '\\' : '/';
  return dir.endsWith(sep) ? `${dir}${name}` : `${dir}${sep}${name}`;
}

/**
 * A free name next to the ones taken: "Show (2).json" for "Show.json".
 * @param {string} name The wanted name.
 * @param {Set<string>} taken Lower-cased names already in the folder.
 * @returns {string} A name not in `taken`.
 */
export function keepBothName(name, taken) {
  const dot = name.lastIndexOf('.');
  const stem = dot > 0 ? name.slice(0, dot) : name;
  const ext = dot > 0 ? name.slice(dot) : '';
  for (let n = 2; n < 1000; n += 1) {
    const candidate = `${stem} (${n})${ext}`;
    if (!taken.has(candidate.toLowerCase())) return candidate;
  }
  return `${stem} (${Date.now()})${ext}`; // UI fallback only, never compared to schedule time
}
