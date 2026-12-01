const test = require('node:test');
const assert = require('node:assert/strict');
const { createLocalRepository } = require('../miniprogram/services/repositories/local-repository');
const { createLocalStateStore, STORAGE_KEY, PRE_RESTORE_KEY } = require('../miniprogram/services/repositories/local-state');
const { assertRepository, METHODS } = require('../miniprogram/services/repositories/contract');
const { createBackupService } = require('../miniprogram/services/local-backup');
const { getLocalBusinessDate } = require('../miniprogram/utils/date');

function harness() {
  const records = new Map();
  let failKey;
  let writes = 0;
  const driver = {
    get: (key) => records.get(key),
    has: (key) => records.has(key),
    set(key, value) {
      if (key === failKey) throw new Error('SIMULATED_STORAGE_FAILURE');
      records.set(key, JSON.parse(JSON.stringify(value)));
      writes++;
    }
  };
  const store = createLocalStateStore(driver);
  return {
    records, store, driver,
    repository: createLocalRepository(store),
    backup: createBackupService(store),
    writes: () => writes,
    fail: (key) => { failKey = key; },
    snapshot: () => JSON.parse(JSON.stringify(records.get(STORAGE_KEY)))
  };
}

async function earnPoints(h, childId = 'child-1') {
  const initial = await h.repository.bootstrap();
  for (const task of initial.tasks) {
    await h.repository.checkInTask({ childId, taskId: task.taskId });
  }
}

test('contract rejects missing methods, and returned views cannot mutate persistence', async () => {
  const h = harness();
  assert.throws(() => assertRepository({}), /INVALID_REPOSITORY/);
  for (const method of METHODS) assert.equal(typeof h.repository[method], 'function');
  const first = await h.repository.bootstrap();
  first.children[0].nickname = 'not persisted';
  assert.equal((await h.repository.bootstrap()).children[0].nickname, '大宝');
  assert.equal(h.writes(), 1);
});

test('legacy local store upgrades without clearing history or changing existing IDs', async () => {
  const h = harness();
  await earnPoints(h);
  await h.repository.drawPrize({ childId: 'child-1', requestId: 'old-draw' });
  const legacy = h.snapshot();
  delete legacy.schemaVersion;
  delete legacy.revision;
  h.records.set(STORAGE_KEY, legacy);
  await h.repository.bootstrap();
  const migrated = h.snapshot();
  assert.equal(migrated.schemaVersion, 2);
  assert.equal(migrated.familyId, legacy.familyId);
  assert.deepEqual(migrated.children, legacy.children);
  assert.deepEqual(migrated.drawRecords, legacy.drawRecords);
  assert.deepEqual(migrated.pointLedger, legacy.pointLedger);
  assert.equal((await h.repository.drawPrize({ childId: 'child-1', requestId: 'old-draw' })).alreadyDrawn, true);
});

test('legacy data without reward fields receives defaults without replacing child profiles', async () => {
  const h = harness();
  await h.repository.bootstrap();
  const old = h.snapshot();
  delete old.schemaVersion;
  delete old.revision;
  delete old.prizes;
  delete old.drawRecords;
  delete old.familySettings.dailyDrawCost;
  delete old.children[0].dailyDrawDate;
  delete old.children[0].dailyDrawCount;
  old.children[0].nickname = '小朋友';
  h.records.set(STORAGE_KEY, old);
  const result = await h.repository.bootstrap();
  assert.equal(result.children[0].nickname, '小朋友');
  assert.equal(result.children[0].dailyDrawCount, 0);
  assert.equal(h.snapshot().familySettings.dailyDrawCost, 7);
  assert.equal(h.snapshot().prizes.length, 3);
});

test('check-in is atomic and idempotent, including concurrent calls', async () => {
  const h = harness();
  await h.repository.bootstrap();
  const taskId = h.snapshot().tasks[0].taskId;
  const before = h.writes();
  const [a, b] = await Promise.all([
    h.repository.checkInTask({ childId: 'child-1', taskId }),
    h.repository.checkInTask({ childId: 'child-1', taskId })
  ]);
  assert.equal(a.alreadyCompleted, false);
  assert.equal(b.alreadyCompleted, true);
  assert.equal(h.writes(), before + 1);
  assert.equal(h.snapshot().children[0].pointBalance, 1);
  assert.equal(h.snapshot().children[1].pointBalance, 0);
  assert.equal(h.snapshot().completions.length, 1);
  assert.equal(h.snapshot().pointLedger.length, 1);
});

test('a failed local write leaves check-in and draw state untouched', async () => {
  const h = harness();
  await h.repository.bootstrap();
  const before = h.snapshot();
  h.fail(STORAGE_KEY);
  await assert.rejects(h.repository.checkInTask({ childId: 'child-1', taskId: before.tasks[0].taskId }), /SIMULATED_STORAGE_FAILURE/);
  assert.deepEqual(h.snapshot(), before);
  h.fail(undefined);
  await earnPoints(h);
  const funded = h.snapshot();
  h.fail(STORAGE_KEY);
  await assert.rejects(h.repository.drawPrize({ childId: 'child-1', requestId: 'failed-draw' }), /SIMULATED_STORAGE_FAILURE/);
  assert.deepEqual(h.snapshot(), funded);
  h.fail(undefined);
  await h.repository.drawPrize({ childId: 'child-1', requestId: 'failed-draw' });
  assert.equal(h.snapshot().drawRecords.length, 1);
});

