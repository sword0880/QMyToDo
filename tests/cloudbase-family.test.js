const assert = require('node:assert/strict');
const test = require('node:test');
const { createCloudFamilyStore, COLLECTIONS, documentId } = require('../cloudfunctions/familyGateway/store');
const { createFamilyGateway } = require('../cloudfunctions/familyGateway/gateway');
const operations = require('../miniprogram/services/repositories/local-operations');
const { createInitialState } = require('../miniprogram/services/repositories/initial-state');
const { createLocalStateStore, validateState } = require('../miniprogram/services/repositories/local-state');
const { createLocalRepository } = require('../miniprogram/services/repositories/local-repository');
const { fingerprint } = require('../miniprogram/services/repositories/year-partition');
const { createCloudBaseRepository, createCloudBaseTransport } = require('../miniprogram/services/repositories/cloudbase-repository');
const { METHODS } = require('../miniprogram/services/repositories/contract');
const { createCloudCutover, createCloudCutoverStorage } = require('../miniprogram/services/repositories/cloudbase-cutover');
const importProtocol = require('../miniprogram/services/repositories/cloudbase-import');
const appId = 'wx0000000000000001';

function harness() {
  let tables = {};
  let tail = Promise.resolve();
  let failedKind;
  let historyPagesRead = 0;
  const copy = (value) => value === undefined ? undefined : structuredClone(value);

  function collection(access, name, transaction = false) {
    const table = () => access()[name] || (access()[name] = {});
    return {
      doc(id) {
        return {
          async get() { return { data: copy(table()[id]) }; },
          async set({ data }) {
            if (transaction && failedKind && data.kind === failedKind) throw new Error('SIMULATED_HISTORY_FAILURE');
            table()[id] = copy(data);
          },
          async remove() { delete table()[id]; }
        };
      },
      where(filter) {
        let field, skipped = 0, count = 100;
        return {
          orderBy(key) { field = key; return this; },
          skip(offset) { skipped = offset; return this; },
          limit(limit) { count = limit; return this; },
          async get() {
            const matches = Object.values(table()).filter((row) => Object.keys(filter).every((key) => row[key] === filter[key]));
            if (field) matches.sort((left, right) => left[field] - right[field]);
            const data = matches.slice(skipped, skipped + count);
            if (name === COLLECTIONS.history) historyPagesRead += data.length;
            return { data: copy(data) };
          }
        };
      }
    };
  }

  const db = {
    collection: (name) => collection(() => tables, name),
    runTransaction(operation) {
      const result = tail.then(async () => {
        const draft = copy(tables);
        const value = await operation({ collection: (name) => collection(() => draft, name, true) });
        // Document queries outside transactions only stage immutable datasets.
        // Tests that exercise competing updates use this serialized commit.
        tables = draft;
        return value;
      });
      tail = result.catch(() => {});
      return result;
    }
  };
  const store = createCloudFamilyStore(db);
  const run = createFamilyGateway({ store, operations, createInitialState, validateState, fingerprint, limits: importProtocol, expectedAppId: appId });

  function client(openId, contextAppId = appId) {
    let initialized = 0;
    const cloud = {
      init(config) { assert.equal(config.env, 'test-env'); initialized += 1; },
      async callFunction({ name, config, data }) {
        assert.equal(name, 'familyGateway');
        assert.equal(config.env, 'test-env');
        return { result: await run(data, { OPENID: openId, APPID: contextAppId }) };
      }
    };
    const call = createCloudBaseTransport(() => cloud, 'test-env');
    return { cloud, call, repository: createCloudBaseRepository(call), migration: importProtocol.createCloudImport(call), initialized: () => initialized };
  }
  return { client, store, rows: (name) => tables[name] || {},
    historyPagesRead: () => historyPagesRead, fail: (kind) => { failedKind = kind; } };
}

