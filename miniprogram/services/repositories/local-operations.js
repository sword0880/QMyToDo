const family = require('./family-operations');
const config = require('../../config/index');
const { getLocalBusinessDate } = require('../../utils/date');
const { getPointSummary } = require('../../domain/points');
const { getAvailablePrizes, getDrawEligibility, selectWeightedPrize, calculateDrawBalances, isValidDrawRequestId,
  getDrawChanceBalance, MAX_DRAW_CHANCE_GRANT } = require('../../domain/draw');
const { canActorCheckIn } = require('../../domain/check-in');

const localActor = { actorId: 'local-parent', actorType: 'parent', source: 'local' };

function getChild(state, childId) {
  return state.children.find((item) => item.childId === childId);
}

function getDrawRecordId(childId, requestId) {
  return 'draw_' + childId + '_' + requestId;
}

function bootstrap(state) {
  return {
    familyId: state.familyId,
    storageGeneration: state.storageGeneration || '',
    children: state.children,
    familySettings: family.effectiveSettings(state.familySettings),
    tasks: state.tasks
  };
}

function completedTaskIds(state, childId, businessDate) {
  const reversed = new Set(state.corrections.filter((row) => row.kind === 'reversal').map((row) => row.completionId));
  return state.completions
    .filter((item) => item.childId === childId && item.businessDate === businessDate && !reversed.has(item.completionId))
    .map((item) => item.taskId);
}

function buildDashboardSummary(state) {
  const businessDate = getLocalBusinessDate(state.familySettings.timezone);
  const latestCompletionDate = state.completions.reduce((latest, row) => row.businessDate > latest ? row.businessDate : latest, '');
  return {
    businessDate,
    latestCompletionDate,
    children: state.children.map(({ childId }) => ({
      childId,
      completedIds: completedTaskIds(state, childId, businessDate),
      drawChances: getDrawChanceBalance(state, childId)
    }))
  };
}

function getDashboard(state, childId, summary) {
  const child = getChild(state, childId);
  if (!child) throw new Error('CHILD_NOT_FOUND');
  const businessDate = getLocalBusinessDate(state.familySettings.timezone);
  const cached = summary && summary.children.find((row) => row.childId === childId);
  const canUseSummary = cached && (summary.businessDate === businessDate || businessDate > summary.latestCompletionDate);
  if (!canUseSummary && !state.completions) return null;
  const completedIds = canUseSummary ? (summary.businessDate === businessDate ? cached.completedIds : [])
    : completedTaskIds(state, childId, businessDate);
  const settings = family.effectiveSettings(state.familySettings, businessDate);
  const dailyPoints = child.dailyPointDate === businessDate
    ? child.dailyPointBalance
    : 0;

  const configuredThreshold = settings.pointMode === 'daily'
    ? settings.dailyDrawCost
    : settings.cumulativeDrawCost;
  const points = getPointSummary({
    pointMode: settings.pointMode,
    cumulativePoints: child.pointBalance,
    dailyPoints,
    threshold: configuredThreshold
  });

  return {
    child,
    familySettings: settings,
    businessDate,
    points,
    drawChances: canUseSummary ? cached.drawChances : getDrawChanceBalance(state, childId),
    tasks: state.tasks
      .filter((task) => family.taskAvailable(task, childId, businessDate))
      .sort((a, b) => a.sort - b.sort)
      .map((task) => Object.assign({}, task, {
        completed: completedIds.indexOf(task.taskId) >= 0
      }))
  };
}

