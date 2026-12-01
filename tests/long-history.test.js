const test = require('node:test');
const assert = require('node:assert/strict');
const { createInitialState } = require('../miniprogram/services/repositories/initial-state');
const { createLocalStateStore, STORAGE_KEY } = require('../miniprogram/services/repositories/local-state');
const { createLocalRepository } = require('../miniprogram/services/repositories/local-repository');
const { createBackupService } = require('../miniprogram/services/local-backup');
const { taskSnapshot } = require('../miniprogram/domain/family');

test('one-year two-child full history survives backup, restore and pagination above 1 MB', async () => {
  const state = createInitialState();
  for (let day = 0; day < 365; day++) {
    const businessDate = new Date(Date.UTC(2025, 0, 1) + day * 86400000).toISOString().slice(0, 10);
    const completedAt = businessDate + 'T08:00:00.000Z';
    for (const child of state.children) {
      for (const task of state.tasks) {
        const completionId = [child.childId, task.taskId, businessDate].join(':');
        const row = { completionId, familyId: state.familyId, childId: child.childId, taskId: task.taskId, taskSnapshot: taskSnapshot(task),
          businessDate, actorId: 'local-parent', actorType: 'parent', source: 'local', requestId: completionId, completedAt };
        state.completions.push(row);
        state.pointLedger.push({ ledgerId: 'ledger:' + completionId, familyId: row.familyId, childId: row.childId,
          delta: 1, sourceType: 'task_completion', sourceId: completionId, actorId: row.actorId, actorType: row.actorType, businessDate, createdAt: completedAt });
      }
      child.pointBalance += state.tasks.length;
      child.dailyPointDate = businessDate;
      child.dailyPointBalance = state.tasks.length;
    }
  }
  function storeWith(seed) {
    const records = new Map(seed ? [[STORAGE_KEY, seed]] : []);
    return createLocalStateStore({ get: key => records.get(key), has: key => records.has(key), set: (key, value) => records.set(key, value) });
  }
  const start = performance.now();
  const source = storeWith(state);
  const backup = createBackupService(source);
  const health = backup.getStorageHealth();
  assert.equal(health.status, 'healthy');
  assert.ok(health.bytes > 1024 * 1024);
  const file = backup.exportBackup();
  const annual = backup.exportAnnualBackup();
  assert.equal(annual.files.length, 2);
  assert.equal(annual.files[1].id, '2025');
  assert.equal(backup.inspectAnnualBackup(annual.files.map(row => row.text)).completionCount, 7300);
  const target = storeWith();
  assert.equal(JSON.parse(file).data.completions.length, 7300);
  createBackupService(target).restoreAnnualBackup(annual.files.map(row => row.text));
  const repo = createLocalRepository(target);
  const result = await repo.getHistory({ childId: 'child-1', kind: 'ledger', offset: 3600, limit: 100 });
  assert.equal(result.total, 3650);
  assert.equal(result.rows.length, 50);
  assert.ok(result.rows.every(row => row.childId === 'child-1'));
  const boot = await repo.bootstrap();
  assert.equal(boot.children[0].pointBalance, 3650);
  assert.equal(boot.children[1].pointBalance, 3650);
  assert.equal(JSON.parse(createBackupService(target).exportBackup()).data.completions.length, 7300);
  console.log('Synthetic 1-year snapshot: ' + (health.bytes / (1024 * 1024)).toFixed(2) + ' MiB, desktop test ' + Math.round(performance.now() - start) + ' ms');
});