test('CloudBase adapter implements the v2 contract and scopes data to trusted WeChat identity', async () => {
  const h = harness(), home = h.client('parent-openid'), other = h.client('second-account');
  const api = home.repository;
  assert.deepEqual(Object.keys(api), METHODS);
  await assert.rejects(h.client('').repository.bootstrap(), /UNAUTHENTICATED/);
  await assert.rejects(h.client('parent-openid', 'wx0000000000000000').repository.bootstrap(), /CLOUD_APP_ACCESS_DENIED/);
  await assert.rejects(api.bootstrap(), /CLOUD_FAMILY_REQUIRED/);
  const family = await home.call('initializeFamily');
  const foreign = await other.call('initializeFamily');
  assert.notEqual(family.familyId, foreign.familyId);
  assert.equal(home.initialized(), 1);
  const childId = family.children[0].childId;
  await api.updateChildProfile({ childId, nickname: '云端名字' });
  assert.equal((await other.repository.getDashboard(childId)).child.nickname, '大宝');
  const listed = await api.manageTasks({ action: 'list' });
  assert.ok(listed.tasks.length);
  await api.manageTasks({ action: 'save', title: '未来一周', icon: '⭐', applicableChildIds: [childId],
    effectiveFrom: '2099-01-01', repeat: 'weekly', weekdays: [2] });
  const pending = await api.setPointMode({ pointMode: 'daily' });
  assert.equal(pending.familySettings.pendingPointMode.pointMode, 'daily');

  const request = { childId, taskId: 'task_wakeup', requestId: 'cloud-check-in', actorType: 'child', actorId: 'forged', familyId: foreign.familyId };
  const responses = await Promise.all([api.checkInTask(request), api.checkInTask(request)]);
  assert.equal(responses.filter((row) => !row.alreadyCompleted).length, 1);
  assert.equal(responses[0].completion.actorType, 'parent');
  assert.match(responses[0].completion.actorId, /^wechat-[0-9a-f]{32}$/);
  assert.equal(responses[0].completion.familyId, family.familyId);
  assert.equal((await other.repository.getDashboard(childId)).points.points, 0);
  await api.correction({ childId, requestId: 'cloud-reversal', kind: 'reversal', completionId: responses[0].completion.completionId, reason: '重复核对' });
  assert.equal((await api.getHistory({ childId, kind: 'completions' })).rows[0].reversal.reason, '重复核对');
  assert.equal((await api.getRewards(childId)).points.points, 0);
});

test('cloud home reads the current dashboard without history and falls back for old heads', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date('2026-12-09T15:59:00Z') });
  const h = harness(), owner = h.client('home-parent'), api = owner.repository;
  const { familyId } = await owner.call('initializeFamily');
  const ownerId = documentId(appId, 'home-parent');
  const childId = 'child-1', taskId = 'task_bed';
  const { completion } = await api.checkInTask({ childId, taskId, requestId: 'home-checkin' });
  const before = h.historyPagesRead();
  const bootstrap = await api.bootstrap();
  const current = await api.getDashboard(childId);
  assert.equal(bootstrap.familyId, familyId);
  assert.equal(current.tasks.find((task) => task.taskId === taskId).completed, true);
  assert.equal(current.points.points, 1);
  assert.equal(h.historyPagesRead(), before);

  delete h.rows(COLLECTIONS.heads)[ownerId].dashboard;
  await api.bootstrap();
  assert.equal(h.historyPagesRead(), before);
  assert.deepEqual(await api.getDashboard(childId), current);
  assert.ok(h.historyPagesRead() > before);

  h.fail('corrections');
  const reversal = { childId, kind: 'reversal', completionId: completion.completionId, requestId: 'home-reversal', reason: '重复核对' };
  await assert.rejects(api.correction(reversal), /SIMULATED_HISTORY_FAILURE/);
  assert.deepEqual(await api.getDashboard(childId), current);
  h.fail(undefined);
  await api.correction(reversal);
  await api.managePrizes({ action: 'grantDrawChances', childId, quantity: 1, requestId: 'home-gift' });
  await api.checkInTask({ childId, taskId, requestId: 'home-checkin-again' });
  const after = h.historyPagesRead();
  assert.equal((await api.getDashboard(childId)).tasks.find((task) => task.taskId === taskId).completed, true);
  t.mock.timers.setTime(Date.parse('2026-12-09T16:01:00Z'));
  const nextDay = await api.getDashboard(childId);
  assert.equal(nextDay.businessDate, '2026-12-10');
  assert.equal(nextDay.tasks.find((task) => task.taskId === taskId).completed, false);
  assert.equal(nextDay.points.points, 1);
  assert.equal(nextDay.drawChances, 1);
  assert.equal(h.historyPagesRead(), after);
});

