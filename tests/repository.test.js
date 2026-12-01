const test = require('node:test');
const assert = require('node:assert/strict');
const {
  STORAGE_KEY,
  LEGACY_STORAGE_KEY,
  SCHEMA_VERSION,
  createLocalRepository
} = require('../miniprogram/repositories/local-repository');

function createMemoryStorage(initial) {
  const values = new Map(Object.entries(initial || {}));
  return {
    get(key) {
      if (!values.has(key)) return undefined;
      return JSON.parse(JSON.stringify(values.get(key)));
    },
    set(key, value) {
      values.set(key, JSON.parse(JSON.stringify(value)));
    },
    remove(key) {
      values.delete(key);
    }
  };
}

test('initializes versioned local data with two children and default tasks', async () => {
  const repository = createLocalRepository(createMemoryStorage(), {
    now: () => new Date('2026-12-01T00:00:00.000Z')
  });
  const state = await repository.load();
  assert.equal(state.schemaVersion, SCHEMA_VERSION);
  assert.equal(state.children.length, 2);
  assert.equal(state.tasks.length, 10);
  assert.equal(state.children[0].checkInMode, 'parent_only');
  assert.ok(state.children[0].createdAt);
  assert.ok(state.tasks[0].updatedAt);
});

test('migrates existing demo data without losing children, tasks or records', async () => {
  const legacy = {
    familyId: 'demo-family',
    familySettings: { pointMode: 'daily', drawStyle: 'wheel' },
    children: [
      { childId: 'child-1', nickname: '小明', avatarId: 'cat', pointBalance: 3 },
      { childId: 'child-2', nickname: '小红', avatarId: 'fox', pointBalance: 2 }
    ],
    tasks: [{ taskId: 'legacy-task', title: '旧任务', icon: '⭐', enabled: true, sort: 1 }],
    completions: [{ completionId: 'old-completion', childId: 'child-1', taskId: 'legacy-task', businessDate: '2026-12-01' }],
    pointLedger: [{ ledgerId: 'old-ledger', childId: 'child-1', delta: 1 }]
  };
  const storage = createMemoryStorage({ [LEGACY_STORAGE_KEY]: legacy });
  const repository = createLocalRepository(storage, {
    now: () => new Date('2026-12-01T00:00:00.000Z')
  });
  const migrated = await repository.load();

  assert.equal(migrated.schemaVersion, SCHEMA_VERSION);
  assert.equal(migrated.familyId, 'demo-family');
  assert.equal(migrated.children[0].nickname, '小明');
  assert.equal(migrated.tasks[0].taskId, 'legacy-task');
  assert.equal(migrated.completions.length, 1);
  assert.equal(migrated.pointLedger.length, 1);
  assert.equal(storage.get(STORAGE_KEY).schemaVersion, SCHEMA_VERSION);
  assert.ok(storage.get(LEGACY_STORAGE_KEY));
});

test('exports and restores a complete JSON backup', async () => {
  const sourceRepository = createLocalRepository(createMemoryStorage());
  const source = await sourceRepository.load();
  source.children[0].nickname = '备份测试';
  await sourceRepository.save(source);
  const backup = await sourceRepository.exportBackup();

  const targetRepository = createLocalRepository(createMemoryStorage());
  const restored = await targetRepository.importBackup(backup);
  assert.equal(restored.children[0].nickname, '备份测试');
  assert.equal(restored.schemaVersion, SCHEMA_VERSION);
});

test('invalid backup does not overwrite current local data', async () => {
  const repository = createLocalRepository(createMemoryStorage());
  const before = await repository.load();
  await assert.rejects(repository.importBackup('not-json'), /INVALID_BACKUP/);
  const after = await repository.load();
  assert.deepEqual(after, before);
});

test('refuses to overwrite data created by a newer schema version', async () => {
  const storage = createMemoryStorage({
    [STORAGE_KEY]: { schemaVersion: SCHEMA_VERSION + 1, familyId: 'future' }
  });
  const repository = createLocalRepository(storage);
  await assert.rejects(repository.load(), /UNSUPPORTED_DATA_VERSION/);
});


test('refuses backup metadata from a newer schema version', async () => {
  const repository = createLocalRepository(createMemoryStorage());
  const backup = JSON.parse(await repository.exportBackup());
  backup.schemaVersion = SCHEMA_VERSION + 1;
  await assert.rejects(repository.importBackup(backup), /UNSUPPORTED_DATA_VERSION/);
});
