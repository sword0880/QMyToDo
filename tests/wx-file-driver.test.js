const test = require('node:test');
const assert = require('node:assert/strict');
const { createWxFileDriver } = require('../miniprogram/services/repositories/wx-file-driver');
const { createLocalStateStore, STORAGE_KEY } = require('../miniprogram/services/repositories/local-state');
const { createLocalRepository } = require('../miniprogram/services/repositories/local-repository');
const { createInitialState } = require('../miniprogram/services/repositories/initial-state');
const { createBackupService } = require('../miniprogram/services/local-backup');

const POINTER = 'qmytodo.file-manifest.v1.main';

function harness() {
  const cache = new Map();
  const files = new Map();
  let failPointer = false;
  let corruptWrite = false;
  let failWrite = false;
  let failAccess = false;
  const wx = {
    env: { USER_DATA_PATH: '/user' },
    getStorageSync: (key) => cache.get(key),
    getStorageInfoSync: () => ({ keys: Array.from(cache.keys()) }),
    setStorageSync(key, value) {
      if (failPointer && key === POINTER) throw new Error('POINTER_WRITE_FAILED');
      if (Buffer.byteLength(JSON.stringify(value), 'utf8') > 1024 * 1024) throw new Error('CACHE_KEY_FULL');
      cache.set(key, JSON.parse(JSON.stringify(value)));
    },
    getFileSystemManager() {
      return {
        accessSync(path) { if (failAccess) throw new Error('ACCESS_DENIED'); if (!files.has(path)) throw new Error('FILE_NOT_FOUND'); },
        readFileSync(path) {
          if (!files.has(path)) throw new Error('FILE_NOT_FOUND');
          return files.get(path);
        },
        writeFileSync(path, data) { if (failWrite) throw new Error('ENOSPC'); files.set(path, corruptWrite ? data.slice(0, -1) : data); },
        unlinkSync(path) { files.delete(path); }
      };
    }
  };
  const driver = createWxFileDriver(() => wx);
  const store = createLocalStateStore(driver);
  return {
    cache, files, driver, store,
    newRepository: () => createLocalRepository(createLocalStateStore(createWxFileDriver(() => wx))),
    failPointer: (value) => { failPointer = value; },
    corruptWrite: (value) => { corruptWrite = value; },
    failWrite: (value) => { failWrite = value; },
    failAccess: (value) => { failAccess = value; }
  };
}

test('file-backed store migrates legacy cache once and always reads the committed file after restart', async () => {
  const h = harness();
  const legacy = createInitialState();
  delete legacy.schemaVersion;
  delete legacy.revision;
  legacy.children[0].nickname = '旧档案';
  h.cache.set(STORAGE_KEY, legacy);
  const repo = h.newRepository();
  assert.equal((await repo.bootstrap()).children[0].nickname, '旧档案');
  assert.deepEqual(h.cache.get(POINTER), { version: 1, activeSlot: 0 });
  await repo.checkInTask({ childId: 'child-1', taskId: 'task_wakeup' });
  const restart = h.newRepository();
  assert.equal((await restart.bootstrap()).children[0].pointBalance, 1);
  assert.equal(h.cache.get(STORAGE_KEY).children[0].pointBalance, 0);
  assert.equal(h.cache.get(POINTER).activeSlot, 1);
});

test('snapshots larger than a cache key stay in files; pointer remains small', () => {
  const h = harness();
  const snapshot = { data: '长'.repeat(500000) };
  h.driver.set(STORAGE_KEY, snapshot);
  assert.deepEqual(h.driver.get(STORAGE_KEY), snapshot);
  assert.equal(h.cache.has(STORAGE_KEY), false);
  assert.ok(Buffer.byteLength(h.files.get('/user/qmytodo-main-0.json'), 'utf8') > 1024 * 1024);
  assert.ok(JSON.stringify(h.cache.get(POINTER)).length < 100);
});

test('interrupted inactive-file write and failed pointer publish preserve the committed state', async () => {
  const h = harness();
  const repo = h.newRepository();
  await repo.bootstrap();
  const pointer = h.cache.get(POINTER);
  const before = h.driver.get(STORAGE_KEY);
  h.corruptWrite(true);
  await assert.rejects(repo.checkInTask({ childId: 'child-1', taskId: 'task_wakeup' }), /LOCAL_FILE_VERIFICATION_FAILED/);
  h.corruptWrite(false);
  h.failPointer(true);
  await assert.rejects(repo.checkInTask({ childId: 'child-1', taskId: 'task_wakeup' }), /POINTER_WRITE_FAILED/);
  assert.deepEqual(h.cache.get(POINTER), pointer);
  assert.deepEqual(h.driver.get(STORAGE_KEY), before);
  h.failPointer(false);
  const restart = h.newRepository();
  await restart.checkInTask({ childId: 'child-1', taskId: 'task_wakeup' });
  assert.equal(h.driver.get(STORAGE_KEY).children[0].pointBalance, 1);
});