test('cloud draw retries and transactions persist stock, points and history together', async () => {
  const h = harness(), account = h.client('parent');
  const api = account.repository;
  await account.call('initializeFamily');
  const childId = 'child-1';
  const { prizes } = await api.managePrizes({ childId, action: 'list' });
  for (const prize of prizes.slice(1)) await api.managePrizes({ childId, action: 'delete', prizeId: prize.prizeId });
  await api.managePrizes({ ...prizes[0], childId, action: 'save', stock: 1 });
  await api.correction({ childId, kind: 'adjustment', requestId: 'seed-points', reason: '测试积分', delta: 30 });

  h.fail('pointLedger');
  await assert.rejects(api.drawPrize({ childId, requestId: 'draw-first' }), /SIMULATED_HISTORY_FAILURE/);
  assert.equal((await api.getRewards(childId)).points.points, 30);
  assert.equal((await api.getHistory({ childId, kind: 'draws' })).total, 0);
  assert.equal((await api.getRewards(childId)).prizes[0].stock, 1);

  h.fail(undefined);
  const options = { childId, requestId: 'draw-first' };
  const settled = await Promise.allSettled([api.drawPrize(options), api.drawPrize({ childId, requestId: 'draw-second' })]);
  const success = settled.find((result) => result.status === 'fulfilled');
  const rejected = settled.find((result) => result.status === 'rejected');
  assert.ok(success);
  assert.match(rejected.reason.message, /NO_AVAILABLE_PRIZES/);
  const repeated = await api.drawPrize({ childId, requestId: success.value.record.requestId });
  assert.equal(repeated.alreadyDrawn, true);
  assert.equal(repeated.record.drawId, success.value.record.drawId);
  assert.equal((await api.getRewards(childId)).points.points, 20);
  assert.equal((await api.getHistory({ childId, kind: 'ledger' })).total, 2);
});

test('cloud import is isolated, resumable, reconciled and published only on explicit confirmation', async () => {
  const h = harness(), account = h.client('importer'), other = h.client('other');
  const source = createInitialState();
  const childId = 'child-1';
  source.revision = 42;
  operations.checkInTask(source, { childId, taskId: 'task_bed', requestId: 'old-check-in' });
  const corrections = 3100; // More than 24 history pages of 128 rows.
  for (let index = 0; index < corrections; index += 1) operations.correction(source, {
    childId, kind: 'adjustment', requestId: 'old-adjust-' + index, reason: '家庭对账🌟'.repeat(6), delta: 1
  });
  const prepared = importProtocol.prepareCloudImport(source);
  assert.ok(prepared.parts.length > 1);
  assert.equal(prepared.parts.reduce((sum, part) => sum + Buffer.byteLength(part), 0), prepared.descriptor.bytes);
  const requestId = 'backup-batch-001';
  const { migrationId } = await account.call('beginImport', { descriptor: prepared.descriptor, requestId });
  await account.call('putImportPart', { migrationId, index: 0, text: prepared.parts[0] });
  await assert.rejects(account.migration.verify(migrationId), /CLOUD_DATA_INCOMPLETE/);
  await assert.rejects(other.migration.verify(migrationId), /CLOUD_IMPORT_NOT_STAGING/);
  await assert.rejects(account.call('initializeFamily'), /CLOUD_IMPORT_ALREADY_OPEN/);
  await assert.rejects(account.call('putImportPart', { migrationId, index: 0, text: 'different' }), /CLOUD_IMPORT_PART_CONFLICT/);
  const verified = await account.migration.stage(source, requestId);
  assert.equal(verified.status, 'verified');
  assert.equal(verified.counts.corrections, corrections);
  assert.deepEqual(verified.descriptor, prepared.descriptor);
  await assert.rejects(account.repository.bootstrap(), /CLOUD_FAMILY_REQUIRED/);
  await assert.rejects(account.migration.publish(migrationId, { ...prepared.descriptor, sourceRevision: 43 }), /CLOUD_IMPORT_SOURCE_MISMATCH/);
  const first = await account.migration.publish(migrationId, prepared.descriptor);
  assert.deepEqual(await account.migration.publish(migrationId, prepared.descriptor), first);
  assert.equal(Object.keys(h.rows(COLLECTIONS.parts)).length, 0);
  const head = await h.store.getHead(documentId(appId, 'importer'));
  const cloudState = await h.store.readState(head);
  assert.equal(cloudState.children[0].pointBalance, corrections + 1);
  assert.equal(cloudState.completions[0].completionId, source.completions[0].completionId);
  assert.deepEqual(cloudState.completions[0].taskSnapshot, source.completions[0].taskSnapshot);
  assert.equal(cloudState.completions[0].source, 'local-import');
  assert.equal(cloudState.completions[0].originalActorId, 'local-parent');
  assert.equal((await account.repository.getHistory({ childId, kind: 'ledger', offset: 128 })).rows.length, 30);
  validateState(cloudState, true);
  await assert.rejects(account.migration.stage(source, 'backup-batch-002'), /CLOUD_FAMILY_EXISTS/);
});

