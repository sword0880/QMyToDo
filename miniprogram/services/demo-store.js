const config = require('../config/index');
const { getLocalBusinessDate } = require('../utils/date');
const { getPointSummary } = require('../utils/points');
const {
  getAvailablePrizes,
  getDrawEligibility,
  selectWeightedPrize,
  calculateDrawBalances
} = require('../../shared/domain/draw');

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

const DEFAULT_PRIZES = [
  { prizeId: 'prize_game_time', name: '额外游戏时间 15 分钟', icon: '🎮', description: '', weight: 3, stock: -1, enabled: true, sort: 1 },
  { prizeId: 'prize_dessert', name: '周末甜品一份', icon: '🍰', description: '', weight: 2, stock: 10, enabled: true, sort: 2 },
  { prizeId: 'prize_surprise', name: '神秘小礼物', icon: '🎁', description: '', weight: 1, stock: 5, enabled: true, sort: 3 }
];

function createInitialState() {
  return {
    familyId: 'demo-family',
    familySettings: {
      pointMode: 'cumulative',
      drawStyle: 'chest',
      timezone: config.timezone,
      cumulativeDrawCost: 10,
      dailyDrawCost: 7,
      dailyDrawLimit: 1
    },
    children: [
      {
        childId: 'child-1',
        nickname: '大宝',
        avatarId: 'bear',
        checkInMode: 'parent_only',
        pointBalance: 0,
        dailyPointDate: '',
        dailyPointBalance: 0,
        dailyDrawDate: '',
        dailyDrawCount: 0
      },
      {
        childId: 'child-2',
        nickname: '二宝',
        avatarId: 'rabbit',
        checkInMode: 'parent_only',
        pointBalance: 0,
        dailyPointDate: '',
        dailyPointBalance: 0,
        dailyDrawDate: '',
        dailyDrawCount: 0
      }
    ],
    tasks: DEFAULT_TASKS.map((task) => Object.assign({}, task, { enabled: true })),
    completions: [],
    pointLedger: [],
    prizes: DEFAULT_PRIZES.map((prize) => Object.assign({}, prize)),
    drawRecords: []
  };
}

function cloneState(state) {
  return JSON.parse(JSON.stringify(state));
}

