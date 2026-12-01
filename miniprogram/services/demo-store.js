const config = require('../config/index');
const { getLocalBusinessDate } = require('../utils/date');
const { getPointSummary } = require('../utils/points');
const STORAGE_KEY = 'qmytodo.demo.v1';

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

function createInitialState() {
  return {
    familyId: 'demo-family',
    familySettings: {
      pointMode: 'cumulative',
      drawStyle: 'chest',
      timezone: config.timezone
    },
    children: [
      {
        childId: 'child-1',
        nickname: '大宝',
        avatarId: 'bear',
        checkInMode: 'parent_only',
        pointBalance: 0,
        dailyPointDate: '',
        dailyPointBalance: 0
      },
      {
        childId: 'child-2',
        nickname: '二宝',
        avatarId: 'rabbit',
        checkInMode: 'parent_only',
        pointBalance: 0,
        dailyPointDate: '',
        dailyPointBalance: 0
      }
    ],
    tasks: DEFAULT_TASKS.map((task) => Object.assign({}, task, { enabled: true })),
    completions: [],
    pointLedger: []
  };
}

function readState() {
  const stored = wx.getStorageSync(STORAGE_KEY);
  if (stored && stored.children && stored.tasks) {
    return stored;
  }
  const initial = createInitialState();
  wx.setStorageSync(STORAGE_KEY, initial);
  return initial;
}

function saveState(state) {
  wx.setStorageSync(STORAGE_KEY, state);
}

function getChild(state, childId) {
  return state.children.find((item) => item.childId === childId);
}

function bootstrap() {
  const state = readState();
  return Promise.resolve({
    familyId: state.familyId,
    children: state.children,
    familySettings: state.familySettings,
    tasks: state.tasks
  });
}

function getDashboard(childId) {
  const state = readState();
  const child = getChild(state, childId);
  if (!child) {
    return Promise.reject(new Error('CHILD_NOT_FOUND'));
  }

  const businessDate = getLocalBusinessDate();
  const completedIds = state.completions
    .filter((item) => item.childId === childId && item.businessDate === businessDate)
    .map((item) => item.taskId);

  const dailyPoints = child.dailyPointDate === businessDate
    ? child.dailyPointBalance
    : 0;

  const points = getPointSummary({
    pointMode: state.familySettings.pointMode,
    cumulativePoints: child.pointBalance,
    dailyPoints
  });

  return Promise.resolve({
    child,
    familySettings: state.familySettings,
    businessDate,
    points,
    tasks: state.tasks
      .filter((task) => task.enabled)
      .sort((a, b) => a.sort - b.sort)
      .map((task) => Object.assign({}, task, {
        completed: completedIds.indexOf(task.taskId) >= 0
      }))
  });
}

function checkInTask(options) {
  const state = readState();
  const child = getChild(state, options.childId);
  const task = state.tasks.find((item) => item.taskId === options.taskId && item.enabled);

  if (!child) return Promise.reject(new Error('CHILD_NOT_FOUND'));
  if (!task) return Promise.reject(new Error('TASK_NOT_FOUND'));
  if (child.checkInMode !== 'parent_only' && child.checkInMode !== 'both') {
    return Promise.reject(new Error('CHILD_BINDING_REQUIRED'));
  }

  const businessDate = getLocalBusinessDate();
  const completionId = [child.childId, task.taskId, businessDate].join(':');
  const existing = state.completions.find((item) => item.completionId === completionId);

  if (existing) {
    return Promise.resolve({ alreadyCompleted: true, completion: existing });
  }

  const completedAt = new Date().toISOString();
  const completion = {
    completionId,
    familyId: state.familyId,
    childId: child.childId,
    taskId: task.taskId,
    businessDate,
    actorId: 'local-demo-parent',
    actorType: 'parent',
    source: 'local-demo',
    requestId: options.requestId || completionId,
    completedAt
  };

  const dailyBase = child.dailyPointDate === businessDate ? child.dailyPointBalance : 0;
  child.pointBalance += 1;
  child.dailyPointDate = businessDate;
  child.dailyPointBalance = dailyBase + 1;
  state.completions.push(completion);
  state.pointLedger.push({
    ledgerId: 'ledger:' + completionId,
    familyId: state.familyId,
    childId: child.childId,
    delta: 1,
    sourceType: 'task_completion',
    sourceId: completionId,
    actorId: completion.actorId,
    actorType: completion.actorType,
    businessDate,
    createdAt: completedAt
  });

  saveState(state);
  return Promise.resolve({ alreadyCompleted: false, completion });
}

function updateChildProfile(options) {
  const state = readState();
  const child = getChild(state, options.childId);
  if (!child) return Promise.reject(new Error('CHILD_NOT_FOUND'));

  if (options.checkInMode === 'child_only') {
    return Promise.reject(new Error('CHILD_BINDING_REQUIRED'));
  }

  if (typeof options.nickname === 'string') {
    const nickname = options.nickname.trim();
    if (!nickname || nickname.length > 12) {
      return Promise.reject(new Error('INVALID_NICKNAME'));
    }
    child.nickname = nickname;
  }

  if (options.avatarId) {
    const validAvatar = config.avatarOptions.some((item) => item.id === options.avatarId);
    if (!validAvatar) return Promise.reject(new Error('INVALID_AVATAR'));
    child.avatarId = options.avatarId;
  }

  if (options.checkInMode) {
    if (['parent_only', 'child_only', 'both'].indexOf(options.checkInMode) < 0) {
      return Promise.reject(new Error('INVALID_CHECK_IN_MODE'));
    }
    child.checkInMode = options.checkInMode;
  }

  saveState(state);
  return Promise.resolve(child);
}

module.exports = {
  bootstrap,
  getDashboard,
  checkInTask,
  updateChildProfile
};