function checkInTask(state, options, actor = localActor) {
  const child = getChild(state, options.childId);
  if (!child) throw new Error('CHILD_NOT_FOUND');
  const task = state.tasks.find((item) => item.taskId === options.taskId);
  const businessDate = getLocalBusinessDate(state.familySettings.timezone);
  const requestId = options.requestId ? String(options.requestId).trim() : '';
  if (options.requestId && !isValidDrawRequestId(requestId)) throw new Error('INVALID_CHECKIN_REQUEST');
  const previous = requestId && state.completions.find((item) => item.childId === child.childId && item.requestId === requestId);
  if (previous) {
    if (previous.taskId !== options.taskId) throw new Error('CHECKIN_REQUEST_CONFLICT');
    return { alreadyCompleted: true, completion: previous, reversed: state.corrections.some((row) => row.kind === 'reversal' && row.completionId === previous.completionId) };
  }
  if (!task) throw new Error('TASK_NOT_FOUND');
  if (!canActorCheckIn(child.checkInMode, actor.actorType)) {
    throw new Error(actor.source === 'local' ? 'CHILD_BINDING_REQUIRED' : 'CHECK_IN_FORBIDDEN');
  }
  if (!family.taskAvailable(task, child.childId, businessDate)) throw new Error('TASK_NOT_AVAILABLE');
  const attempts = state.completions.filter((item) => item.childId === child.childId && item.taskId === task.taskId && item.businessDate === businessDate);
  const reversed = new Set(state.corrections.filter((row) => row.kind === 'reversal').map((row) => row.completionId));
  const existing = attempts.find((item) => !reversed.has(item.completionId));
  if (existing) return { alreadyCompleted: true, completion: existing };
  const baseId = [child.childId, task.taskId, businessDate].join(':');
  const completionId = attempts.length ? baseId + ':attempt-' + (attempts.length + 1) : baseId;
  const completedAt = new Date().toISOString();
  const completion = {
    completionId,
    familyId: state.familyId,
    childId: child.childId,
    taskId: task.taskId,
    taskSnapshot: family.taskSnapshot(task),
    businessDate,
    actorId: actor.actorId,
    actorType: actor.actorType,
    source: actor.source,
    requestId: requestId || completionId,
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

function getRewards(state, childId, actor = localActor) {
  const child = getChild(state, childId);
  if (!child) throw new Error('CHILD_NOT_FOUND');

  const businessDate = getLocalBusinessDate(state.familySettings.timezone);
  const settings = family.effectiveSettings(state.familySettings, businessDate);
  const prizes = getAvailablePrizes(state.prizes);
  const dailyPoints = child.dailyPointDate === businessDate ? child.dailyPointBalance : 0;
  const points = getPointSummary({
    pointMode: settings.pointMode,
    cumulativePoints: child.pointBalance,
    dailyPoints,
    threshold: settings.pointMode === 'daily'
      ? settings.dailyDrawCost
      : settings.cumulativeDrawCost
  });
  const drawEligibility = getDrawEligibility({
    child,
    settings,
    businessDate,
    drawChances: getDrawChanceBalance(state, childId),
    availablePrizeCount: prizes.length
  });
  points.canDraw = drawEligibility.canDraw;
  const drawRecords = state.drawRecords
    .filter((record) => record.childId === childId)
    .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)))
    .slice(0, 20);

  return {
    child,
    actorType: actor.actorType,
    familySettings: settings,
    businessDate,
    storageGeneration: state.storageGeneration || '',
    points,
    drawEligibility,
    prizes,
    drawRecords
  };
}

function grantDrawChances(state, options, actor) {
  if (actor.actorType !== 'parent') throw new Error('PARENT_ACCESS_REQUIRED');
  const { childId, quantity, requestId } = options;
  if (!Number.isInteger(quantity) || quantity < 1 || quantity > MAX_DRAW_CHANCE_GRANT
    || typeof requestId !== 'string' || requestId !== requestId.trim() || !isValidDrawRequestId(requestId)) {
    throw new Error('INVALID_DRAW_CHANCE_GRANT');
  }

  const grants = state.drawChanceGrants || [];
  const existing = grants.find((row) => row.requestId === requestId);
  if (existing) {
    if (existing.childId !== childId || existing.quantity !== quantity) throw new Error('DRAW_CHANCE_REQUEST_CONFLICT');
    return { record: existing };
  }

  const record = {
    grantId: 'grant_' + requestId,
    familyId: state.familyId,
    childId,
    quantity,
    requestId,
    actorId: actor.actorId,
    actorType: actor.actorType,
    source: actor.source,
    businessDate: getLocalBusinessDate(state.familySettings.timezone),
    createdAt: new Date().toISOString()
  };
  grants.push(record);
  state.drawChanceGrants = grants;
  return { record };
}

