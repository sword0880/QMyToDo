const config = require('../../config/index');
const { createInitialState, DEFAULT_PRIZES } = require('./initial-state');
const { isValidDrawRequestId, MAX_DRAW_CHANCE_GRANT } = require('../../domain/draw');
const { createWxFileDriver, STORAGE_KEY, PRE_RESTORE_KEY } = require('./wx-file-driver');

const SCHEMA_VERSION = 2;
const { validDate, taskSnapshot, applyPointMovement, effectiveSettings } = require('../../domain/family');
const clone = (value) => JSON.parse(JSON.stringify(value));
const newStorageGeneration = () => Date.now() + '-' + Math.floor(Math.random() * 1000000000);

function requireValid(condition) {
  if (!condition) throw new Error('INVALID_LOCAL_DATA');
}
const identifier = (value) => typeof value === 'string' && value.length > 0;
const integer = (value, min, max = Number.MAX_SAFE_INTEGER) => Number.isSafeInteger(value) && value >= min && value <= max;
const businessDate = validDate;

function indexBy(rows, key) {
  requireValid(Array.isArray(rows));
  const index = new Map();
  rows.forEach((row) => {
    requireValid(row && identifier(row[key]) && !index.has(row[key]));
    index.set(row[key], row);
  });
  return index;
}

