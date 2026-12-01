const config = require('../../config/index');
const { createInitialState, DEFAULT_PRIZES } = require('./initial-state');
const { isValidDrawRequestId } = require('../../domain/draw');
const { createWxFileDriver } = require('./wx-file-driver');

// Original key retained: upgrading from the preview preserves data.
const STORAGE_KEY = 'qmytodo.demo.v1';
const PRE_RESTORE_KEY = 'qmytodo.preRestore.v1';
const SCHEMA_VERSION = 1;
const clone = (value) => JSON.parse(JSON.stringify(value));

function requireValid(condition) {
  if (!condition) throw new Error('INVALID_LOCAL_DATA');
}
const identifier = (value) => typeof value === 'string' && value.length > 0;
const integer = (value, min, max = Number.MAX_SAFE_INTEGER) => Number.isSafeInteger(value) && value >= min && value <= max;
const businessDate = (value) => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value);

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
  const children = indexBy(state.children, 'childId');
  const tasks = indexBy(state.tasks, 'taskId');
  const prizes = indexBy(state.prizes, 'prizeId');
  const completions = indexBy(state.completions, 'completionId');
  const draws = indexBy(state.drawRecords, 'drawId');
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
  tasks.forEach((task) => requireValid(sameFamily(task) && identifier(task.title)
    && typeof task.enabled === 'boolean' && integer(task.sort, 0)));
  prizes.forEach((prize) => requireValid(sameFamily(prize) && identifier(prize.name)
    && integer(prize.weight, 1, 100000) && integer(prize.stock, -1, 1000000)
    && typeof prize.enabled === 'boolean' && integer(prize.sort, 0)));
  const completionKeys = new Set();
  const drawKeys = new Set();
  const refs = new Map();
  completions.forEach((row) => {
    const key = JSON.stringify([row.childId, row.taskId, row.businessDate]);
    requireValid(row.familyId === state.familyId && children.has(row.childId) && tasks.has(row.taskId)
      && businessDate(row.businessDate) && !completionKeys.has(key));
    completionKeys.add(key);
    refs.set('task_completion:' + row.completionId, { row, delta: 1 });
  });
  draws.forEach((row) => {
    const key = JSON.stringify([row.childId, row.requestId]);
    requireValid(row.familyId === state.familyId && children.has(row.childId) && prizes.has(row.prizeId)
      && businessDate(row.businessDate) && isValidDrawRequestId(row.requestId) && !drawKeys.has(key)
      && integer(row.pointCost, 1, 10000) && identifier(row.prizeName)
      && ['cumulative', 'daily'].includes(row.pointMode) && ['chest', 'wheel'].includes(row.drawStyle));
    drawKeys.add(key);
    refs.set('prize_draw:' + row.drawId, { row, delta: -row.pointCost });
  });
  const balances = new Map();
  const linked = new Set();
  ledger.forEach((row) => {
    const key = row.sourceType + ':' + row.sourceId;
    const ref = refs.get(key);
    requireValid(row.familyId === state.familyId && children.has(row.childId)
      && ref && ref.row.childId === row.childId && ref.delta === row.delta
      && row.businessDate === ref.row.businessDate && !linked.has(key));
    linked.add(key);
    if (audit) {
      const balance = balances.get(row.childId) || {
        pointBalance: 0, dailyPointDate: '', dailyPointBalance: 0, dailyDrawDate: '', dailyDrawCount: 0
      };
      balance.pointBalance += row.delta;
      requireValid(integer(balance.pointBalance, 0));
      const dailyBase = balance.dailyPointDate === row.businessDate ? balance.dailyPointBalance : 0;
      balance.dailyPointDate = row.businessDate;
      balance.dailyPointBalance = Math.max(0, dailyBase + row.delta);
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
  if (state.schemaVersion !== undefined) return { state, migrated: false };
  requireValid(Array.isArray(state.children) && Array.isArray(state.tasks));
  const defaults = createInitialState().familySettings;
  state.familySettings = Object.assign({}, defaults, state.familySettings || {});
  state.children.forEach((child) => {
    if (child.dailyDrawDate === undefined) child.dailyDrawDate = '';
    if (child.dailyDrawCount === undefined) child.dailyDrawCount = 0;
  });
  if (state.prizes === undefined) state.prizes = clone(DEFAULT_PRIZES);
  if (state.drawRecords === undefined) state.drawRecords = [];
  state.schemaVersion = SCHEMA_VERSION;
  state.revision = 0;
  return { state, migrated: true };
}

function createLocalStateStore(driver) {
  function isMissing(key, raw) {
    return (raw === undefined || raw === null || raw === '') && !driver.has(key);
  }
  function read() {
    const raw = driver.get(STORAGE_KEY);
    if (isMissing(STORAGE_KEY, raw)) {
      const state = createInitialState();
      validateState(state);
      driver.set(STORAGE_KEY, clone(state));
      return clone(state);
    }
    const { state, migrated } = migrateLegacy(raw);
    validateState(state);
    if (migrated || (driver.needsMigration && driver.needsMigration(STORAGE_KEY))) {
      driver.set(STORAGE_KEY, clone(state));
    }
    return state;
  }
  function query(operation) { return operation(read()); }
  function transact(operation) {
    // One runtime: no await between read and publishing the new snapshot.
    const state = read();
    const before = JSON.stringify(state);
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
    const next = clone(snapshot);
    validateState(next, true);
    const rawPrevious = driver.get(STORAGE_KEY);
    // If the recovery copy fails (e.g. quota), do not overwrite live data.
    if (!isMissing(STORAGE_KEY, rawPrevious)) driver.set(PRE_RESTORE_KEY, clone(rawPrevious));
    next.storageGeneration = Date.now() + '-' + Math.floor(Math.random() * 1000000000);
    driver.set(STORAGE_KEY, clone(next));
    return clone(next);
  }
  function readPrevious() {
    const raw = driver.get(PRE_RESTORE_KEY);
    if (isMissing(PRE_RESTORE_KEY, raw)) throw new Error('NO_PRE_RESTORE_BACKUP');
    const { state } = migrateLegacy(raw);
    return validateState(state, true);
  }
  return { query, transact, replace, readPrevious };
}

function createWxDriver() {
  return createWxFileDriver(() => wx);
}

module.exports = { STORAGE_KEY, PRE_RESTORE_KEY, SCHEMA_VERSION, createLocalStateStore, createWxDriver, validateState };
