const POINT_MODES = {
  CUMULATIVE: 'cumulative',
  DAILY: 'daily'
};

const DEFAULT_DRAW_RULES = {
  cumulativeDrawCost: 10,
  dailyDrawCost: 7,
  dailyDrawLimit: 1
};
const MAX_DRAW_CHANCE_GRANT = 100;

function getDrawChanceBalance(state, childId) {
  if (!state.drawChanceGrants || !state.drawChanceGrants.length) return 0;
  const granted = state.drawChanceGrants.reduce((total, row) => row.childId === childId ? total + row.quantity : total, 0);
  const used = state.drawRecords.reduce((total, row) => row.childId === childId && row.payment === 'gift' ? total + 1 : total, 0);
  return granted - used;
}

const WHEEL_COLORS = [
  '#F7D98D', '#BDE7D0', '#C9DDF8', '#F5C9D4',
  '#E2D4F7', '#F4C9A8', '#B8E0E8', '#F1D5A8'
];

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
  const drawChances = source.drawChances || 0;
  let reason = '';

  if (Number(source.availablePrizeCount || 0) < 1) {
    reason = 'NO_AVAILABLE_PRIZES';
  } else if (!drawChances && pointMode === POINT_MODES.DAILY && dailyDrawCount >= rules.dailyDrawLimit) {
    reason = 'DAILY_DRAW_LIMIT_REACHED';
  } else if (!drawChances && points < pointCost) {
    reason = 'INSUFFICIENT_POINTS';
  }

  return {
    pointMode,
    points,
    pointCost: drawChances ? 0 : pointCost,
    remainingPoints: drawChances ? 0 : Math.max(0, pointCost - points),
    drawChances,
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

  // pointBalance is the shared available balance; dailyPointBalance is the
  // same-day subset. A draw consumes from both so mode switching cannot
  // make already-spent points available a second time.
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

function isValidDrawRequestId(value) {
  const requestId = String(value || '').trim();
  return requestId.length > 0
    && requestId.length <= 80
    && /^[A-Za-z0-9._:-]+$/.test(requestId);
}

function buildWheelSegments(prizes) {
  const candidates = getAvailablePrizes(prizes);
  const totalWeight = candidates.reduce((total, prize) => total + Number(prize.weight), 0);
  if (!totalWeight) {
    return {
      background: 'conic-gradient(#F7D98D 0deg 45deg, #BDE7D0 45deg 90deg, #C9DDF8 90deg 135deg, #F5C9D4 135deg 180deg, #E2D4F7 180deg 225deg, #F7D98D 225deg 270deg, #BDE7D0 270deg 315deg, #C9DDF8 315deg 360deg)',
      segments: [],
      totalWeight: 0
    };
  }

  let accumulatedWeight = 0;
  const segments = candidates.map((prize, index) => {
    const startAngle = accumulatedWeight / totalWeight * 360;
    accumulatedWeight += Number(prize.weight);
    const endAngle = accumulatedWeight / totalWeight * 360;
    return {
      prizeId: prize.prizeId,
      index,
      color: WHEEL_COLORS[index % WHEEL_COLORS.length],
      startAngle,
      endAngle,
      centerAngle: (startAngle + endAngle) / 2
    };
  });

  const stops = segments.map((segment) => (
    segment.color + ' ' + segment.startAngle.toFixed(4) + 'deg ' + segment.endAngle.toFixed(4) + 'deg'
  ));

  return {
    background: 'conic-gradient(' + stops.join(', ') + ')',
    segments,
    totalWeight
  };
}

function getWheelTargetRotation(currentRotation, prizeId, segments) {
  const segment = (segments || []).find((item) => item.prizeId === prizeId);
  if (!segment) return null;

  const current = Math.max(0, Number(currentRotation) || 0);
  const nextFullTurn = Math.ceil((current + 1) / 360) * 360;
  // Four full turns plus the offset that places the selected weighted segment
  // under the fixed top pointer.
  return Number((nextFullTurn + 1440 - segment.centerAngle).toFixed(3));
}

module.exports = {
  MAX_DRAW_CHANCE_GRANT,
  getDrawChanceBalance,
  POINT_MODES,
  DEFAULT_DRAW_RULES,
  WHEEL_COLORS,
  getDrawRules,
  getDailyPoints,
  getDailyDrawCount,
  getDrawEligibility,
  getAvailablePrizes,
  selectWeightedPrize,
  calculateDrawBalances,
  isValidDrawRequestId,
  buildWheelSegments,
  getWheelTargetRotation
};