function validateState(state, audit = false) {
  requireValid(state && typeof state === 'object' && !Array.isArray(state));
  if (state.schemaVersion !== SCHEMA_VERSION) throw new Error('UNSUPPORTED_DATA_VERSION');
  requireValid(identifier(state.familyId) && integer(state.revision, 0));
  requireValid(state.storageGeneration === undefined
    || (typeof state.storageGeneration === 'string' && /^[A-Za-z0-9-]*$/.test(state.storageGeneration)));
  const settings = state.familySettings;
  requireValid(settings && ['cumulative', 'daily'].includes(settings.pointMode)
    && ['chest', 'wheel'].includes(settings.drawStyle) && settings.timezone === config.timezone
    && integer(settings.cumulativeDrawCost, 1, 10000)
    && integer(settings.dailyDrawCost, 1, 10000) && integer(settings.dailyDrawLimit, 1, 10));
  if (settings.pendingPointMode !== undefined) requireValid(settings.pendingPointMode && ['daily', 'cumulative'].includes(settings.pendingPointMode.pointMode)
    && settings.pendingPointMode.pointMode !== settings.pointMode && businessDate(settings.pendingPointMode.effectiveDate));
  const children = indexBy(state.children, 'childId');
  const tasks = indexBy(state.tasks, 'taskId');
  const prizes = indexBy(state.prizes, 'prizeId');
  const completions = indexBy(state.completions, 'completionId');
  const draws = indexBy(state.drawRecords, 'drawId');
  const grants = indexBy(state.drawChanceGrants === undefined ? [] : state.drawChanceGrants, 'grantId');
  const corrections = indexBy(state.corrections, 'correctionId');
  const ledger = indexBy(state.pointLedger, 'ledgerId');
  requireValid(children.size === 2);
  const sameFamily = (row) => row.familyId === undefined || row.familyId === state.familyId;
  children.forEach((child) => {
    requireValid(sameFamily(child) && identifier(child.nickname) && child.nickname.length <= 12
      && config.avatarOptions.some((item) => item.id === child.avatarId)
      && ['parent_only', 'both', 'child_only'].includes(child.checkInMode)
      && integer(child.pointBalance, 0) && integer(child.dailyPointBalance, 0)
      && child.dailyPointBalance <= child.pointBalance
      && (child.dailyPointDate === '' || businessDate(child.dailyPointDate))
      && (child.dailyDrawDate === '' || businessDate(child.dailyDrawDate))
      && integer(child.dailyDrawCount, 0));
  });
  tasks.forEach((task) => requireValid(sameFamily(task) && identifier(task.title) && task.title.length <= 40
    && identifier(task.icon) && task.icon.length <= 12
    && typeof task.enabled === 'boolean' && integer(task.sort, 0)
    && (!task.deletedAt || task.enabled === false)
    && Array.isArray(task.applicableChildIds) && task.applicableChildIds.length > 0
    && new Set(task.applicableChildIds).size === task.applicableChildIds.length
    && task.applicableChildIds.every((id) => children.has(id)) && businessDate(task.effectiveFrom)
    && ['daily', 'weekly'].includes(task.repeat) && Array.isArray(task.weekdays)
    && (task.repeat === 'daily' ? task.weekdays.length === 0 : task.weekdays.length > 0)
    && new Set(task.weekdays).size === task.weekdays.length && task.weekdays.every((day) => integer(day, 1, 7))));
  prizes.forEach((prize) => requireValid(sameFamily(prize) && identifier(prize.name)
    && integer(prize.weight, 1, 100000) && integer(prize.stock, -1, 1000000)
    && typeof prize.enabled === 'boolean' && integer(prize.sort, 0)));
  const activeCompletions = new Map();
  const completionKey = (row) => JSON.stringify([row.childId, row.taskId, row.businessDate]);
  const drawKeys = new Set();
  const refs = new Map();
  completions.forEach((row) => {
    const snapshot = row.taskSnapshot;
    requireValid(row.familyId === state.familyId && children.has(row.childId) && tasks.has(row.taskId)
      && businessDate(row.businessDate) && identifier(row.requestId) && snapshot && identifier(snapshot.title) && identifier(snapshot.icon)
      && typeof snapshot.legacy === 'boolean');
    refs.set('task_completion:' + row.completionId, { row, delta: 1 });
  });
  const giftBalances = new Map();
  const grantRequests = new Set();
  grants.forEach((row) => {
    requireValid(row.familyId === state.familyId && children.has(row.childId) && businessDate(row.businessDate)
      && typeof row.requestId === 'string' && row.requestId === row.requestId.trim() && isValidDrawRequestId(row.requestId)
      && !grantRequests.has(row.requestId) && integer(row.quantity, 1, MAX_DRAW_CHANCE_GRANT)
      && identifier(row.actorId) && row.actorType === 'parent');
    grantRequests.add(row.requestId);
    const balance = (giftBalances.get(row.childId) || 0) + row.quantity;
    requireValid(integer(balance, 0));
    giftBalances.set(row.childId, balance);
  });
  draws.forEach((row) => {
    const key = JSON.stringify([row.childId, row.requestId]);
    requireValid(row.familyId === state.familyId && children.has(row.childId) && prizes.has(row.prizeId)
      && businessDate(row.businessDate) && isValidDrawRequestId(row.requestId) && !drawKeys.has(key)
      && (row.payment === 'gift' ? row.pointCost === 0 : row.payment === undefined && integer(row.pointCost, 1, 10000))
      && identifier(row.prizeName)
      && ['cumulative', 'daily'].includes(row.pointMode) && ['chest', 'wheel'].includes(row.drawStyle));
    drawKeys.add(key);
    if (row.payment === 'gift') {
      const balance = giftBalances.get(row.childId) || 0;
      requireValid(balance > 0);
      giftBalances.set(row.childId, balance - 1);
    } else {
      refs.set('prize_draw:' + row.drawId, { row, delta: -row.pointCost });
    }
  });
  const reversedIds = new Set();
  const correctionRequests = new Set();
  corrections.forEach((row) => {
    const request = JSON.stringify([row.childId, row.requestId]);
    requireValid(row.familyId === state.familyId && children.has(row.childId) && businessDate(row.businessDate)
      && isValidDrawRequestId(row.requestId) && !correctionRequests.has(request)
      && identifier(row.reason) && row.reason.length <= 120 && row.actorType === 'parent'
      && ['reversal', 'adjustment'].includes(row.kind) && integer(row.delta, -100, 100) && row.delta !== 0);
    correctionRequests.add(request);
    if (row.kind === 'reversal') {
      const original = completions.get(row.completionId);
      requireValid(row.delta === -1 && original && original.childId === row.childId
        && row.originalBusinessDate === original.businessDate && original.businessDate <= row.businessDate
        && !reversedIds.has(row.completionId));
      reversedIds.add(row.completionId);
    }
    refs.set((row.kind === 'reversal' ? 'task_reversal:' : 'manual_adjustment:') + row.correctionId, { row, delta: row.delta });
  });
  const balances = new Map();
  const linked = new Set();
  ledger.forEach((row) => {
    const key = row.sourceType + ':' + row.sourceId;
    const ref = refs.get(key);
    requireValid(row.familyId === state.familyId && children.has(row.childId)
      && ref && ref.row.childId === row.childId && ref.delta === row.delta
      && row.businessDate === ref.row.businessDate && !linked.has(key)
      && row.actorId === ref.row.actorId && row.actorType === ref.row.actorType);
    linked.add(key);
    if (row.sourceType === 'task_completion') {
      const businessKey = completionKey(ref.row);
      requireValid(!activeCompletions.has(businessKey));
      activeCompletions.set(businessKey, ref.row.completionId);
    } else if (row.sourceType === 'task_reversal') {
      const original = completions.get(ref.row.completionId);
      const businessKey = completionKey(original);
      requireValid(activeCompletions.get(businessKey) === original.completionId);
      activeCompletions.delete(businessKey);
    }
    if (audit) {
      const balance = balances.get(row.childId) || {
        pointBalance: 0, dailyPointDate: '', dailyPointBalance: 0, dailyDrawDate: '', dailyDrawCount: 0
      };
      requireValid(integer(balance.pointBalance + row.delta, 0));
      Object.assign(balance, applyPointMovement(balance, row.delta, row.businessDate,
        row.sourceType === 'task_reversal' ? ref.row.originalBusinessDate : row.businessDate));
      if (row.sourceType === 'prize_draw' && ref.row.pointMode === 'daily') {
        balance.dailyDrawCount = (balance.dailyDrawDate === row.businessDate ? balance.dailyDrawCount : 0) + 1;
        balance.dailyDrawDate = row.businessDate;
      }
      balances.set(row.childId, balance);
    }
  });
  requireValid(linked.size === refs.size);
  // On backup/restore, reconcile all historical movements with balances.
  // Do not silently repair mismatches.
  if (audit) children.forEach((child) => {
    const balance = balances.get(child.childId) || {
      pointBalance: 0, dailyPointDate: '', dailyPointBalance: 0, dailyDrawDate: '', dailyDrawCount: 0
    };
    Object.keys(balance).forEach((key) => requireValid(child[key] === balance[key]));
  });
  return state;
}