test('cancel removes unpublished import parts and allows a new request', async () => {
  const h = harness(), account = h.client('importer');
  const source = createInitialState();
  const previous = await account.migration.stage(source, 'backup-cancel-01');
  assert.equal(Object.keys(h.rows(COLLECTIONS.parts)).length, 1);
  assert.equal((await account.migration.cancel(previous.migrationId)).status, 'cancelled');
  assert.equal((await account.migration.cancel(previous.migrationId)).status, 'cancelled');
  assert.equal(Object.keys(h.rows(COLLECTIONS.parts)).length, 0);
  await assert.rejects(account.migration.publish(previous.migrationId, previous.descriptor), /CLOUD_IMPORT_NOT_STAGING/);
  assert.equal((await account.migration.stage(source, 'backup-cancel-02')).status, 'verified');
});

function phone(invoke) {
  const cache = new Map();
  let failRemove = false;
  const wx = {
    getStorageSync: (key) => cache.get(key),
    setStorageSync: (key, value) => cache.set(key, structuredClone(value)),
    removeStorageSync(key) {
      if (failRemove) throw new Error('MOCK_STORAGE_FAILURE');
      cache.delete(key);
    }
  };
  const storage = createCloudCutoverStorage(() => wx);
  const state = new Map();
  const localStore = createLocalStateStore({ get: (key) => state.get(key), has: (key) => state.has(key),
    set: (key, value) => state.set(key, structuredClone(value)) }, () => !storage.read(), (returnId) => {
    const marker = storage.read();
    return marker && marker.phase === 'returning' && marker.returnId === returnId;
  });
  return { storage, localStore, localRepository: createLocalRepository(localStore),
    cutover: createCloudCutover({ localStore, storage, envId: 'test-env', invoke }),
    failRemovingMarker: (value) => { failRemove = value; } };
}

test('CloudBase extends a legacy head and atomically spends only one gifted chance', async () => {
  const h = harness(), account = h.client('gift-parent'), other = h.client('other-gift-parent');
  const ownerId = documentId(appId, 'gift-parent');
  await account.call('initializeFamily');
  await other.call('initializeFamily');
  const legacy = await h.store.getHead(ownerId);
  assert.equal(legacy.counts.drawChanceGrants, undefined);
  const grant = { action: 'grantDrawChances', childId: 'child-1', quantity: 1, requestId: 'gift-shared-id' };
  await assert.rejects(other.call('managePrizes', grant, legacy.familyId), /CLOUD_FAMILY_MISMATCH/);
  h.fail('drawChanceGrants');
  await assert.rejects(account.repository.managePrizes(grant), /SIMULATED_HISTORY_FAILURE/);
  assert.equal((await h.store.getHead(ownerId)).revision, legacy.revision);
  h.fail(undefined);
  await Promise.all([account.repository.managePrizes(grant), account.repository.managePrizes(grant)]);
  assert.equal((await account.repository.getRewards('child-1')).drawEligibility.drawChances, 1);

  const draw = { childId: 'child-1', payment: 'gift' };
  h.fail('drawRecords');
  await assert.rejects(account.repository.drawPrize({ ...draw, requestId: 'gift-failed' }), /SIMULATED_HISTORY_FAILURE/);
  assert.equal((await account.repository.getRewards('child-1')).drawEligibility.drawChances, 1);
  h.fail(undefined);
  const results = await Promise.allSettled(['gift-draw-1', 'gift-draw-2'].map((requestId) => account.repository.drawPrize({ ...draw, requestId })));
  assert.equal(results.filter((result) => result.status === 'fulfilled').length, 1);
  const state = await h.store.readState(await h.store.getHead(ownerId));
  assert.equal(state.drawChanceGrants.length, 1);
  assert.equal(state.drawRecords.length, 1);
  assert.equal(state.drawRecords[0].payment, 'gift');
  assert.equal(state.pointLedger.length, 0);
  validateState(state, true);
});

