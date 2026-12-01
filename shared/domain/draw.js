const POINT_MODES = {
  CUMULATIVE: 'cumulative',
  DAILY: 'daily'
};

const DEFAULT_DRAW_RULES = {
  cumulativeDrawCost: 10,
  dailyDrawCost: 7,
  dailyDrawLimit: 1
};

function positiveInteger(value, fallback, maximum) {
  const number = Number(value);
  if (!Number.isInteger(number) || number < 1 || number > maximum) return fallback;
  return number;
}

function getDrawRules(settings) {
  const source = settings || {};
  return {
    cumulativeDrawCost: positiveInteger(source.cumulativeDrawCost, DEFAULT_DRAW_RULES.cumulativeDrawCost, 10000),
    dailyDrawCost: positiveInteger(source.dailyDrawCost, DEFAULT_DRAW_RULES.dailyDrawCost, 10000),
    dailyDrawLimit: positiveInteger(source.dailyDrawLimit, DEFAULT_DRAW_RULES.dailyDrawLimit, 10)
  };
}

function getDailyPoints(child, businessDate) {
  if (!child || child.dailyPointDate !== businessDate) return 0;
  return Math.max(0, Number(child.dailyPointBalance || 0));
}

function getDailyDrawCount(child, businessDate) {
  if (!child || child.dailyDrawDate !== businessDate) return 0;
  return Math.max(0, Number(child.dailyDrawCount || 0));
}

function getDrawEligibility(options) {
  const source = options || {};
  const child = source.child || {};
  const settings = source.settings || {};
  const businessDate = source.businessDate;
  const pointMode = settings.pointMode === POINT_MODES.DAILY
    ? POINT_MODES.DAILY
    : POINT_MODES.CUMULATIVE;
  const rules = getDrawRules(settings);
  const points = pointMode === POINT_MODES.DAILY
    ? getDailyPoints(child, businessDate)
    : Math.max(0, Number(child.pointBalance || 0));
  const pointCost = pointMode === POINT_MODES.DAILY
    ? rules.dailyDrawCost
    : rules.cumulativeDrawCost;
  const dailyDrawCount = getDailyDrawCount(child, businessDate);
  let reason = '';

  if (Number(source.availablePrizeCount || 0) < 1) {
    reason = 'NO_AVAILABLE_PRIZES';
  } else if (pointMode === POINT_MODES.DAILY && dailyDrawCount >= rules.dailyDrawLimit) {
    reason = 'DAILY_DRAW_LIMIT_REACHED';
  } else if (points < pointCost) {
    reason = 'INSUFFICIENT_POINTS';
  }

  return {
    pointMode,
    points,
    pointCost,
    remainingPoints: Math.max(0, pointCost - points),
    dailyDrawCount,
    dailyDrawLimit: rules.dailyDrawLimit,
    canDraw: !reason,
    reason
  };
}

function getAvailablePrizes(prizes) {
  return (prizes || [])
    .filter((prize) => {
      if (!prize || prize.enabled === false || prize.deletedAt) return false;
      const stock = Number(prize.stock);
      const weight = Number(prize.weight);
      const hasStock = stock === -1 || (Number.isInteger(stock) && stock > 0);
      return hasStock && Number.isInteger(weight) && weight > 0;
    })
    .sort((a, b) => Number(a.sort || 0) - Number(b.sort || 0)
      || String(a.prizeId || '').localeCompare(String(b.prizeId || '')));
}

function selectWeightedPrize(prizes, randomValue) {
  const candidates = getAvailablePrizes(prizes);
  if (!candidates.length) return null;

  const totalWeight = candidates.reduce((total, prize) => total + Number(prize.weight), 0);
  if (!totalWeight) return null;

  const value = Math.max(0, Math.min(totalWeight - 1, Math.floor(Number(randomValue) || 0)));
  let cursor = value;
  for (let index = 0; index < candidates.length; index += 1) {
    const weight = Number(candidates[index].weight);
    if (cursor < weight) {
      return {
        prize: candidates[index],
        index,
        totalWeight
      };
    }
    cursor -= weight;
  }
  return null;
}

function calculateDrawBalances(options) {
  const source = options || {};
  const child = source.child || {};
  const businessDate = source.businessDate;
  const pointCost = Number(source.pointCost || 0);
  const pointMode = source.pointMode === POINT_MODES.DAILY ? POINT_MODES.DAILY : POINT_MODES.CUMULATIVE;
  const dailyBase = getDailyPoints(child, businessDate);
  const previousDailyDrawCount = getDailyDrawCount(child, businessDate);

  const balances = {
    pointBalance: Math.max(0, Number(child.pointBalance || 0) - pointCost),
    dailyPointDate: businessDate,
    dailyPointBalance: Math.max(0, dailyBase - pointCost)
  };

  if (pointMode === POINT_MODES.DAILY) {
    balances.dailyDrawDate = businessDate;
    balances.dailyDrawCount = previousDailyDrawCount + 1;
  }

  return balances;
}

module.exports = {
  POINT_MODES,
  DEFAULT_DRAW_RULES,
  getDrawRules,
  getDailyPoints,
  getDailyDrawCount,
  getDrawEligibility,
  getAvailablePrizes,
  selectWeightedPrize,
  calculateDrawBalances
};