function migrateLegacy(raw) {
  requireValid(raw && typeof raw === 'object' && !Array.isArray(raw));
  const state = clone(raw);
  if (state.schemaVersion === SCHEMA_VERSION) return { state, migrated: false };
  if (state.schemaVersion !== undefined && state.schemaVersion !== 1) throw new Error('UNSUPPORTED_DATA_VERSION');
  requireValid(Array.isArray(state.children) && Array.isArray(state.tasks) && Array.isArray(state.completions));
  const defaults = createInitialState().familySettings;
  if (state.schemaVersion === undefined) {
    state.familySettings = Object.assign({}, defaults, state.familySettings || {});
    state.children.forEach((child) => {
      if (child.dailyDrawDate === undefined) child.dailyDrawDate = '';
      if (child.dailyDrawCount === undefined) child.dailyDrawCount = 0;
    });
    if (state.prizes === undefined) state.prizes = clone(DEFAULT_PRIZES);
    if (state.drawRecords === undefined) state.drawRecords = [];
    if (state.revision === undefined) state.revision = 0;
  }
  state.tasks.forEach((task) => {
    if (task.icon === undefined) task.icon = '⭐';
    if (task.applicableChildIds === undefined) task.applicableChildIds = state.children.map((row) => row.childId);
    if (task.effectiveFrom === undefined) task.effectiveFrom = '1970-01-01';
    if (task.repeat === undefined) task.repeat = 'daily';
    if (task.weekdays === undefined) task.weekdays = [];
  });
  const tasks = new Map(state.tasks.map((task) => [task.taskId, task]));
  state.completions.forEach((row) => {
    requireValid(tasks.has(row.taskId));
    if (!row.taskSnapshot) row.taskSnapshot = taskSnapshot(tasks.get(row.taskId), true);
  });
  if (state.corrections === undefined) state.corrections = [];
  state.schemaVersion = SCHEMA_VERSION;
  return { state, migrated: true };
}

