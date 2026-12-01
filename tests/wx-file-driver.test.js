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
        accessSync(path) { if (!files.has(path)) throw new Error('FILE_NOT_FOUND'); },
        readFileSync(path) {
          if (!files.has(path)) throw new Error('FILE_NOT_FOUND');
          return files.get(path);
        },
        writeFileSync(path, data) { files.set(path, corruptWrite ? data.slice(0, -1) : data); },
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
    corruptWrite: (value) => { corruptWrite = value; }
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