test('gift grants and draws survive cloud import and return to offline', async () => {
  const h = harness(), account = h.client('gift-migration');
  const device = phone(account.call);
  await device.localRepository.managePrizes({ childId: 'child-1', action: 'grantDrawChances', quantity: 2, requestId: 'gift-before-upload' });
  await device.localRepository.drawPrize({ childId: 'child-1', requestId: 'gift-spent-before-upload' });
  const verified = await device.cutover.stage('gift-import-request');
  assert.equal(verified.counts.drawChanceGrants, 1);
  await device.cutover.publish();
  assert.equal((await account.repository.getRewards('child-1')).drawEligibility.drawChances, 1);
  await account.repository.managePrizes({ childId: 'child-1', action: 'grantDrawChances', quantity: 3, requestId: 'gift-after-upload' });
  await device.cutover.returnOffline();
  assert.equal((await device.localRepository.getRewards('child-1')).drawEligibility.drawChances, 4);
  assert.equal((await device.localRepository.getRewards('child-1')).drawRecords[0].payment, 'gift');
  await assert.rejects(importProtocol.createCloudImport(async (operation) => operation === 'beginImport' ? { migrationId: 'test' } : {})
    .stage(device.localStore.query((state) => state), 'old-gateway-request'), /CLOUD_DRAW_CHANCE_IMPORT_MISMATCH/);
});

test('cutover freezes local writes and resumes an ambiguous cloud publish without falling back', async () => {
  const h = harness(), account = h.client('parent');
  let disconnect = true;
  const oldPhone = phone(async (operation, args) => {
    const result = await account.call(operation, args);
    if (operation === 'publishImport' && disconnect) {
      disconnect = false;
      throw new Error('CLOUD_UNAVAILABLE');
    }
    return result;
  });
  const childId = 'child-1';
  await oldPhone.localRepository.checkInTask({ childId, taskId: 'task_bed' });
  await oldPhone.cutover.stage('device-migration-01');
  assert.equal(oldPhone.storage.read().phase, 'verified');
  await assert.rejects(oldPhone.localRepository.checkInTask({ childId, taskId: 'task_wakeup' }), /LOCAL_MIGRATION_READ_ONLY/);
  assert.throws(() => oldPhone.localStore.clearFamilyData(), /LOCAL_MIGRATION_READ_ONLY/);
  assert.throws(() => oldPhone.localStore.replace(createInitialState()), /LOCAL_MIGRATION_READ_ONLY/);
  await assert.rejects(oldPhone.cutover.publish(), /CLOUD_UNAVAILABLE/);
  assert.equal(oldPhone.storage.read().phase, 'publishing');
  await assert.rejects(oldPhone.cutover.cancel(), /CLOUD_PUBLISH_PENDING/);
  const migrated = await oldPhone.cutover.publish();
  assert.equal(oldPhone.storage.read().phase, 'active');

  const newPhone = phone(account.call);
  assert.equal((await newPhone.cutover.connectExisting()).familyId, migrated.familyId);
  const oldCloud = createCloudBaseRepository(account.call, oldPhone.storage.read().familyId);
  const newCloud = createCloudBaseRepository(account.call, newPhone.storage.read().familyId);
  await newCloud.checkInTask({ childId, taskId: 'task_wakeup', requestId: 'new-phone' });
  assert.equal((await oldCloud.getDashboard(childId)).points.points, 2);
  assert.equal((await oldPhone.localRepository.getDashboard(childId)).points.points, 1);

  const anotherAccount = h.client('different-parent');
  await anotherAccount.call('initializeFamily');
  const wrongFamily = createCloudBaseRepository(anotherAccount.call, migrated.familyId);
  await assert.rejects(wrongFamily.getDashboard(childId), /CLOUD_FAMILY_MISMATCH/);
});

test('cancelled and definitively refused migrations release the local write lock', async () => {
  const h = harness(), account = h.client('parent');
  const device = phone(account.call);
  await device.cutover.stage('abort-migration-01');
  await device.cutover.cancel();
  assert.equal(device.storage.read(), null);
  await device.localRepository.checkInTask({ childId: 'child-1', taskId: 'task_bed' });
  await account.call('initializeFamily');
  await assert.rejects(device.cutover.stage('abort-migration-02'), /CLOUD_FAMILY_EXISTS/);
  assert.equal(device.storage.read(), null);
  assert.equal((await device.localRepository.getDashboard('child-1')).points.points, 1);
});