function createLocalStateStore(driver, isWritable = () => true, canReturnFromCloud = () => false) {
  function requireWritable() {
    if (!isWritable()) throw new Error('LOCAL_MIGRATION_READ_ONLY');
  }
  function isMissing(key, raw) {
    return (raw === undefined || raw === null || raw === '') && !driver.has(key);
  }
  function read() {
    const raw = driver.get(STORAGE_KEY);
    if (isMissing(STORAGE_KEY, raw)) {
      requireWritable();
      const state = createInitialState();
      validateState(state);
      driver.set(STORAGE_KEY, clone(state));
      return clone(state);
    }
    const { state, migrated } = migrateLegacy(raw);
    validateState(state);
    if (migrated || (driver.needsMigration && driver.needsMigration(STORAGE_KEY))) {
      requireWritable();
      driver.set(STORAGE_KEY, clone(state));
    }
    return state;
  }
  function query(operation) { return operation(read()); }
  function transact(operation) {
    requireWritable();
    // One runtime: no await between read and publishing the new snapshot.
    const state = read();
    const before = JSON.stringify(state);
    state.familySettings = effectiveSettings(state.familySettings);
    const result = operation(state);
    if (result && typeof result.then === 'function') throw new Error('ASYNC_LOCAL_TRANSACTION');
    if (JSON.stringify(state) !== before) {
      state.revision += 1;
      validateState(state);
      driver.set(STORAGE_KEY, clone(state));
    }
    return result;
  }
  function replace(snapshot) {
    requireWritable();
    return replaceSnapshot(snapshot, newStorageGeneration());
  }
  function replaceSnapshot(snapshot, generation) {
    const next = clone(snapshot);
    validateState(next, true);
    next.storageGeneration = generation;
    let rawPrevious;
    try { rawPrevious = driver.get(STORAGE_KEY); }
    catch (error) {
      if (!driver.recover || !driver.captureRecovery || !['INVALID_LOCAL_MANIFEST', 'LOCAL_ACTIVE_FILE_MISSING', 'LOCAL_ACTIVE_PARTITION_INVALID'].includes(error.message)) throw error;
      // Never guess which slot committed. Preserve all readable candidate
      // bytes before explicitly publishing the user's already validated backup.
      driver.set(PRE_RESTORE_KEY, driver.captureRecovery(STORAGE_KEY));
      driver.recover(STORAGE_KEY, clone(next));
      return clone(next);
    }
    // If the recovery copy fails (e.g. quota), do not overwrite live data.
    if (!isMissing(STORAGE_KEY, rawPrevious)) driver.set(PRE_RESTORE_KEY, clone(rawPrevious));
    driver.set(STORAGE_KEY, clone(next));
    return clone(next);
  }
  function requireCloudReturn(generation) {
    if (!canReturnFromCloud(generation)) throw new Error('LOCAL_MIGRATION_READ_ONLY');
  }
  function hasCloudSnapshot(generation) {
    requireCloudReturn(generation);
    let raw;
    try { raw = driver.get(STORAGE_KEY); }
    catch (error) {
      if (['INVALID_LOCAL_MANIFEST', 'LOCAL_ACTIVE_FILE_MISSING', 'LOCAL_ACTIVE_PARTITION_INVALID'].includes(error.message)) return false;
      throw error;
    }
    if (!raw || raw.storageGeneration !== generation) return false;
    validateState(raw, true);
    return true;
  }
  function restoreCloudSnapshot(snapshot, generation) {
    requireCloudReturn(generation);
    return replaceSnapshot(snapshot, generation);
  }
  function readPrevious() {
    const raw = driver.get(PRE_RESTORE_KEY);
    if (isMissing(PRE_RESTORE_KEY, raw)) throw new Error('NO_PRE_RESTORE_BACKUP');
    const { state } = migrateLegacy(raw);
    return validateState(state, true);
  }
  function recoveryCandidates() {
    const current = driver.candidates ? driver.candidates(STORAGE_KEY) : [];
    // Recovery evidence is not itself a valid backup. It contains the old
    // candidate bytes; expose them individually for validation and export.
    try {
      const previous = driver.get(PRE_RESTORE_KEY);
      if (previous && previous.format === 'QMyToDo.RecoveryEvidence' && Array.isArray(previous.candidates)) {
        previous.candidates.forEach((row) => current.push({ slot: 'saved-' + row.slot, text: row.text }));
      }
    } catch (error) { /* main candidate recovery remains available */ }
    return current;
  }
  function clearFamilyData() {
    requireWritable();
    const next = createInitialState();
    next.storageGeneration = newStorageGeneration();
    validateState(next, true);
    driver.clearFamilyData(next);
  }
  return { query, transact, replace, readPrevious, recoveryCandidates, clearFamilyData, hasCloudSnapshot, restoreCloudSnapshot };
}

function createWxDriver() {
  return createWxFileDriver(() => wx);
}

module.exports = { STORAGE_KEY, PRE_RESTORE_KEY, SCHEMA_VERSION, createLocalStateStore, createWxDriver, validateState, migrateLegacy };
