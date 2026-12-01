const config = require('../../config/index');
const { getLocalBusinessDate } = require('../../utils/date');
const { getPointSummary } = require('../../domain/points');
const { getAvailablePrizes, getDrawEligibility, selectWeightedPrize, calculateDrawBalances, isValidDrawRequestId } = require('../../domain/draw');

function getChild(state, childId) {
  return state.children.find((item) => item.childId === childId);
}

function getDrawRecordId(childId, requestId) {
  return 'draw_' + childId + '_' + requestId;
}

function bootstrap(state) {
  return {
    familyId: state.familyId,
    children: state.children,
    familySettings: state.familySettings,
    tasks: state.tasks
  };
}

function getDashboard(state, childId) {
  const child = getChild(state, childId);
  if (!child) {
    throw new Error('CHILD_NOT_FOUND');
  }

  const businessDate = getLocalBusinessDate(state.familySettings.timezone);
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

  return {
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
  };
}

function checkInTask(state, options) {
  const child = getChild(state, options.childId);
  const task = state.tasks.find((item) => item.taskId === options.taskId && item.enabled);

  if (!child) throw new Error('CHILD_NOT_FOUND');
  if (!task) throw new Error('TASK_NOT_FOUND');
  if (child.checkInMode !== 'parent_only' && child.checkInMode !== 'both') {
    throw new Error('CHILD_BINDING_REQUIRED');
  }

  const businessDate = getLocalBusinessDate(state.familySettings.timezone);
  const completionId = [child.childId, task.taskId, businessDate].join(':');
  const existing = state.completions.find((item) => item.childId === child.childId
    && item.taskId === task.taskId && item.businessDate === businessDate);

  if (existing) {
    return { alreadyCompleted: true, completion: existing };
  }

  const completedAt = new Date().toISOString();
  const completion = {
    completionId,
    familyId: state.familyId,
    childId: child.childId,
    taskId: task.taskId,
    businessDate,
    actorId: 'local-parent',
    actorType: 'parent',
    source: 'local',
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
  return { alreadyCompleted: false, completion };
}

function getRewards(state, childId) {
  const child = getChild(state, childId);
  if (!child) throw new Error('CHILD_NOT_FOUND');

  const businessDate = getLocalBusinessDate(state.familySettings.timezone);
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

  return {
    child,
    actorType: 'parent',
    familySettings: state.familySettings,
    businessDate,
    storageGeneration: state.storageGeneration || '',
    points,
    drawEligibility,
    prizes,
    drawRecords
  };
}

function managePrizes(state, options) {
  if (!getChild(state, options.childId)) throw new Error('CHILD_NOT_FOUND');
  const action = options.action;

  if (action === 'list') {
    return {
      prizes: state.prizes.filter((prize) => !prize.deletedAt).sort((a, b) => a.sort - b.sort),
      familySettings: state.familySettings
    };
  }

  if (action === 'settings') {
    const next = Object.assign({}, state.familySettings);
    if (options.drawStyle !== undefined) {
      if (options.drawStyle !== 'chest' && options.drawStyle !== 'wheel') {
        throw new Error('INVALID_DRAW_STYLE');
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
        throw new Error('INVALID_DAILY_DRAW_LIMIT');
      }
      next.dailyDrawLimit = limit;
    }
    state.familySettings = next;
    return { familySettings: next };
  }

  if (action === 'delete') {
    const prize = state.prizes.find((item) => item.prizeId === options.prizeId && !item.deletedAt);
    if (!prize) throw new Error('PRIZE_NOT_FOUND');
    prize.enabled = false;
    prize.deletedAt = new Date().toISOString();
    return { deleted: true };
  }

  if (action === 'save') {
    const name = String(options.name || '').trim();
    const icon = String(options.icon || '🎁').trim();
    const description = String(options.description || '').trim();
    const weight = Number(options.weight);
    const unlimitedStock = options.unlimitedStock === true || Number(options.stock) === -1;
    const stock = unlimitedStock ? -1 : Number(options.stock);
    if (!name || name.length > 30) throw new Error('INVALID_PRIZE_NAME');
    if (!icon || icon.length > 8) throw new Error('INVALID_PRIZE_ICON');
    if (description.length > 80) throw new Error('INVALID_PRIZE_DESCRIPTION');
    if (!Number.isInteger(weight) || weight < 1 || weight > 100000
      || (!unlimitedStock && (!Number.isInteger(stock) || stock < 0 || stock > 1000000))) {
      throw new Error('INVALID_PRIZE_RULE');
    }

    let prize = options.prizeId
      ? state.prizes.find((item) => item.prizeId === options.prizeId && !item.deletedAt)
      : null;
    if (options.prizeId && !prize) throw new Error('PRIZE_NOT_FOUND');
    if (!prize && state.prizes.filter((item) => !item.deletedAt).length >= 100) {
      throw new Error('PRIZE_LIMIT_REACHED');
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
    return { prize };
  }

  throw new Error('UNKNOWN_PRIZE_ACTION');
}

function drawPrize(state, options) {
  const child = getChild(state, options.childId);
  const requestId = String(options.requestId || '').trim();
  if (!child) throw new Error('CHILD_NOT_FOUND');
  if (!isValidDrawRequestId(requestId)) throw new Error('INVALID_DRAW_REQUEST');

  const drawId = getDrawRecordId(child.childId, requestId);
  const existing = state.drawRecords.find((record) => record.childId === child.childId && record.requestId === requestId);
  if (existing) {
    const businessDate = getLocalBusinessDate(state.familySettings.timezone);
    const pointsAfter = state.familySettings.pointMode === 'daily'
      ? (child.dailyPointDate === businessDate ? child.dailyPointBalance : 0)
      : child.pointBalance;
    return { alreadyDrawn: true, record: existing, pointsAfter };
  }

  const businessDate = getLocalBusinessDate(state.familySettings.timezone);
  const availablePrizes = getAvailablePrizes(state.prizes);
  const eligibility = getDrawEligibility({
    child,
    settings: state.familySettings,
    businessDate,
    availablePrizeCount: availablePrizes.length
  });
  if (!eligibility.canDraw) throw new Error(eligibility.reason);

  const totalWeight = availablePrizes.reduce((total, prize) => total + Number(prize.weight), 0);
  const selection = selectWeightedPrize(availablePrizes, Math.floor(Math.random() * totalWeight));
  if (!selection) throw new Error('NO_AVAILABLE_PRIZES');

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
    actorId: 'local-parent',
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

  const pointsAfter = eligibility.pointMode === 'daily'
    ? balances.dailyPointBalance
    : balances.pointBalance;
  return { alreadyDrawn: false, record, pointsAfter };
}

function updateChildProfile(state, options) {
  const child = getChild(state, options.childId);
  if (!child) throw new Error('CHILD_NOT_FOUND');

  if (options.checkInMode === 'child_only') {
    throw new Error('CHILD_BINDING_REQUIRED');
  }

  if (typeof options.nickname === 'string') {
    const nickname = options.nickname.trim();
    if (!nickname || nickname.length > 12) {
      throw new Error('INVALID_NICKNAME');
    }
    child.nickname = nickname;
  }

  if (options.avatarId) {
    const validAvatar = config.avatarOptions.some((item) => item.id === options.avatarId);
    if (!validAvatar) throw new Error('INVALID_AVATAR');
    child.avatarId = options.avatarId;
  }

  if (options.checkInMode) {
    if (['parent_only', 'child_only', 'both'].indexOf(options.checkInMode) < 0) {
      throw new Error('INVALID_CHECK_IN_MODE');
    }
    child.checkInMode = options.checkInMode;
  }
  return child;
}

module.exports = { bootstrap, getDashboard, checkInTask, getRewards, managePrizes, drawPrize, updateChildProfile };