test('the application stays local until cutover and exports restorable cloud backups without switching mode', async () => {
  const h = harness(), account = h.client('parent');
  const config = require('../miniprogram/config/index');
  const moduleId = require.resolve('../miniprogram/services/repositories/index');
  const originalModule = require.cache[moduleId];
  const originalEnvironment = config.cloudEnvironmentId;
  const cache = new Map(), files = new Map();
  global.wx = {
    cloud: account.cloud,
    env: { USER_DATA_PATH: '/user' },
    getStorageSync: (key) => cache.get(key),
    setStorageSync: (key, value) => cache.set(key, structuredClone(value)),
    getStorageInfoSync: () => ({ keys: [...cache.keys()] }),
    removeStorageSync: (key) => cache.delete(key),
    getFileSystemManager: () => ({
      accessSync(path) { if (!files.has(path)) throw new Error('FILE_NOT_FOUND'); },
      readFileSync: (path) => files.get(path),
      writeFileSync: (path, text) => files.set(path, text)
    })
  };
  config.cloudEnvironmentId = '';
  delete require.cache[moduleId];
  try {
    const { repository, getCloudCutover, storageMode, setCloudEnvironment } = require(moduleId);
    const backup = require('../miniprogram/services/local-backup');
    const initial = await repository.bootstrap();
    assert.match(initial.familyId, /^local-family-/);
    assert.equal(account.initialized(), 0);
    assert.deepEqual(storageMode(), { phase: '', envId: '' });
    assert.throws(() => setCloudEnvironment('https://not-an-env'), /INVALID_CLOUD_ENV/);
    setCloudEnvironment(' test-env ');
    assert.deepEqual(storageMode(), { phase: '', envId: 'test-env' });
    assert.equal((await repository.bootstrap()).familyId, initial.familyId);
    assert.equal(account.initialized(), 0);
    const cloudCutover = getCloudCutover();
    await assert.rejects(backup.exportCloudBackup(false), /CLOUD_CUTOVER_NOT_ACTIVE/);
    await cloudCutover.stage('device-runtime-01');
    assert.equal((await repository.bootstrap()).familyId, initial.familyId);
    const migrated = await cloudCutover.publish();
    assert.equal((await repository.bootstrap()).familyId, migrated.familyId);
    assert.throws(() => setCloudEnvironment('other-env'), /CLOUD_ENV_LOCKED/);
    await repository.checkInTask({ childId: 'child-1', taskId: 'task_bed', requestId: 'runtime-cloud-first' });
    const localFiles = structuredClone(files);
    const singleFile = await backup.exportCloudBackup(false);
    const annualFiles = (await backup.exportCloudBackup(true)).files;
    assert.ok(annualFiles.length > 1);
    assert.ok(annualFiles.every(({ name }) => name.startsWith('QMyToDo-cloud-')));
    const restored = phone(account.call);
    const restoredBackup = backup.createBackupService(restored.localStore);
    assert.equal(restoredBackup.restoreBackup(singleFile).familyId, migrated.familyId);
    assert.equal((await restored.localRepository.getDashboard('child-1')).points.points, 1);
    const annualRestore = phone(account.call);
    const annualSummary = backup.createBackupService(annualRestore.localStore).restoreAnnualBackup(annualFiles.map(({ text }) => text));
    assert.equal(annualSummary.familyId, migrated.familyId);
    assert.equal(annualSummary.completionCount, 1);
    assert.equal((await annualRestore.localRepository.getDashboard('child-1')).points.points, 1);
    assert.deepEqual(files, localFiles);
    assert.deepEqual(storageMode(), { phase: 'active', envId: 'test-env' });
    const callFunction = account.cloud.callFunction;
    account.cloud.callFunction = async () => { throw new Error('offline'); };
    await assert.rejects(repository.bootstrap(), /CLOUD_UNAVAILABLE/);
    await assert.rejects(backup.exportCloudBackup(true), /CLOUD_UNAVAILABLE/);
    account.cloud.callFunction = callFunction;
    await cloudCutover.returnOffline();
    assert.deepEqual(storageMode(), { phase: '', envId: 'test-env' });
    account.cloud.callFunction = async () => { throw new Error('offline'); };
    const child = (await repository.getDashboard('child-1')).child;
    assert.equal(child.pointBalance, 1);
    await repository.checkInTask({ childId: 'child-1', taskId: 'task_wakeup', requestId: 'runtime-offline-later' });
    assert.equal((await repository.getDashboard('child-1')).points.points, 2);
  } finally {
    delete global.wx;
    config.cloudEnvironmentId = originalEnvironment;
    if (originalModule) require.cache[moduleId] = originalModule;
    else delete require.cache[moduleId];
  }
});

