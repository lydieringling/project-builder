import assert from 'node:assert/strict';
import { buildPlanRows, comparePlanRows, planPersonOptions } from '../src/components/plan/planRows.ts';

const owner = (user_id, display_name, username) => ({ user_id, display_name, username });
const project = (id, name, progress, end_date) => ({ id, name, progress, end_date, status: 'in_progress', owner: null });
const task = (id, project_id, parent_id, progress, name = id) => ({
  id, project_id, parent_id, progress, name, owner: null, members: [],
});
const payload = {
  projects: [project('p2', 'Beta', null, null), project('p1', 'Alpha', 0, '2026-10-20')],
  tasks: [
    task('a', 'p1', null, 80),
    task('a2', 'p1', 'a', 90),
    task('deep', 'p1', 'a2', 70, 'only match'),
    task('b', 'p1', null, 15),
    task('tied', 'p1', null, 15),
    task('orphan', 'p2', 'unseen', 50),
    task('child', 'p2', 'orphan', 30),
    task('grandchild', 'p2', 'child', 30),
    task('out-of-scope', 'private', null, 100),
  ],
};
const ids = (rows) => rows.map(({ id }) => id);
const defaultRows = buildPlanRows(payload);
assert.deepEqual(ids(defaultRows), ['p2', 'orphan', 'child', 'grandchild', 'p1', 'a', 'a2', 'deep', 'b', 'tied']);
assert.deepEqual(defaultRows.map(({ sequence }) => sequence), ['1', '1.1', '1.1.1', '1.1.1.1', '2', '2.1', '2.1.1', '2.1.1.1', '2.2', '2.3']);
const byProgress = (descending) => (left, right) => comparePlanRows(left, right, 'progress', descending);
const sortedRows = buildPlanRows(payload, undefined, byProgress(false));
assert.deepEqual(ids(sortedRows),
  ['p1', 'b', 'tied', 'a', 'a2', 'deep', 'p2', 'orphan', 'child', 'grandchild']);
assert.deepEqual(sortedRows.map(({ sequence }) => sequence), ['1', '1.1', '1.2', '1.3', '1.3.1', '1.3.1.1', '2', '2.1', '2.1.1', '2.1.1.1']);
assert.deepEqual(ids(buildPlanRows(payload, undefined, byProgress(true))),
  ['p1', 'a', 'a2', 'deep', 'b', 'tied', 'p2', 'orphan', 'child', 'grandchild']);
assert.deepEqual(ids(buildPlanRows(payload, ({ id }) => id === 'deep')), ['p1', 'a', 'a2', 'deep']);
assert.deepEqual(buildPlanRows(payload, ({ id }) => id === 'grandchild').map(({ id, depth, sequence }) => [id, depth, sequence]),
  [['p2', 0, '1'], ['orphan', 1, '1.1'], ['child', 2, '1.1.1'], ['grandchild', 3, '1.1.1.1']]);
assert.deepEqual(buildPlanRows(payload, ({ id }) => id === 'a2' || id === 'tied').map(({ sequence }) => sequence),
  ['1', '1.1', '1.1.1', '1.2']);
assert.deepEqual(ids(buildPlanRows(payload, ({ id }) => id === 'p1')), ['p1']);
assert.deepEqual(planPersonOptions([null, owner('a', '同名', 'a'), owner('b', '同名', 'b'), owner('b', '同名', 'b')]), [
  { value: 'a', label: '同名（a）' },
  { value: 'b', label: '同名（b）' },
]);
const longPage = { projects: [payload.projects[0]], tasks: Array.from({ length: 125 }, (_, i) => task(String(i), 'p2', null, 0)) };
assert.equal(buildPlanRows(longPage).at(-1)?.sequence, '1.125');
console.log('Plan row model: 11 checks passed');
