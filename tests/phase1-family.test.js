const test = require('node:test');
const assert = require('node:assert/strict');
const { createLocalRepository } = require('../miniprogram/services/repositories/local-repository');
const { createLocalStateStore, STORAGE_KEY } = require('../miniprogram/services/repositories/local-state');
const { createBackupService } = require('../miniprogram/services/local-backup');
const { getLocalBusinessDate } = require('../miniprogram/utils/date');
const { nextDate, taskAvailable } = require('../miniprogram/domain/family');

function harness() {
  const records = new Map(); let fail = false, writes = 0;
  const store = createLocalStateStore({
    get: (key) => records.get(key), has: (key) => records.has(key),
    set(key, value) { if (fail && key === STORAGE_KEY) throw Error('STORAGE_FAILURE'); records.set(key, JSON.parse(JSON.stringify(value))); writes++; }
  });
  return { repo: createLocalRepository(store), backup: createBackupService(store), records, snapshot: () => JSON.parse(JSON.stringify(records.get(STORAGE_KEY))),
    setFail: (value) => { fail = value; }, writes: () => writes };
}
const child1 = 'child-1', child2 = 'child-2';
const today = () => getLocalBusinessDate();
const check = (h, childId = child1, taskId = 'task_wakeup', requestId) => h.repo.checkInTask({ childId, taskId, requestId });
const adjustment = (h, childId, delta, id) => h.repo.correction({ childId, requestId: id, kind: 'adjustment', delta, reason: '核对后调整' });

test('task schedule enforces scope, future date, weekdays and enabled state in the command, not just UI', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date('2026-12-01T04:00:00Z') });
  const h = harness();
  await h.repo.bootstrap();
  const { task } = await h.repo.manageTasks({ action: 'save', title: '练习钢琴', icon: '🎹', applicableChildIds: [child1],
    effectiveFrom: '2026-12-02', repeat: 'weekly', weekdays: [3], enabled: true });
  assert.equal((await h.repo.getDashboard(child1)).tasks.some((row) => row.taskId === task.taskId), false);
  await assert.rejects(check(h, child1, task.taskId), /TASK_NOT_AVAILABLE/);
  t.mock.timers.tick(86400000);
  assert.equal((await h.repo.getDashboard(child1)).tasks.some((row) => row.taskId === task.taskId), true);
  assert.equal((await h.repo.getDashboard(child2)).tasks.some((row) => row.taskId === task.taskId), false);
  await assert.rejects(check(h, child2, task.taskId), /TASK_NOT_AVAILABLE/);
  const completion = await check(h, child1, task.taskId);
  assert.equal(completion.completion.taskSnapshot.title, '练习钢琴');
  await h.repo.manageTasks({ action: 'save', taskId: task.taskId, title: '钢琴新名称', icon: '🎵', applicableChildIds: [child1],
    effectiveFrom: '2026-12-02', repeat: 'weekly', weekdays: [3], enabled: true });
  await h.repo.manageTasks({ action: 'toggle', taskId: task.taskId });
  await assert.rejects(check(h, child1, task.taskId), /TASK_NOT_AVAILABLE/);
  await h.repo.manageTasks({ action: 'delete', taskId: task.taskId });
  assert.equal((await h.repo.manageTasks({ action: 'list' })).tasks.some((row) => row.taskId === task.taskId), false);
  const history = await h.repo.getHistory({ childId: child1, kind: 'completions' });
  assert.equal(history.rows[0].taskSnapshot.title, '练习钢琴');
  assert.equal(h.snapshot().children[0].pointBalance, 1);
  assert.equal(JSON.parse(h.backup.exportBackup()).data.completions.length, 1);
});

test('task validation and ordering: invalid dates, scope and recurrence never commit', async () => {
  const h = harness();
  const initial = await h.repo.bootstrap();
  const good = { action: 'save', title: '任务', icon: '⭐', applicableChildIds: [child1], effectiveFrom: today(), repeat: 'daily' };
  const before = h.writes();
  await assert.rejects(h.repo.manageTasks({ ...good, applicableChildIds: [] }), /INVALID_TASK_CHILDREN/);
  await assert.rejects(h.repo.manageTasks({ ...good, effectiveFrom: '2026-02-30' }), /INVALID_TASK_DATE/);
  await assert.rejects(h.repo.manageTasks({ ...good, repeat: 'weekly', weekdays: [] }), /INVALID_TASK_REPEAT/);
  assert.equal(h.writes(), before);
  await h.repo.manageTasks({ action: 'move', taskId: initial.tasks[1].taskId, direction: -1 });
  const list = await h.repo.manageTasks({ action: 'list' });
  assert.equal(list.tasks[0].taskId, initial.tasks[1].taskId);
  assert.equal(taskAvailable({ enabled: true, repeat: 'weekly', weekdays: [7] }, child1, '2026-12-06'), true);
  assert.equal(nextDate('2026-12-31'), '2027-01-01');
});