test('failed initial file publish can be retried without discarding a legacy cache', async () => {
  const h = harness();
  const legacy = createInitialState();
  delete legacy.schemaVersion;
  delete legacy.revision;
  h.cache.set(STORAGE_KEY, legacy);
  h.failPointer(true);
  await assert.rejects(h.newRepository().bootstrap(), /POINTER_WRITE_FAILED/);
  assert.equal(h.cache.has(POINTER), false);
  assert.equal(h.files.size, 0);
  assert.deepEqual(h.cache.get(STORAGE_KEY), legacy);
  h.failPointer(false);
  assert.equal((await h.newRepository().bootstrap()).familyId, legacy.familyId);
});

test('a missing manifest never silently resets or falls back to a stale cache', async () => {
  const h = harness();
  await h.newRepository().bootstrap();
  h.cache.delete(POINTER);
  await assert.rejects(h.newRepository().bootstrap(), /INVALID_LOCAL_MANIFEST/);
  assert.equal(h.files.size, 1);
});

test('backup and pre-restore copy work with independent persistent file slots', async () => {
  const h = harness();
  const repo = h.newRepository();
  await repo.bootstrap();
  const backup = createBackupService(h.store);
  const original = backup.exportBackup();
  await repo.checkInTask({ childId: 'child-1', taskId: 'task_wakeup' });
  backup.restoreBackup(original);
  assert.equal((await h.newRepository().bootstrap()).children[0].pointBalance, 0);
  assert.equal(JSON.parse(backup.exportPreviousBackup()).data.children[0].pointBalance, 1);
  assert.ok(h.cache.has('qmytodo.file-manifest.v1.pre-restore'));
});

test('a readable corrupt active file is not reset and can be restored from a valid backup', async () => {
  const h = harness();
  const repo = h.newRepository();
  await repo.bootstrap();
  await repo.checkInTask({ childId: 'child-1', taskId: 'task_wakeup' });
  const backup = createBackupService(h.store);
  const text = backup.exportBackup();
  const slot = h.cache.get(POINTER).activeSlot;
  h.files.set('/user/qmytodo-main-' + slot + '.json', '{corrupt');
  await assert.rejects(repo.bootstrap(), /INVALID_LOCAL_DATA/);
  backup.restoreBackup(text);
  assert.equal((await h.newRepository().bootstrap()).children[0].pointBalance, 1);
  const previousSlot = h.cache.get('qmytodo.file-manifest.v1.pre-restore').activeSlot;
  assert.equal(JSON.parse(h.files.get('/user/qmytodo-pre-restore-' + previousSlot + '.json')), '{corrupt');
});

test('manual manifest repair preserves both old slots and publishes only selected validated backup', async () => {
  const h = harness();
  const repo = h.newRepository();
  await repo.bootstrap();
  await repo.checkInTask({ childId: 'child-1', taskId: 'task_wakeup' });
  const oldSlot0 = h.files.get('/user/qmytodo-main-0.json');
  const oldSlot1 = h.files.get('/user/qmytodo-main-1.json');
  const backup = createBackupService(h.store);
  h.cache.delete(POINTER);
  assert.equal(backup.getStorageHealth().status, 'unavailable');
  const candidates = backup.listCandidates();
  assert.equal(candidates.length, 2);
  assert.ok(candidates.every((row) => row.valid));
  const selected = backup.exportCandidate('1');
  backup.restoreBackup(selected);
  assert.equal(h.cache.get(POINTER).activeSlot, 2);
  assert.equal(h.files.get('/user/qmytodo-main-0.json'), oldSlot0);
  assert.equal(h.files.get('/user/qmytodo-main-1.json'), oldSlot1);
  assert.equal((await h.newRepository().bootstrap()).children[0].pointBalance, 1);
  await h.newRepository().checkInTask({ childId: 'child-1', taskId: 'task_bed' });
  assert.equal(h.cache.get(POINTER).activeSlot, 0);
  assert.equal(JSON.parse(backup.exportCandidate('saved-0')).data.children[0].pointBalance, 0);
  assert.equal(backup.getStorageHealth().status, 'healthy');
});

test('repair failure leaves ambiguous primary files and pointer unchanged', async () => {
  const h = harness();
  const repo = h.newRepository();
  await repo.bootstrap();
  await repo.checkInTask({ childId: 'child-1', taskId: 'task_wakeup' });
  const backup = createBackupService(h.store);
  const text = backup.exportBackup();
  const oldSlot0 = h.files.get('/user/qmytodo-main-0.json'), oldSlot1 = h.files.get('/user/qmytodo-main-1.json');
  h.cache.set(POINTER, { version: 99, activeSlot: 7 });
  h.failPointer(true);
  assert.throws(() => backup.restoreBackup(text), /POINTER_WRITE_FAILED/);
  assert.deepEqual(h.cache.get(POINTER), { version: 99, activeSlot: 7 });
  assert.equal(h.files.get('/user/qmytodo-main-0.json'), oldSlot0);
  assert.equal(h.files.get('/user/qmytodo-main-1.json'), oldSlot1);
  assert.equal(h.files.has('/user/qmytodo-main-2.json'), false);
  h.failPointer(false);
  backup.restoreBackup(text);
  assert.equal(h.cache.get(POINTER).activeSlot, 2);
});

