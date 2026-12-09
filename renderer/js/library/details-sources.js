// Where the importer looks things up (docs/design/20 C12 step 5 and C12.1 OCR). Plugins register here
// through ctx.library (ctx v13): a details source answers "which series or movie is this, and what are
// its episodes"; a text reader reads the words on a title card's frames. Core never reaches the internet
// itself, so online lookups stay opt-in through the plugins and their internet approval.

const detailSources = new Map();
const textReaders = new Map();

/**
 * Registers a details source (a metadata plugin).
 * @param {object} source The source.
 * @param {string} source.id Its id (the plugin's).
 * @param {string} source.label Its name, for the page.
 * @param {Function} [source.findSeries] `async (name) => [{ id, name, year?, genres? }]`, best first.
 * @param {Function} [source.episodes] `async (seriesId) => [{ season, number, name, summary? }]`.
 * @param {Function} [source.findMovie] `async (title, year) => [{ id, title, year?, genres?, overview? }]`, best first.
 * @returns {Function} Unregisters it.
 */
export function registerDetailsSource(source) {
  if (!source || typeof source.id !== 'string' || !source.id) throw new Error('A details source needs an id.');
  detailSources.set(source.id, { label: source.id, ...source });
  return () => { if (detailSources.get(source.id) && detailSources.get(source.id).findSeries === source.findSeries) detailSources.delete(source.id); };
}

/**
 * Registers a title-card text reader (an `ocr` plugin).
 * @param {object} reader The reader.
 * @param {string} reader.id Its id.
 * @param {string} reader.label Its name, for the setting.
 * @param {Function} reader.read `async ({ path }) => Array<string>`: the lines read in one PNG frame.
 * @returns {Function} Unregisters it.
 */
export function registerTextReader(reader) {
  if (!reader || typeof reader.id !== 'string' || typeof reader.read !== 'function') throw new Error('A text reader needs an id and a read function.');
  textReaders.set(reader.id, { label: reader.id, ...reader });
  return () => { if (textReaders.get(reader.id) === reader || textReaders.get(reader.id).read === reader.read) textReaders.delete(reader.id); };
}

/**
 * The registered details sources.
 * @returns {Array<object>} Sources, in the order they registered.
 */
export function detailsSources() {
  return [...detailSources.values()];
}

/**
 * The registered text readers.
 * @returns {Array<object>} Readers.
 */
export function textReaderList() {
  return [...textReaders.values()];
}

/**
 * Forgets every registration (tests).
 */
export function clearSources() {
  detailSources.clear();
  textReaders.clear();
}