test('a cloud backup refuses a mixed revision and keeps the original data and active mode', async () => {
  const h = harness(), owner = h.client('parent');
  const { familyId } = await owner.call('initializeFamily');
  let writeDuringExport = true;
  const device = phone(async (operation, args, expectedFamilyId) => {
    if (operation === 'finishExport' && writeDuringExport) {
      writeDuringExport = false;
      await owner.repository.checkInTask({ childId: 'child-2', taskId: 'task_bed', requestId: 'backup-conflict' });
    }
    return owner.call(operation, args, expectedFamilyId);
  });
  const original = await device.localRepository.bootstrap();
  await device.cutover.connectExisting();
  await assert.rejects(device.cutover.readCloudSnapshot(), /CLOUD_EXPORT_CHANGED/);
  assert.equal(device.storage.read().phase, 'active');
  assert.deepEqual(await device.localRepository.bootstrap(), original);
  const snapshot = await device.cutover.readCloudSnapshot();
  assert.equal(snapshot.familyId, familyId);
  assert.deepEqual(snapshot.children.map(({ pointBalance }) => pointBalance), [0, 1]);
});

test('returning offline rejects mixed cloud revisions and can retry or cancel', async () => {
  const h = harness(), owner = h.client('parent'), other = h.client('other');
  const family = await owner.call('initializeFamily');
  await other.call('initializeFamily');
  await assert.rejects(other.call('exportManifest', {}, family.familyId), /CLOUD_FAMILY_MISMATCH/);
  await assert.rejects(owner.call('exportManifest', {}), /CLOUD_FAMILY_MISMATCH/);
  const first = { childId: 'child-1', taskId: 'task_bed', requestId: 'cloud-export-first' };
  const second = { childId: 'child-2', taskId: 'task_wakeup', requestId: 'cloud-export-second' };
  await owner.repository.checkInTask(first);
  let changeCloud = true;
  const device = phone(async (operation, args, expectedFamilyId) => {
    if (operation === 'finishExport' && changeCloud) {
      changeCloud = false;
      await owner.repository.checkInTask(second);
    }
    return owner.call(operation, args, expectedFamilyId);
  });
  await device.localRepository.updateChildProfile({ childId: 'child-1', nickname: '原本机资料' });
  await device.cutover.connectExisting();
  await assert.rejects(device.cutover.returnOffline(), /CLOUD_EXPORT_CHANGED/);
  assert.equal(device.storage.read().phase, 'returning');
  assert.equal((await device.localRepository.bootstrap()).children[0].nickname, '原本机资料');
  await device.cutover.cancelReturn();
  assert.equal(device.storage.read().phase, 'active');
  await device.cutover.returnOffline();
  assert.equal(device.storage.read(), null);
  assert.equal(device.localStore.readPrevious().children[0].nickname, '原本机资料');
  assert.deepEqual((await device.localRepository.bootstrap()).children.map(({ pointBalance }) => pointBalance), [1, 1]);
});

test('a saved local copy completes a pending return without contacting CloudBase again', async () => {
  const h = harness(), owner = h.client('parent');
  await owner.call('initializeFamily');
  await owner.repository.checkInTask({ childId: 'child-1', taskId: 'task_bed', requestId: 'downloaded-once' });
  let connected = true;
  const device = phone((...args) => {
    if (!connected) throw new Error('CLOUD_UNAVAILABLE');
    return owner.call(...args);
  });
  await device.localRepository.updateChildProfile({ childId: 'child-1', nickname: '切换前副本' });
  await device.cutover.connectExisting();
  device.failRemovingMarker(true);
  await assert.rejects(device.cutover.returnOffline(), /MOCK_STORAGE_FAILURE/);
  assert.equal(device.storage.read().phase, 'returning');
  await assert.rejects(device.cutover.cancelReturn(), /CLOUD_RETURN_ALREADY_SAVED/);
  connected = false;
  device.failRemovingMarker(false);
  await device.cutover.returnOffline();
  assert.equal(device.storage.read(), null);
  assert.equal((await device.localRepository.getDashboard('child-1')).points.points, 1);
  assert.equal(device.localStore.readPrevious().children[0].nickname, '切换前副本');
});