test('mode switching takes effect next day, no balance reset or retroactive change', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date('2026-12-01T15:59:00Z') });
  const h = harness();
  const initial = await h.repo.bootstrap();
  for (const task of initial.tasks) await check(h, child1, task.taskId);
  await h.repo.setPointMode({ pointMode: 'daily' });
  assert.equal((await h.repo.getRewards(child1)).familySettings.pointMode, 'cumulative');
  assert.equal((await h.repo.bootstrap()).familySettings.pendingPointMode.effectiveDate, '2026-12-02');
  await h.repo.setPointMode({ pointMode: 'cumulative' });
  assert.equal((await h.repo.bootstrap()).familySettings.pendingPointMode, undefined);
  await h.repo.setPointMode({ pointMode: 'daily' });
  t.mock.timers.tick(60000);
  assert.equal((await h.repo.getRewards(child1)).familySettings.pointMode, 'daily');
  assert.equal((await h.repo.getRewards(child1)).points.points, 0);
  assert.equal(h.snapshot().children[0].pointBalance, 10);
  for (const task of initial.tasks.slice(0, 7)) await check(h, child1, task.taskId);
  const draw = await h.repo.drawPrize({ childId: child1, requestId: 'switch-mode-draw' });
  assert.equal(draw.record.pointMode, 'daily');
  assert.equal(h.snapshot().children[0].pointBalance, 10);
  await h.repo.setPointMode({ pointMode: 'cumulative' });
  assert.equal((await h.repo.getDashboard(child1)).familySettings.pointMode, 'daily');
  assert.equal(JSON.parse(h.backup.exportBackup()).data.familySettings.pendingPointMode.effectiveDate, '2026-12-03');
});

test('correction is append-only, idempotent, and permits new valid check-in after reversal', async () => {
  const h = harness();
  const first = await check(h, child1, 'task_wakeup', 'old-check');
  const options = { childId: child1, requestId: 'reverse-one', kind: 'reversal', completionId: first.completion.completionId, reason: '误勾选' };
  const original = h.snapshot().completions[0];
  const result = await h.repo.correction(options);
  assert.equal(result.alreadyApplied, false);
  assert.equal((await h.repo.correction(options)).alreadyApplied, true);
  assert.equal((await h.repo.correction({ ...options, requestId: 'reverse-two' })).alreadyApplied, true);
  assert.deepEqual(h.snapshot().completions[0], original);
  assert.equal(h.snapshot().pointLedger.length, 2);
  assert.equal(h.snapshot().children[0].pointBalance, 0);
  assert.equal((await h.repo.getDashboard(child1)).tasks.find((row) => row.taskId === 'task_wakeup').completed, false);
  assert.equal((await check(h, child1, 'task_wakeup', 'old-check')).reversed, true);
  const second = await check(h, child1, 'task_wakeup', 'new-check');
  assert.notEqual(second.completion.completionId, first.completion.completionId);
  assert.equal((await check(h, child1, 'task_wakeup', 'new-check')).alreadyCompleted, true);
  const history = await h.repo.getHistory({ childId: child1, kind: 'completions' });
  assert.equal(history.total, 2);
  assert.equal(history.rows.filter((row) => !row.reversal).length, 1);
  const restored = harness();
  restored.backup.restoreBackup(h.backup.exportBackup());
  assert.equal((await restored.repo.getDashboard(child1)).child.pointBalance, 1);
});

test('historical reversal preserves today earnings when cumulative points suffice and never revokes prize', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date('2026-12-01T04:00:00Z') });
  const h = harness();
  const old = await check(h);
  t.mock.timers.tick(86400000);
  await check(h);
  await h.repo.correction({ childId: child1, kind: 'reversal', completionId: old.completion.completionId, requestId: 'historical-reversal', reason: '昨天误记录' });
  const child = h.snapshot().children[0];
  assert.equal(child.pointBalance, 1);
  assert.equal(child.dailyPointBalance, 1);
  assert.equal(child.dailyPointDate, '2026-12-02');
  assert.equal(JSON.parse(h.backup.exportBackup()).data.corrections[0].originalBusinessDate, '2026-12-01');
});

test('manual adjustments and reversals enforce child isolation, reason, nonnegative balance and rollback', async () => {
  const h = harness();
  const first = await check(h);
  await assert.rejects(h.repo.correction({ childId: child2, kind: 'reversal', completionId: first.completion.completionId, requestId: 'wrong', reason: '错' }), /COMPLETION_NOT_FOUND/);
  await assert.rejects(h.repo.correction({ childId: child1, kind: 'adjustment', requestId: 'bad', delta: 2, reason: '' }), /INVALID_CORRECTION_REASON/);
  await assert.rejects(adjustment(h, child1, -2, 'negative'), /INSUFFICIENT_POINTS/);
  await adjustment(h, child1, 2, 'add-two');
  assert.equal((await adjustment(h, child1, 2, 'add-two')).alreadyApplied, true);
  await assert.rejects(adjustment(h, child1, 3, 'add-two'), /CORRECTION_REQUEST_CONFLICT/);
  const before = h.snapshot();
  h.setFail(true);
  await assert.rejects(adjustment(h, child1, -1, 'commit-fail'), /STORAGE_FAILURE/);
  assert.deepEqual(h.snapshot(), before);
  h.setFail(false);
  await adjustment(h, child1, -1, 'commit-fail');
  assert.equal(h.snapshot().children[0].pointBalance, 2);
  assert.equal(h.snapshot().children[1].pointBalance, 0);
  assert.equal((await h.repo.getHistory({ childId: child2, kind: 'ledger' })).total, 0);
  assert.equal(JSON.parse(h.backup.exportBackup()).data.corrections.length, 2);
});