function managePrizes(state, options, actor = localActor) {
  if (!getChild(state, options.childId)) throw new Error('CHILD_NOT_FOUND');
  const action = options.action;

  if (action === 'list') {
    return {
      familyId: state.familyId,
      storageGeneration: state.storageGeneration || '',
      children: state.children.map(({ childId, nickname }) => ({ childId, nickname, drawChances: getDrawChanceBalance(state, childId) })),
      prizes: state.prizes.filter((prize) => !prize.deletedAt).sort((a, b) => a.sort - b.sort),
      familySettings: family.effectiveSettings(state.familySettings)
    };
  }

  if (action === 'grantDrawChances') return grantDrawChances(state, options, actor);

  if (action === 'settings') {
    const next = family.effectiveSettings(state.familySettings);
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

  if (action === 'move') {
    const rows = state.prizes.filter((item) => !item.deletedAt).sort((a, b) => a.sort - b.sort);
    const index = rows.findIndex((item) => item.prizeId === options.prizeId);
    if (index < 0 || ![-1, 1].includes(options.direction)) throw new Error('INVALID_PRIZE_ORDER');
    const target = index + options.direction;
    if (target >= 0 && target < rows.length) {
      [rows[index], rows[target]] = [rows[target], rows[index]];
      rows.forEach((row, i) => { row.sort = i + 1; });
    }
    return { prizes: rows };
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

function drawPrize(state, options, actor = localActor) {
  const child = getChild(state, options.childId);
  const requestId = String(options.requestId || '').trim();
  if (!child) throw new Error('CHILD_NOT_FOUND');
  if (!isValidDrawRequestId(requestId)) throw new Error('INVALID_DRAW_REQUEST');

  const businessDate = getLocalBusinessDate(state.familySettings.timezone);
  const settings = family.effectiveSettings(state.familySettings, businessDate);
  const drawId = getDrawRecordId(child.childId, requestId);
  const existing = state.drawRecords.find((record) => record.childId === child.childId && record.requestId === requestId);
  if (existing) {
    const pointsAfter = settings.pointMode === 'daily'
      ? (child.dailyPointDate === businessDate ? child.dailyPointBalance : 0)
      : child.pointBalance;
    return { alreadyDrawn: true, record: existing, pointsAfter };
  }

  const availablePrizes = getAvailablePrizes(state.prizes);
  const eligibility = getDrawEligibility({
    child,
    settings,
    businessDate,
    drawChances: getDrawChanceBalance(state, child.childId),
    availablePrizeCount: availablePrizes.length
  });
  if (!eligibility.canDraw) throw new Error(eligibility.reason);
  const useGift = eligibility.drawChances > 0;
  if (options.payment !== undefined && options.payment !== (useGift ? 'gift' : 'points')) {
    throw new Error('DRAW_PAYMENT_CHANGED');
  }

  const totalWeight = availablePrizes.reduce((total, prize) => total + Number(prize.weight), 0);
  const selection = selectWeightedPrize(availablePrizes, Math.floor(Math.random() * totalWeight));
  if (!selection) throw new Error('NO_AVAILABLE_PRIZES');

  const prize = selection.prize;
  const now = new Date().toISOString();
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
    drawStyle: settings.drawStyle === 'wheel' ? 'wheel' : 'chest',
    pointMode: eligibility.pointMode,
    pointCost: eligibility.pointCost,
    businessDate,
    requestId,
    actorId: actor.actorId,
    actorType: actor.actorType,
    ruleSnapshot: {
      pointMode: eligibility.pointMode,
      pointCost: eligibility.pointCost,
      dailyDrawLimit: eligibility.dailyDrawLimit
    },
    stockAfter,
    createdAt: now
  };

  state.drawRecords.push(record);
  if (useGift) {
    record.payment = 'gift';
  } else {
    const balances = calculateDrawBalances({ child, businessDate, pointCost: eligibility.pointCost, pointMode: eligibility.pointMode });
    Object.assign(child, balances, { updatedAt: now });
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
  }

  const pointsAfter = eligibility.pointMode === 'daily'
    ? (child.dailyPointDate === businessDate ? child.dailyPointBalance : 0)
    : child.pointBalance;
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

module.exports = { bootstrap, getDashboard, buildDashboardSummary, checkInTask, getRewards, managePrizes, drawPrize, updateChildProfile, ...family };
