// The one JOBS list (renderer/js/library/jobs.js, docs/design/20 C13.7): analysis, splits and exports
// from every page in one registry.
const test = require('node:test');
const assert = require('node:assert/strict');
const fx = require('./helpers/schedule-fixtures.js');

test('jobs: added, updated, finished and listed live first, then newest finished', async () => {
  const jobs = await fx.load('library/jobs.js');
  jobs.resetJobs();
  let changes = 0;
  const stop = jobs.onJobsChange(() => { changes += 1; });
  const a = jobs.addJob({ kind: 'analysis', label: 'Read a tape' });
  const b = jobs.addJob({ kind: 'export', label: 'Export a tape', state: 'waiting', ahead: 1, queue: 'q' });
  const c = jobs.addJob({ kind: 'split', label: 'Split', queue: 'q' });
  jobs.updateJob(a.id, { progress: { current: 2, total: 4 }, status: 'Reading 2 of 4' });
  jobs.logJob(a.id, 'one line');
  assert.equal(jobs.jobsList()[0].status, 'Reading 2 of 4');
  assert.deepEqual(jobs.jobsList()[0].lines, ['one line']);
  jobs.finishJob(c.id, { out: 'out/folder' });
  assert.equal(jobs.jobsList().find((j) => j.id === b.id).ahead, 0, 'a waiting job of the same queue moves up');
  jobs.finishJob(a.id, { error: 'no ffmpeg' });
  assert.deepEqual(jobs.jobsList().map((j) => [j.label, j.state]), [['Export a tape', 'waiting'], ['Read a tape', 'done'], ['Split', 'done']]);
  assert.equal(jobs.jobsList({ kind: 'split' })[0].out, 'out/folder');
  assert.ok(changes >= 6);
  stop();
  jobs.clearFinishedJobs();
  assert.deepEqual(jobs.jobsList().map((j) => j.label), ['Export a tape']);
  assert.equal(jobs.addJob({ kind: 'nonsense', label: 'x' }).kind, 'analysis', 'an unknown kind is analysis');
});

test('jobs: an upsert keeps one entry per id, cancel asks the job, runAsJob lists the outcome', async () => {
  const jobs = await fx.load('library/jobs.js');
  jobs.resetJobs();
  let asked = 0;
  jobs.addJob({ id: 'splicer-7', kind: 'split', label: 'Split', state: 'waiting', cancel: () => { asked += 1; } });
  jobs.addJob({ id: 'splicer-7', state: 'running', status: 'Splitting…' });
  assert.equal(jobs.jobsList().length, 1);
  assert.equal(jobs.jobsList()[0].label, 'Split', 'an upsert keeps what it doesn’t name');
  assert.equal(jobs.cancelJob('splicer-7'), true);
  assert.equal(asked, 1);
  assert.equal(jobs.jobsList()[0].status, 'Stopping…');
  jobs.addJob({ id: 'splicer-7', state: 'done', cancelled: true });
  assert.ok(jobs.jobsList()[0].endedAt, 'finishing through an upsert stamps the end');
  assert.equal(jobs.cancelJob('splicer-7'), false, 'a finished job can’t be cancelled');
  assert.equal(await jobs.runAsJob({ kind: 'analysis', label: 'Learn a show' }, async () => 42), 42);
  await assert.rejects(jobs.runAsJob({ kind: 'analysis', label: 'Broken' }, async () => { throw new Error('boom'); }), /boom/);
  const byLabel = Object.fromEntries(jobs.jobsList().map((j) => [j.label, j]));
  assert.equal(byLabel['Learn a show'].state, 'done');
  assert.equal(byLabel.Broken.error, 'boom');
});

test('jobs: finished jobs past the limit fall off, oldest first', async () => {
  const jobs = await fx.load('library/jobs.js');
  jobs.resetJobs();
  for (let i = 0; i < jobs.KEEP_FINISHED + 5; i += 1) {
    const j = jobs.addJob({ kind: 'analysis', label: `file ${i}` });
    jobs.finishJob(j.id);
  }
  const left = jobs.jobsList();
  assert.equal(left.length, jobs.KEEP_FINISHED);
  assert.ok(!left.some((j) => j.label === 'file 0'), 'the oldest went first');
});
