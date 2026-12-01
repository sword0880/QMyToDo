const config = require('../config/index');

const STORAGE_KEY = 'qmytodo.local.v1';
const LEGACY_STORAGE_KEY = 'qmytodo.demo.v1';
const SCHEMA_VERSION = 1;
const BACKUP_FORMAT = 'QMyToDoBackup';
const BACKUP_VERSION = 1;

const DEFAULT_TASKS = [
  { taskId: 'task_wakeup', title: '按时起床', icon: '🌞', sort: 1 },
  { taskId: 'task_bed', title: '整理床铺', icon: '🛏️', sort: 2 },
  { taskId: 'task_homework', title: '完成作业', icon: '📚', sort: 3 },
  { taskId: 'task_reading', title: '阅读 30 分钟', icon: '📖', sort: 4 },
  { taskId: 'task_sport', title: '运动 20 分钟', icon: '⚽', sort: 5 },
  { taskId: 'task_room', title: '整理房间', icon: '🧸', sort: 6 },
  { taskId: 'task_bag', title: '整理书包', icon: '🎒', sort: 7 },
  { taskId: 'task_teeth', title: '按时刷牙', icon: '🪥', sort: 8 },
  { taskId: 'task_milk', title: '喝牛奶', icon: '🥛', sort: 9 },
  { taskId: 'task_sleep', title: '按时睡觉', icon: '🌙', sort: 10 }
];

function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

function toIso(value) {
  if (value instanceof Date) return value.toISOString();
  if (typeof value === 'string' && value) return new Date(value).toISOString();
  return new Date().toISOString();
}

function nonNegativeNumber(value) {
  const number = Number(value || 0);
  return Number.isFinite(number) ? Math.max(0, number) : 0;
}

function createInitialState(nowValue) {
  const now = toIso(nowValue);
  const childIds = ['child-1', 'child-2'];
  return {
    schemaVersion: SCHEMA_VERSION,
    familyId: 'local-family',
    familySettings: {
      pointMode: 'cumulative', drawStyle: 'chest', timezone: config.timezone,
      createdAt: now, updatedAt: now
    },
    children: [
      {
        childId: childIds[0], nickname: '大宝', avatarId: 'bear',
        checkInMode: 'parent_only', pointBalance: 0, dailyPointDate: '',
        dailyPointBalance: 0, createdAt: now, updatedAt: now
      },
      {
        childId: childIds[1], nickname: '二宝', avatarId: 'rabbit',
        checkInMode: 'parent_only', pointBalance: 0, dailyPointDate: '',
        dailyPointBalance: 0, createdAt: now, updatedAt: now
      }
    ],
    tasks: DEFAULT_TASKS.map((task) => Object.assign({}, task, {
      enabled: true, applicableChildIds: childIds.slice(), createdAt: now, updatedAt: now
    })),
    completions: [], pointLedger: [], prizes: [], drawRecords: [],
    createdAt: now, updatedAt: now
  };
}

function normalizeState(source, nowValue) {
  if (!source || typeof source !== 'object' || Array.isArray(source)) throw new Error('INVALID_LOCAL_DATA');
  const sourceVersion = Number(source.schemaVersion || 0);
  if (sourceVersion > SCHEMA_VERSION) throw new Error('UNSUPPORTED_DATA_VERSION');

  const now = toIso(nowValue);
  const defaults = createInitialState(now);
  const sourceChildren = Array.isArray(source.children) && source.children.length
    ? source.children.slice(0, 2) : defaults.children;
  const children = sourceChildren.map((child, index) => {
    const fallback = defaults.children[index] || defaults.children[0];
    return Object.assign({}, fallback, child, {
      childId: child.childId || fallback.childId,
      nickname: typeof child.nickname === 'string' && child.nickname.trim() ? child.nickname.trim() : fallback.nickname,
      avatarId: child.avatarId || fallback.avatarId,
      checkInMode: 'parent_only',
      pointBalance: nonNegativeNumber(child.pointBalance),
      dailyPointDate: child.dailyPointDate || '',
      dailyPointBalance: nonNegativeNumber(child.dailyPointBalance),
      createdAt: child.createdAt || now,
      updatedAt: child.updatedAt || now
    });
  });
  while (children.length < 2) children.push(clone(defaults.children[children.length]));

  const childIds = children.map((child) => child.childId);
  const sourceTasks = Array.isArray(source.tasks) ? source.tasks : defaults.tasks;
  const tasks = sourceTasks.map((task, index) => Object.assign({}, task, {
    taskId: task.taskId || ('task_migrated_' + (index + 1)),
    title: task.title || ('任务 ' + (index + 1)),
    icon: task.icon || '⭐',
    enabled: task.enabled !== false,
    sort: Number(task.sort) || index + 1,
    applicableChildIds: Array.isArray(task.applicableChildIds)
      ? task.applicableChildIds.filter((id) => childIds.indexOf(id) >= 0) : childIds.slice(),
    createdAt: task.createdAt || now,
    updatedAt: task.updatedAt || now
  }));

  const settings = Object.assign({}, defaults.familySettings, source.familySettings || {});
  if (settings.pointMode !== 'daily' && settings.pointMode !== 'cumulative') settings.pointMode = 'cumulative';
  if (settings.drawStyle !== 'wheel' && settings.drawStyle !== 'chest') settings.drawStyle = 'chest';
  settings.timezone = settings.timezone || config.timezone;
  settings.createdAt = settings.createdAt || now;
  settings.updatedAt = settings.updatedAt || now;

  const completions = (Array.isArray(source.completions) ? source.completions : []).map((item) => (
    Object.assign({}, item, {
      createdAt: item.createdAt || item.completedAt || now,
      completedAt: item.completedAt || item.createdAt || now
    })
  ));
  const pointLedger = (Array.isArray(source.pointLedger) ? source.pointLedger : []).map((item) => (
    Object.assign({}, item, { createdAt: item.createdAt || now })
  ));

  return {
    schemaVersion: SCHEMA_VERSION,
    familyId: source.familyId || defaults.familyId,
    familySettings: settings,
    children,
    tasks,
    completions,
    pointLedger,
    prizes: Array.isArray(source.prizes) ? source.prizes : [],
    drawRecords: Array.isArray(source.drawRecords) ? source.drawRecords : [],
    createdAt: source.createdAt || now,
    updatedAt: source.updatedAt || now
  };
}

