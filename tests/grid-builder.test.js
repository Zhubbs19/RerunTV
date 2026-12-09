// Building a whole grid (docs/design/20 phase 10, core/grid-builder.js): programs sorted by what they are,
// Convert to grid and the station styles with their era's formats, and presets that build a grid.
const test = require('node:test');
const assert = require('node:assert/strict');
const fx = require('./helpers/schedule-fixtures.js');

const at = (day, h, m = 0) => new Date(2026, 11, day, h, m, 0, 0).getTime(); // 2026-12-07 is a Monday
const show = (folder, n, minutes) => Array.from({ length: n }, (_, i) => ({ path: `/tv/${folder}/${folder} S01E${String(i + 1).padStart(2, '0')}.mkv`, duration: minutes * 60 + 5, title: `${folder} ${i + 1}` }));
const lineup = () => [
  ...show('Harbor', 10, 22), ...show('Bayside', 8, 23), ...show('Corner Store', 6, 21),
  ...show('Night Court', 6, 46), ...show('Precinct', 5, 44),
  ...show('Films', 3, 101),
  ...show('Looney Toons', 12, 7), ...show('Cartoon Hour', 8, 22),
  { path: '/tv/stray/one.mkv', duration: 1300 },
];

test('programs: what each is, from its episodes’ lengths', async () => {
  const b = await fx.load('core/grid-builder.js');
  assert.deepEqual(b.programKind(show('a', 3, 22)).kind, 'half');
  assert.deepEqual(b.programKind(show('a', 3, 47)), { kind: 'hour', minutes: 60, medianS: 47 * 60 + 5 });
  assert.equal(b.programKind(show('a', 3, 101)).minutes, 150, 'a 101-minute film needs two and a half hours');
  assert.equal(b.programKind(show('a', 3, 92)).minutes, 120);
  assert.equal(b.programKind(show('a', 3, 6)).kind, 'short');
  const programs = b.bookablePrograms({ number: 3, files: lineup() });
  assert.ok(!programs.some((p) => p.label === 'stray'), 'one stray file is left to the loop');
  assert.equal(programs.find((p) => p.label === 'Cartoon Hour').kids, true);
  assert.equal(programs.find((p) => p.label === 'Harbor').kids, false);
});

test('convert: strips in the afternoon, hour shows in prime time, movies on weekend nights', async () => {
  const b = await fx.load('core/grid-builder.js');
  const ch = { number: 3, files: lineup() };
  const { slots, left } = b.buildGrid(ch, 'convert', { era: '1990s', from: '2026-12-07' });
  const by = (label) => slots.filter((s) => s.label === label);
  assert.deepEqual(by('Harbor').map((s) => [s.days.join(''), s.start, s.length, s.format]), [['12345', '16:00', 30, 'sitcom-1990s']]);
  assert.equal(by('Bayside')[0].start, '16:30');
  assert.deepEqual(by('Night Court').map((s) => [s.days.join(''), s.start, s.length, s.format]), [['1', '21:00', 60, 'drama-1990s']]);
  assert.deepEqual(by('Films').map((s) => [s.days.join(''), s.start, s.length]), [['6', '20:00', 150]]);
  assert.ok(left.includes('Looney Toons'), 'shorts stay in the loop');
  slots.forEach((s) => assert.equal(s.rotation.from, '2026-12-07'));
  const ids = slots.map((s) => s.id);
  assert.equal(new Set(ids).size, ids.length, 'unique ids');
  // The grid airs: a Monday at 4:10 is the first strip.
  const m = await fx.modules();
  const gridded = { ...fx.channel(3, { anchor: at(7, 0), files: lineup() }), grid: { slots } };
  fx.use(m, fx.config({ channels: [gridded] }));
  const src = m.schedule.resolveActiveSource(gridded, at(7, 16, 10));
  assert.equal(src.files[0].title, 'Harbor 1');
});

test('station styles: an affiliate in 1980s formats, Saturday cartoons, cable classics all day, a movie channel', async () => {
  const b = await fx.load('core/grid-builder.js');
  const ch = { number: 3, files: lineup() };
  const aff = b.buildGrid(ch, 'affiliate-1985', {}).slots;
  assert.ok(aff.every((s) => !s.format || /1980s|movie-/.test(s.format)), 'the era’s formats');
  assert.ok(aff.some((s) => s.days.join('') === '0' && s.start === '19:00'), 'Sunday prime time starts at 7');
  assert.equal(aff.find((s) => s.label === 'Harbor').start, '15:00');

  const kids = b.buildGrid(ch, 'kids-saturday-1995', {}).slots;
  assert.deepEqual(kids.map((s) => [s.label, s.days.join(''), s.start, s.format]), [['Cartoon Hour', '6', '07:00', 'kids-1990s']]);

  const cable = b.buildGrid(ch, 'cable-classics-1998', {}).slots;
  assert.ok(cable.every((s) => s.days.length === 7));
  const minutes = cable.reduce((sum, s) => sum + s.length, 0);
  assert.ok(minutes >= 24 * 60 && minutes < 25 * 60, `a whole day from 6 a.m. (${minutes} min)`);
  assert.equal(cable[0].start, '06:00');
  assert.ok(cable.filter((s) => s.length === 30).every((s) => s.format === 'cable-rerun'));

  const movies = b.buildGrid(ch, 'movie-channel-2005', {}).slots;
  assert.deepEqual(movies.map((s) => s.start), ['18:00', '20:30', '23:00', '01:30'], 'none runs past 6 a.m.');
  assert.ok(movies.every((s) => s.length === 150 && s.format === 'movie-150' && s.rotation.order === 'shuffle'));

  assert.deepEqual(b.buildGrid({ number: 4, files: show('x', 3, 22) }, 'movie-channel-2005').slots, [], 'nothing fits');
  assert.throws(() => b.buildGrid(ch, 'nope'), /No grid style/);
});

test('presets that build a grid', async () => {
  const builder = await fx.load('library/channel-builder.js');
  const template = builder.BUILTIN_TEMPLATES.find((t) => t.id === 'affiliate-1985');
  const items = {};
  lineup().forEach((f, i) => {
    const kind = f.duration > 70 * 60 ? 'movie' : 'episode';
    items[`i${i}`] = { id: `i${i}`, ref: f.path, title: f.title || 'x', duration: f.duration, kind };
  });
  const resolved = builder.resolveTemplate(template, { items });
  assert.equal(resolved.ready, true);
  const { channel } = builder.compilePreset(resolved, { number: 85, atMs: at(7, 12) });
  assert.ok(channel.grid && channel.grid.slots.length > 3);
  assert.ok(channel.grid.slots.every((s) => s.rotation.from === '2026-12-07'));
  assert.throws(() => builder.validateTemplate({ ...template, grid: { style: 'nope' } }), /unknown style/);
  assert.throws(() => builder.validateTemplate({ ...template, grid: { style: 'convert', era: '1850s' } }), /unknown era/);
});

test('a movie slot’s format follows its length', async () => {
  const b = await fx.load('core/grid-builder.js');
  const { slots } = b.buildGrid({ number: 3, files: [...show('Epics', 3, 150), ...show('Harbor', 4, 22)] }, 'convert', {});
  assert.deepEqual(slots.filter((s) => s.label === 'Epics').map((s) => [s.length, s.format]), [[180, 'movie-180']]);
});
