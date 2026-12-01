const cloud = require('wx-server-sdk');
const crypto = require('crypto');

cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV });
const db = cloud.database({ throwOnNotFound: false });

function hash(value) {
  return crypto.createHash('sha256').update(value).digest('hex').slice(0, 24);
}

function getBusinessDate(timezone) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: timezone || 'Asia/Shanghai',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit'
  }).formatToParts(new Date());
  const values = {};
  parts.forEach((part) => {
    if (part.type !== 'literal') values[part.type] = part.value;
  });
  return values.year + '-' + values.month + '-' + values.day;
}

function getAvailablePrizes(prizes) {
  return (prizes || [])
    .filter((prize) => {
      if (!prize || prize.enabled === false || prize.deletedAt) return false;
      const stock = Number(prize.stock);
      const weight = Number(prize.weight);
      return (stock === -1 || (Number.isInteger(stock) && stock > 0))
        && Number.isInteger(weight) && weight > 0;
    })
    .sort((a, b) => Number(a.sort || 0) - Number(b.sort || 0)
      || String(a.prizeId || '').localeCompare(String(b.prizeId || '')));
}

function getPointSummary(pointMode, child, businessDate) {
  const points = pointMode === 'daily'
    ? (child.dailyPointDate === businessDate ? Number(child.dailyPointBalance || 0) : 0)
    : Number(child.pointBalance || 0);
  const threshold = pointMode === 'daily' ? 7 : 10;
  const safePoints = Math.max(0, points);
  return {
    pointMode,
    points: safePoints,
    threshold,
    remaining: Math.max(0, threshold - safePoints),
    progress: Math.min(100, Math.round((safePoints / threshold) * 100)),
    canDraw: safePoints >= threshold
  };
}

function getDrawEligibility(child, settings, businessDate, availablePrizeCount) {
  const pointMode = settings.pointMode === 'daily' ? 'daily' : 'cumulative';
  const dailyPoints = child.dailyPointDate === businessDate
    ? Math.max(0, Number(child.dailyPointBalance || 0))
    : 0;
  const points = pointMode === 'daily' ? dailyPoints : Math.max(0, Number(child.pointBalance || 0));
  const pointCost = pointMode === 'daily'
    ? (Number.isInteger(Number(settings.dailyDrawCost)) && Number(settings.dailyDrawCost) > 0 ? Number(settings.dailyDrawCost) : 7)
    : (Number.isInteger(Number(settings.cumulativeDrawCost)) && Number(settings.cumulativeDrawCost) > 0 ? Number(settings.cumulativeDrawCost) : 10);
  const dailyDrawCount = child.dailyDrawDate === businessDate ? Number(child.dailyDrawCount || 0) : 0;
  const dailyDrawLimit = Number.isInteger(Number(settings.dailyDrawLimit)) && Number(settings.dailyDrawLimit) > 0
    ? Number(settings.dailyDrawLimit)
    : 1;
  let reason = '';
  if (availablePrizeCount < 1) reason = 'NO_AVAILABLE_PRIZES';
  else if (pointMode === 'daily' && dailyDrawCount >= dailyDrawLimit) reason = 'DAILY_DRAW_LIMIT_REACHED';
  else if (points < pointCost) reason = 'INSUFFICIENT_POINTS';
  return {
    pointMode,
    points,
    pointCost,
    remainingPoints: Math.max(0, pointCost - points),
    dailyDrawCount,
    dailyDrawLimit,
    canDraw: !reason,
    reason
  };
}

exports.main = async (event) => {
  const { OPENID } = cloud.getWXContext();
  const childId = event && event.childId;
  if (!OPENID) return { error: 'UNAUTHENTICATED' };
  if (!childId) return { error: 'CHILD_ID_REQUIRED' };

  try {
    const childResult = await db.collection('children').doc(childId).get();
    const child = childResult.data;
    if (!child) return { error: 'CHILD_NOT_FOUND' };

    const familyResult = await db.collection('families').doc(child.familyId).get();
    const family = familyResult.data;
    if (!family) return { error: 'FAMILY_NOT_FOUND' };

    let actorType = 'parent';
    if (family.ownerOpenId !== OPENID) {
      actorType = 'child';
      const bindingId = hash(OPENID + ':' + childId);
      const bindingResult = await db.collection('child_bindings').doc(bindingId).get();
      if (!bindingResult.data || bindingResult.data.status !== 'active') {
        return { error: 'CHILD_ACCESS_DENIED' };
      }
    }

    const settingsResult = await db.collection('family_settings').doc(child.familyId).get();
    const familySettings = settingsResult.data || {
      pointMode: 'cumulative',
      drawStyle: 'chest',
      timezone: family.timezone || 'Asia/Shanghai',
      cumulativeDrawCost: 10,
      dailyDrawCost: 7,
      dailyDrawLimit: 1
    };
    const businessDate = getBusinessDate(familySettings.timezone);
    const [prizeResult, recordResult] = await Promise.all([
      db.collection('prizes').where({ familyId: child.familyId, enabled: true }).limit(100).get(),
      db.collection('draw_records').where({ childId }).orderBy('createdAt', 'desc').limit(20).get()
    ]);

    const prizes = getAvailablePrizes(prizeResult.data || []);
    const records = (recordResult.data || []).map((record) => Object.assign({}, record));
    const points = getPointSummary(familySettings.pointMode, child, businessDate);
    const drawEligibility = getDrawEligibility(child, familySettings, businessDate, prizes.length);
    points.threshold = drawEligibility.pointCost;
    points.remaining = Math.max(0, drawEligibility.pointCost - points.points);
    points.progress = Math.min(100, Math.round((points.points / drawEligibility.pointCost) * 100));
    points.canDraw = drawEligibility.canDraw;

    return {
      child,
      actorType,
      familySettings,
      businessDate,
      points,
      drawEligibility,
      prizes,
      drawRecords: records
    };
  } catch (error) {
    console.error('getRewards failed', error);
    return { error: 'REWARDS_LOAD_FAILED' };
  }
};