test('missing active file can be restored from external backup without guessing a slot', async () => {
  const h = harness();
  await h.newRepository().bootstrap();
  const backup = createBackupService(h.store);
  const text = backup.exportBackup();
  h.files.delete('/user/qmytodo-main-0.json');
  await assert.rejects(h.newRepository().bootstrap(), /LOCAL_ACTIVE_FILE_MISSING/);
  backup.restoreBackup(text);
  assert.equal(h.cache.get(POINTER).activeSlot, 2);
  assert.equal(backup.getStorageHealth().status, 'healthy');
});

test('quota and access errors fail safely without silently creating replacement data', async () => {
  const h = harness();
  const repo = h.newRepository();
  await repo.bootstrap();
  const before = h.driver.get(STORAGE_KEY);
  h.failWrite(true);
  await assert.rejects(repo.checkInTask({ childId: 'child-1', taskId: 'task_wakeup' }), /LOCAL_STORAGE_FULL/);
  assert.deepEqual(h.driver.get(STORAGE_KEY), before);
  const empty = harness();
  empty.failAccess(true);
  await assert.rejects(empty.newRepository().bootstrap(), /ACCESS_DENIED/);
  assert.equal(empty.files.size, 0);
  assert.equal(empty.cache.has(POINTER), false);
});

test('year partition preserves old years, changes only the active year, and handles cross-year reversal', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date('2025-12-31T12:00:00Z') });
  const h = harness(), repo = h.newRepository();
  const first = await repo.checkInTask({ childId: 'child-1', taskId: 'task_wakeup' });
  const index = () => JSON.parse(h.files.get('/user/qmytodo-main-' + h.cache.get(POINTER).activeSlot + '.json'));
  const old = index();
  assert.equal(old.format, 'QMyToDo.YearIndex');
  assert.deepEqual(old.years.map(ref => ref.year), ['2025']);
  const oldFile = old.years[0].file, oldText = h.files.get('/user/' + oldFile);
  t.mock.timers.tick(86400000);
  await h.newRepository().checkInTask({ childId: 'child-1', taskId: 'task_wakeup' });
  const second = index();
  assert.deepEqual(second.years.map(ref => ref.year), ['2025', '2026']);
  assert.equal(second.years[0].file, oldFile);
  await h.newRepository().correction({ childId: 'child-1', kind: 'reversal', requestId: 'across-year', completionId: first.completion.completionId, reason: '旧年误打卡' });
  const third = index();
  assert.equal(third.years[0].file, oldFile);
  assert.equal(h.files.get('/user/' + oldFile), oldText);
  assert.notEqual(third.years[1].file, second.years[1].file);
  const backup = createBackupService(h.store);
  const data = JSON.parse(backup.exportBackup()).data;
  assert.equal(data.children[0].pointBalance, 1);
  assert.equal(data.children[0].dailyPointBalance, 1);
  assert.equal(data.corrections[0].originalBusinessDate, '2025-12-31');
  assert.equal(backup.exportAnnualBackup().files.length, 3);
});

test('failed year index publish does not change active year references or logical records', async () => {
  const h = harness(), repo = h.newRepository();
  await repo.checkInTask({ childId: 'child-1', taskId: 'task_wakeup' });
  const pointer = h.cache.get(POINTER);
  const committed = h.files.get('/user/qmytodo-main-' + pointer.activeSlot + '.json');
  const refs = JSON.parse(committed).years.map(ref => [ref.file, h.files.get('/user/' + ref.file)]);
  const before = h.driver.get(STORAGE_KEY);
  h.failPointer(true);
  await assert.rejects(repo.checkInTask({ childId: 'child-1', taskId: 'task_bed' }), /POINTER_WRITE_FAILED/);
  assert.deepEqual(h.cache.get(POINTER), pointer);
  assert.deepEqual(h.driver.get(STORAGE_KEY), before);
  refs.forEach(([file, text]) => assert.equal(h.files.get('/user/' + file), text));
});

test('monolithic v2 file migrates to year index without data loss; missing year fails closed', async () => {
  const h = harness(), repo = h.newRepository();
  await repo.checkInTask({ childId: 'child-1', taskId: 'task_wakeup' });
  const data = h.driver.get(STORAGE_KEY);
  const current = h.cache.get(POINTER);
  h.files.set('/user/qmytodo-main-' + current.activeSlot + '.json', JSON.stringify(data));
  await h.newRepository().bootstrap();
  const active = h.cache.get(POINTER);
  const index = JSON.parse(h.files.get('/user/qmytodo-main-' + active.activeSlot + '.json'));
  assert.equal(index.format, 'QMyToDo.YearIndex');
  assert.deepEqual(h.driver.get(STORAGE_KEY), data);
  const backup = createBackupService(h.store);
  const annual = backup.exportAnnualBackup();
  h.files.delete('/user/' + index.years[0].file);
  await assert.rejects(h.newRepository().bootstrap(), /LOCAL_ACTIVE_PARTITION_INVALID/);
  backup.restoreAnnualBackup(annual.files.map(row => row.text));
  assert.equal((await h.newRepository().bootstrap()).children[0].pointBalance, 1);
});