function readState() {
  const stored = wx.getStorageSync(STORAGE_KEY);
  if (stored && stored.children && stored.tasks) {
    let migrated = false;
    if (!stored.familySettings) {
      stored.familySettings = createInitialState().familySettings;
      migrated = true;
    }
    ['cumulativeDrawCost', 'dailyDrawCost', 'dailyDrawLimit', 'drawStyle'].forEach((key) => {
      const defaults = createInitialState().familySettings;
      if (stored.familySettings[key] === undefined) {
        stored.familySettings[key] = defaults[key];
        migrated = true;
      }
    });
    stored.children.forEach((child) => {
      if (child.dailyDrawDate === undefined) {
        child.dailyDrawDate = '';
        child.dailyDrawCount = 0;
        migrated = true;
      }
    });
    if (!Array.isArray(stored.prizes)) {
      stored.prizes = DEFAULT_PRIZES.map((prize) => Object.assign({}, prize));
      migrated = true;
    }
    if (!Array.isArray(stored.drawRecords)) {
      stored.drawRecords = [];
      migrated = true;
    }
    if (migrated) wx.setStorageSync(STORAGE_KEY, stored);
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

function getDrawRecordId(childId, requestId) {
  return 'draw_' + childId + '_' + requestId;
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

  const configuredThreshold = state.familySettings.pointMode === 'daily'
    ? state.familySettings.dailyDrawCost
    : state.familySettings.cumulativeDrawCost;
  const points = getPointSummary({
    pointMode: state.familySettings.pointMode,
    cumulativePoints: child.pointBalance,
    dailyPoints,
    threshold: configuredThreshold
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

function getRewards(childId) {
  const state = readState();
  const child = getChild(state, childId);
  if (!child) return Promise.reject(new Error('CHILD_NOT_FOUND'));

  const businessDate = getLocalBusinessDate();
  const prizes = getAvailablePrizes(state.prizes);
  const dailyPoints = child.dailyPointDate === businessDate ? child.dailyPointBalance : 0;
  const points = getPointSummary({
    pointMode: state.familySettings.pointMode,
    cumulativePoints: child.pointBalance,
    dailyPoints,
    threshold: state.familySettings.pointMode === 'daily'
      ? state.familySettings.dailyDrawCost
      : state.familySettings.cumulativeDrawCost
  });
  const drawEligibility = getDrawEligibility({
    child,
    settings: state.familySettings,
    businessDate,
    availablePrizeCount: prizes.length
  });
  points.canDraw = drawEligibility.canDraw;
  const drawRecords = state.drawRecords
    .filter((record) => record.childId === childId)
    .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)))
    .slice(0, 20);

  return Promise.resolve({
    child,
    actorType: 'parent',
    familySettings: state.familySettings,
    businessDate,
    points,
    drawEligibility,
    prizes,
    drawRecords
  });
}

function managePrizes(options) {
  const state = readState();
  if (!getChild(state, options.childId)) return Promise.reject(new Error('CHILD_NOT_FOUND'));
  const action = options.action;

  if (action === 'list') {
    return Promise.resolve({
      prizes: state.prizes.filter((prize) => !prize.deletedAt).sort((a, b) => a.sort - b.sort),
      familySettings: state.familySettings
    });
  }

  if (action === 'settings') {
    const next = Object.assign({}, state.familySettings);
    if (options.drawStyle !== undefined) {
      if (options.drawStyle !== 'chest' && options.drawStyle !== 'wheel') {
        return Promise.reject(new Error('INVALID_DRAW_STYLE'));
      }
      next.drawStyle = options.drawStyle;
    }
    ['cumulativeDrawCost', 'dailyDrawCost'].forEach((key) => {
      if (options[key] !== undefined) {
        const value = Number(options[key]);
        if (!Number.isInteger(value) || value < 1 || value > 10000) {
          throw new Error('INVALID_DRAW_COST');
        }
        next[key] = value;
      }
    });
    if (options.dailyDrawLimit !== undefined) {
      const limit = Number(options.dailyDrawLimit);
      if (!Number.isInteger(limit) || limit < 1 || limit > 10) {
        return Promise.reject(new Error('INVALID_DAILY_DRAW_LIMIT'));
      }
      next.dailyDrawLimit = limit;
    }
    state.familySettings = next;
    saveState(state);
    return Promise.resolve({ familySettings: next });
  }

  if (action === 'delete') {
    const prize = state.prizes.find((item) => item.prizeId === options.prizeId && !item.deletedAt);
    if (!prize) return Promise.reject(new Error('PRIZE_NOT_FOUND'));
    prize.enabled = false;
    prize.deletedAt = new Date().toISOString();
    saveState(state);
    return Promise.resolve({ deleted: true });
  }

  if (action === 'save') {
    const name = String(options.name || '').trim();
    const icon = String(options.icon || '🎁').trim();
    const description = String(options.description || '').trim();
    const weight = Number(options.weight);
    const unlimitedStock = options.unlimitedStock === true || Number(options.stock) === -1;
    const stock = unlimitedStock ? -1 : Number(options.stock);
    if (!name || name.length > 30) return Promise.reject(new Error('INVALID_PRIZE_NAME'));
    if (!icon || icon.length > 8) return Promise.reject(new Error('INVALID_PRIZE_ICON'));
    if (description.length > 80) return Promise.reject(new Error('INVALID_PRIZE_DESCRIPTION'));
    if (!Number.isInteger(weight) || weight < 1 || weight > 100000
      || (!unlimitedStock && (!Number.isInteger(stock) || stock < 0 || stock > 1000000))) {
      return Promise.reject(new Error('INVALID_PRIZE_RULE'));
    }

    let prize = options.prizeId
      ? state.prizes.find((item) => item.prizeId === options.prizeId && !item.deletedAt)
      : null;
    if (options.prizeId && !prize) return Promise.reject(new Error('PRIZE_NOT_FOUND'));
    if (!prize && state.prizes.filter((item) => !item.deletedAt).length >= 100) {
      return Promise.reject(new Error('PRIZE_LIMIT_REACHED'));
    }

    const now = new Date().toISOString();
    if (!prize) {
      prize = {
        prizeId: 'prize_' + Date.now() + '_' + Math.floor(Math.random() * 100000),
        familyId: state.familyId,
        createdAt: now,
        sort: state.prizes.length + 1
      };
      state.prizes.push(prize);
    }
    Object.assign(prize, {
      name,
      icon,
      description,
      weight,
      stock,
      enabled: options.enabled !== false,
      updatedAt: now
    });
    saveState(state);
    return Promise.resolve({ prize });
  }

  return Promise.reject(new Error('UNKNOWN_PRIZE_ACTION'));
}

function drawPrize(options) {
  const state = cloneState(readState());
  const child = getChild(state, options.childId);
  const requestId = String(options.requestId || '').trim();
  if (!child) return Promise.reject(new Error('CHILD_NOT_FOUND'));
  if (!requestId || requestId.length > 80) return Promise.reject(new Error('INVALID_DRAW_REQUEST'));

  const drawId = getDrawRecordId(child.childId, requestId);
  const existing = state.drawRecords.find((record) => record.drawId === drawId);
  if (existing) {
    const businessDate = getLocalBusinessDate();
    const pointsAfter = state.familySettings.pointMode === 'daily'
      ? (child.dailyPointDate === businessDate ? child.dailyPointBalance : 0)
      : child.pointBalance;
    return Promise.resolve({ alreadyDrawn: true, record: existing, pointsAfter });
  }

  const businessDate = getLocalBusinessDate();
  const availablePrizes = getAvailablePrizes(state.prizes);
  const eligibility = getDrawEligibility({
    child,
    settings: state.familySettings,
    businessDate,
    availablePrizeCount: availablePrizes.length
  });
  if (!eligibility.canDraw) return Promise.reject(new Error(eligibility.reason));

  const totalWeight = availablePrizes.reduce((total, prize) => total + Number(prize.weight), 0);
  const selection = selectWeightedPrize(availablePrizes, Math.floor(Math.random() * totalWeight));
  if (!selection) return Promise.reject(new Error('NO_AVAILABLE_PRIZES'));

  const prize = selection.prize;
  const now = new Date().toISOString();
  const balances = calculateDrawBalances({
    child,
    businessDate,
    pointCost: eligibility.pointCost,
    pointMode: eligibility.pointMode
  });
  const stockBefore = Number(prize.stock);
  const stockAfter = stockBefore > 0 ? stockBefore - 1 : -1;
  if (stockBefore > 0) prize.stock = stockAfter;

  const record = {
    drawId,
    familyId: state.familyId,
    childId: child.childId,
    prizeId: prize.prizeId,
    prizeName: prize.name,
    prizeIcon: prize.icon || '🎁',
    prizeDescription: prize.description || '',
    drawStyle: state.familySettings.drawStyle === 'wheel' ? 'wheel' : 'chest',
    pointMode: eligibility.pointMode,
    pointCost: eligibility.pointCost,
    businessDate,
    requestId,
    actorId: 'local-demo-parent',
    actorType: 'parent',
    ruleSnapshot: {
      pointMode: eligibility.pointMode,
      pointCost: eligibility.pointCost,
      dailyDrawLimit: eligibility.dailyDrawLimit
    },
    stockAfter,
    createdAt: now
  };

  Object.assign(child, balances, { updatedAt: now });
  state.drawRecords.push(record);
  state.pointLedger.push({
    ledgerId: 'ledger_' + drawId,
    familyId: state.familyId,
    childId: child.childId,
    delta: -eligibility.pointCost,
    sourceType: 'prize_draw',
    sourceId: drawId,
    actorId: record.actorId,
    actorType: record.actorType,
    businessDate,
    createdAt: now
  });

  // The demo adapter commits all related changes in one storage write.
  // It is intentionally single-device only; CloudBase is the multi-device source of truth.
  saveState(state);
  const pointsAfter = eligibility.pointMode === 'daily'
    ? balances.dailyPointBalance
    : balances.pointBalance;
  return Promise.resolve({ alreadyDrawn: false, record, pointsAfter });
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
  getRewards,
  managePrizes,
  drawPrize,
  updateChildProfile
};