function createWxStorage() {
  function getWx() {
    if (typeof wx === 'undefined') throw new Error('WX_STORAGE_UNAVAILABLE');
    return wx;
  }
  return {
    get(key) { return getWx().getStorageSync(key); },
    set(key, value) { getWx().setStorageSync(key, value); },
    remove(key) { getWx().removeStorageSync(key); }
  };
}

function createLocalRepository(storage, options) {
  const store = storage || createWxStorage();
  const clock = options && options.now ? options.now : () => new Date();
  function currentTime() { return toIso(clock()); }

  async function load() {
    const current = store.get(STORAGE_KEY);
    if (current) {
      const normalized = normalizeState(current, currentTime());
      if (JSON.stringify(current) !== JSON.stringify(normalized)) store.set(STORAGE_KEY, normalized);
      return clone(normalized);
    }
    const legacy = store.get(LEGACY_STORAGE_KEY);
    if (legacy) {
      const migrated = normalizeState(legacy, currentTime());
      store.set(STORAGE_KEY, migrated);
      const verified = store.get(STORAGE_KEY);
      if (!verified || verified.schemaVersion !== SCHEMA_VERSION) throw new Error('LOCAL_MIGRATION_FAILED');
      return clone(migrated);
    }
    const initial = createInitialState(currentTime());
    store.set(STORAGE_KEY, initial);
    return clone(initial);
  }

  async function save(state) {
    const normalized = normalizeState(state, currentTime());
    normalized.updatedAt = currentTime();
    store.set(STORAGE_KEY, normalized);
    return clone(normalized);
  }

  async function exportBackup() {
    const state = await load();
    return JSON.stringify({
      format: BACKUP_FORMAT, backupVersion: BACKUP_VERSION,
      schemaVersion: SCHEMA_VERSION, exportedAt: currentTime(), data: state
    }, null, 2);
  }

  async function importBackup(payload) {
    let backup;
    try {
      backup = typeof payload === 'string' ? JSON.parse(payload) : payload;
    } catch (error) {
      throw new Error('INVALID_BACKUP');
    }
    if (!backup || backup.format !== BACKUP_FORMAT || backup.backupVersion !== BACKUP_VERSION || !backup.data) {
      throw new Error('INVALID_BACKUP');
    }
    if (Number(backup.schemaVersion || 0) > SCHEMA_VERSION || Number(backup.data.schemaVersion || 0) > SCHEMA_VERSION) {
      throw new Error('UNSUPPORTED_DATA_VERSION');
    }
    const imported = normalizeState(backup.data, currentTime());
    imported.updatedAt = currentTime();
    store.set(STORAGE_KEY, imported);
    const verified = store.get(STORAGE_KEY);
    if (!verified || verified.schemaVersion !== SCHEMA_VERSION) throw new Error('BACKUP_RESTORE_FAILED');
    return clone(imported);
  }

  return { load, save, exportBackup, importBackup };
}

module.exports = {
  STORAGE_KEY, LEGACY_STORAGE_KEY, SCHEMA_VERSION, BACKUP_FORMAT, BACKUP_VERSION,
  DEFAULT_TASKS, createInitialState, normalizeState, createLocalRepository
};