test('invalid stored data and unknown version never silently initialize', async () => {
  const h = harness();
  h.records.set(STORAGE_KEY, { unexpected: 'data' });
  await assert.rejects(h.repository.bootstrap(), /INVALID_LOCAL_DATA/);
  assert.equal(h.writes(), 0);
  assert.deepEqual(h.records.get(STORAGE_KEY), { unexpected: 'data' });
  h.records.set(STORAGE_KEY, { schemaVersion: 9 });
  await assert.rejects(h.repository.bootstrap(), /UNSUPPORTED_DATA_VERSION/);
  assert.equal(h.writes(), 0);
});

test('full backup round-trips both children, facts, balances, prizes and idempotency', async () => {
  const source = harness();
  await earnPoints(source);
  await source.repository.checkInTask({ childId: 'child-2', taskId: 'task_wakeup' });
  await source.repository.updateChildProfile({ childId: 'child-2', nickname: '小兔', avatarId: 'rabbit' });
  const draw = await source.repository.drawPrize({ childId: 'child-1', requestId: 'backup-draw' });
  const text = source.backup.exportBackup();
  const info = source.backup.inspectBackup(text);
  assert.equal(info.completionCount, 11);
  assert.equal(info.ledgerCount, 12);
  assert.equal(info.drawCount, 1);
  const target = harness();
  await target.repository.bootstrap();
  const original = target.snapshot();
  target.backup.restoreBackup(text);
  const restored = target.snapshot();
  assert.ok(restored.storageGeneration);
  delete restored.storageGeneration;
  assert.deepEqual(restored, source.snapshot());
  assert.deepEqual(JSON.parse(target.backup.exportPreviousBackup()).data, original);
  const retry = await target.repository.drawPrize({ childId: 'child-1', requestId: 'backup-draw' });
  assert.equal(retry.alreadyDrawn, true);
  assert.equal(retry.record.drawId, draw.record.drawId);
  assert.equal(target.snapshot().children[1].pointBalance, 1);
});

test('corrupt JSON, unsupported format/schema and inconsistent records cannot overwrite live data', async () => {
  const h = harness();
  await earnPoints(h);
  const before = h.snapshot();
  const text = h.backup.exportBackup();
  assert.throws(() => h.backup.restoreBackup('bad JSON'), /INVALID_BACKUP_FILE/);
  const malformed = JSON.parse(text);
  malformed.version = 9;
  assert.throws(() => h.backup.restoreBackup(JSON.stringify(malformed)), /UNSUPPORTED_BACKUP_VERSION/);
  malformed.version = 1;
  malformed.data.schemaVersion = 9;
  assert.throws(() => h.backup.restoreBackup(JSON.stringify(malformed)), /UNSUPPORTED_DATA_VERSION/);
  malformed.data.schemaVersion = 2;
  malformed.data.children[0].pointBalance++;
  assert.throws(() => h.backup.restoreBackup(JSON.stringify(malformed)), /INVALID_LOCAL_DATA/);
  malformed.data.children[0].pointBalance--;
  malformed.data.children[0].dailyPointBalance--;
  assert.throws(() => h.backup.restoreBackup(JSON.stringify(malformed)), /INVALID_LOCAL_DATA/);
  malformed.data.children[0].dailyPointBalance++;
  malformed.data.pointLedger.pop();
  assert.throws(() => h.backup.restoreBackup(JSON.stringify(malformed)), /INVALID_LOCAL_DATA/);
  assert.deepEqual(h.snapshot(), before);
  assert.equal(h.records.has(PRE_RESTORE_KEY), false);
});

test('restore refuses to overwrite if recovery copy or live commit fails', async () => {
  const source = harness();
  await earnPoints(source);
  const text = source.backup.exportBackup();
  const target = harness();
  await target.repository.bootstrap();
  const before = target.snapshot();
  target.fail(PRE_RESTORE_KEY);
  assert.throws(() => target.backup.restoreBackup(text), /SIMULATED_STORAGE_FAILURE/);
  assert.deepEqual(target.snapshot(), before);
  target.fail(STORAGE_KEY);
  assert.throws(() => target.backup.restoreBackup(text), /SIMULATED_STORAGE_FAILURE/);
  assert.deepEqual(target.snapshot(), before);
});

test('daily-mode draw balance and daily draw count round-trip and are reconciled', async () => {
  const h = harness();
  await earnPoints(h);
  const state = h.snapshot();
  state.familySettings.pointMode = 'daily';
  h.records.set(STORAGE_KEY, state);
  await h.repository.drawPrize({ childId: 'child-1', requestId: 'daily-backup' });
  const text = h.backup.exportBackup();
  const cloned = harness();
  cloned.backup.restoreBackup(text);
  assert.equal(cloned.snapshot().children[0].dailyDrawCount, 1);
  assert.equal(cloned.snapshot().children[0].dailyPointBalance, 3);
  const invalid = JSON.parse(text);
  invalid.data.children[0].dailyDrawCount = 0;
  assert.throws(() => cloned.backup.restoreBackup(JSON.stringify(invalid)), /INVALID_LOCAL_DATA/);
});

test('business date is independent of device timezone at the Shanghai midnight boundary', () => {
  assert.equal(getLocalBusinessDate('Asia/Shanghai', new Date('2026-12-01T15:59:59Z')), '2026-12-01');
  assert.equal(getLocalBusinessDate('Asia/Shanghai', new Date('2026-12-01T16:00:00Z')), '2026-12-02');
});