test('cannot reverse points already spent when no balance remains; draw record stays immutable', async () => {
  const h = harness();
  const first = await check(h);
  await h.repo.managePrizes({ action: 'settings', childId: child1, cumulativeDrawCost: 1 });
  await h.repo.drawPrize({ childId: child1, requestId: 'spent' });
  const before = h.snapshot();
  await assert.rejects(h.repo.correction({ childId: child1, kind: 'reversal', completionId: first.completion.completionId, requestId: 'undo-spent', reason: '误记' }), /INSUFFICIENT_POINTS/);
  assert.deepEqual(h.snapshot(), before);
});

test('history query pages all entries and filters dates/children; backup includes every row', async () => {
  const h = harness();
  await h.repo.bootstrap();
  for (let i = 0; i < 34; i++) await adjustment(h, child1, 1, 'adjust-' + i);
  await adjustment(h, child2, 1, 'other');
  const first = await h.repo.getHistory({ childId: child1, kind: 'ledger', limit: 30 });
  const second = await h.repo.getHistory({ childId: child1, kind: 'ledger', limit: 30, offset: 30 });
  assert.equal(first.total, 34);
  assert.equal(first.hasMore, true);
  assert.equal(second.hasMore, false);
  assert.equal(new Set(first.rows.concat(second.rows).map((row) => row.ledgerId)).size, 34);
  assert.equal((await h.repo.getHistory({ childId: child1, kind: 'corrections', from: '2000-01-01', to: '2000-01-02' })).total, 0);
  assert.equal(JSON.parse(h.backup.exportBackup()).data.corrections.length, 35);
});

test('version 1 backup upgrades snapshots without rewriting historical identities or balances', async () => {
  const source = harness();
  await check(source);
  const old = JSON.parse(source.backup.exportBackup());
  old.data.schemaVersion = 1;
  delete old.data.corrections;
  old.data.tasks.forEach((task) => { delete task.applicableChildIds; delete task.effectiveFrom; delete task.repeat; delete task.weekdays; });
  old.data.completions.forEach((row) => delete row.taskSnapshot);
  const target = harness();
  target.backup.restoreBackup(JSON.stringify(old));
  const next = target.snapshot();
  assert.equal(next.schemaVersion, 2);
  assert.equal(next.completions[0].completionId, old.data.completions[0].completionId);
  assert.equal(next.completions[0].taskSnapshot.legacy, true);
  assert.deepEqual(next.pointLedger, old.data.pointLedger);
  assert.equal(next.children[0].pointBalance, 1);
  assert.equal(next.tasks[0].applicableChildIds.length, 2);
});

test('prize order is persisted without affecting recorded prize results', async () => {
  const h = harness();
  const data = await h.repo.managePrizes({ action: 'list', childId: child1 });
  await h.repo.managePrizes({ action: 'move', childId: child1, prizeId: data.prizes[1].prizeId, direction: -1 });
  assert.equal((await h.repo.managePrizes({ action: 'list', childId: child1 })).prizes[0].prizeId, data.prizes[1].prizeId);
});

test('annual backup rejects missing, modified and mixed-batch files before writing', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date('2025-12-31T12:00:00Z') });
  const h = harness();
  await check(h);
  t.mock.timers.tick(86400000);
  await check(h);
  const backup = h.backup.exportAnnualBackup();
  const texts = backup.files.map(row => row.text);
  assert.equal(texts.length, 3);
  const target = harness();
  await target.repo.bootstrap();
  const before = target.snapshot();
  assert.throws(() => target.backup.restoreAnnualBackup(texts.slice(0, 2)), /ANNUAL_BACKUP_INCOMPLETE/);
  const tampered = JSON.parse(texts[2]);
  tampered.part.rows.completions[0].row.taskSnapshot.title = '伪改';
  assert.throws(() => target.backup.restoreAnnualBackup([texts[0], texts[1], JSON.stringify(tampered)]), /INVALID_ANNUAL_BACKUP/);
  const other = h.backup.exportAnnualBackup().files.map(row => row.text);
  assert.throws(() => target.backup.restoreAnnualBackup([texts[0], texts[1], other[2]]), /ANNUAL_BACKUP_MIXED_BATCH/);
  assert.deepEqual(target.snapshot(), before);
  target.backup.restoreAnnualBackup([texts[2], texts[0], texts[1]]);
  assert.equal(target.snapshot().children[0].pointBalance, 2);
  assert.equal(target.snapshot().completions.length, 2);
});
