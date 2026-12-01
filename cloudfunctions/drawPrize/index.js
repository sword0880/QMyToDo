const cloud = require('wx-server-sdk');
const crypto = require('crypto');

cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV });
const db = cloud.database({ throwOnNotFound: false });

function hash(value, length) {
  return crypto.createHash('sha256').update(value).digest('hex').slice(0, length || 32);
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

function getDrawEligibility(child, settings, businessDate, availablePrizeCount) {
  const pointMode = settings.pointMode === 'daily' ? 'daily' : 'cumulative';
  const dailyPoints = child.dailyPointDate === businessDate
    ? Math.max(0, Number(child.dailyPointBalance || 0))
    : 0;
  const points = pointMode === 'daily'
    ? dailyPoints
    : Math.max(0, Number(child.pointBalance || 0));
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

  return { pointMode, points, pointCost, dailyDrawCount, dailyDrawLimit, canDraw: !reason, reason };
}

function selectWeightedPrize(prizes, randomValue) {
  const candidates = getAvailablePrizes(prizes);
  if (!candidates.length) return null;
  const totalWeight = candidates.reduce((total, prize) => total + Number(prize.weight), 0);
  if (!totalWeight) return null;
  let cursor = Math.max(0, Math.min(totalWeight - 1, Math.floor(Number(randomValue) || 0)));
  for (let index = 0; index < candidates.length; index += 1) {
    const weight = Number(candidates[index].weight);
    if (cursor < weight) return { prize: candidates[index], index, totalWeight };
    cursor -= weight;
  }
  return null;
}

function calculateDrawBalances(child, businessDate, pointCost, pointMode) {
  const dailyBase = child.dailyPointDate === businessDate
    ? Math.max(0, Number(child.dailyPointBalance || 0))
    : 0;
  const balances = {
    pointBalance: Math.max(0, Number(child.pointBalance || 0) - pointCost),
    dailyPointDate: businessDate,
    dailyPointBalance: Math.max(0, dailyBase - pointCost)
  };
  if (pointMode === 'daily') {
    const previousCount = child.dailyDrawDate === businessDate ? Number(child.dailyDrawCount || 0) : 0;
    balances.dailyDrawDate = businessDate;
    balances.dailyDrawCount = previousCount + 1;
  }
  return balances;
}

function getErrorCode(error) {
  return error && (error.code || error.message) ? String(error.code || error.message) : 'DRAW_FAILED';
}

exports.main = async (event) => {
  const { OPENID } = cloud.getWXContext();
  const childId = event && event.childId;
  const requestId = String(event && event.requestId || '').trim();

  if (!OPENID) return { error: 'UNAUTHENTICATED' };
  if (!childId || !requestId || requestId.length > 80 || !/^[A-Za-z0-9._:-]+$/.test(requestId)) {
    return { error: 'INVALID_DRAW_REQUEST' };
  }

  try {
    const childSnapshot = await db.collection('children').doc(childId).get();
    const initialChild = childSnapshot.data;
    if (!initialChild) return { error: 'CHILD_NOT_FOUND' };

    // CloudBase transactions support document reads/writes, not where queries.
    // Discover candidate IDs before the transaction, then re-read every candidate
    // document inside the transaction before choosing and decrementing stock.
    const prizeSnapshot = await db.collection('prizes')
      .where({ familyId: initialChild.familyId, enabled: true })
      .limit(100)
      .get();
    const candidateIds = (prizeSnapshot.data || [])
      .filter((item) => !item.deletedAt && Number(item.stock) !== 0 && Number(item.weight) > 0)
      .sort((a, b) => Number(a.sort || 0) - Number(b.sort || 0)
        || String(a.prizeId || '').localeCompare(String(b.prizeId || '')))
      .map((item) => item.prizeId);

    const drawId = 'draw_' + hash(childId + ':' + requestId, 32);
    const ledgerId = 'ledger_' + hash('draw:' + drawId, 32);

    const result = await db.runTransaction(async (transaction) => {
      const childResult = await transaction.collection('children').doc(childId).get();
      const currentChild = childResult.data;
      if (!currentChild) throw new Error('CHILD_NOT_FOUND');

      const familyResult = await transaction.collection('families').doc(currentChild.familyId).get();
      const family = familyResult.data;
      if (!family) throw new Error('FAMILY_NOT_FOUND');

      const actorType = family.ownerOpenId === OPENID ? 'parent' : 'child';
      if (actorType === 'child') {
        const bindingId = hash(OPENID + ':' + childId, 24);
        const bindingResult = await transaction.collection('child_bindings').doc(bindingId).get();
        if (!bindingResult.data || bindingResult.data.status !== 'active') {
          throw new Error('CHILD_ACCESS_DENIED');
        }
      }

      const recordRef = transaction.collection('draw_records').doc(drawId);
      const existingRecord = await recordRef.get();
      if (existingRecord.data) {
        const existingSettingsResult = await transaction.collection('family_settings').doc(currentChild.familyId).get();
        const existingSettings = existingSettingsResult.data || {};
        const existingDate = getBusinessDate(existingSettings.timezone || family.timezone);
        const currentPoints = existingSettings.pointMode === 'daily'
          ? (currentChild.dailyPointDate === existingDate ? Number(currentChild.dailyPointBalance || 0) : 0)
          : Number(currentChild.pointBalance || 0);
        return {
          alreadyDrawn: true,
          record: existingRecord.data,
          pointsAfter: currentPoints
        };
      }

      const settingsResult = await transaction.collection('family_settings').doc(currentChild.familyId).get();
      const settings = settingsResult.data || {
        pointMode: 'cumulative',
        drawStyle: 'chest',
        timezone: family.timezone || 'Asia/Shanghai',
        cumulativeDrawCost: 10,
        dailyDrawCost: 7,
        dailyDrawLimit: 1
      };
      const businessDate = getBusinessDate(settings.timezone || family.timezone);
      const eligibility = getDrawEligibility(currentChild, settings, businessDate, candidateIds.length);
      if (!eligibility.canDraw) throw new Error(eligibility.reason);

      const prizeResults = await Promise.all(candidateIds.map((prizeId) => (
        transaction.collection('prizes').doc(prizeId).get()
      )));
      const currentPrizes = prizeResults
        .map((prizeResult) => prizeResult.data)
        .filter((prize) => prize && prize.familyId === currentChild.familyId);

      const availablePrizes = getAvailablePrizes(currentPrizes);
      const totalWeight = availablePrizes.reduce((total, prize) => total + Number(prize.weight), 0);
      if (!totalWeight) throw new Error('NO_AVAILABLE_PRIZES');
      const selection = selectWeightedPrize(availablePrizes, crypto.randomInt(0, totalWeight));
      if (!selection) throw new Error('NO_AVAILABLE_PRIZES');

      const selectedPrize = selection.prize;
      const now = new Date();
      const balances = calculateDrawBalances(currentChild, businessDate, eligibility.pointCost, eligibility.pointMode);
      const drawStyle = settings.drawStyle === 'wheel' ? 'wheel' : 'chest';
      const stockBefore = Number(selectedPrize.stock);
      const stockAfter = stockBefore > 0 ? stockBefore - 1 : -1;
      const record = {
        drawId,
        familyId: currentChild.familyId,
        childId,
        prizeId: selectedPrize.prizeId,
        prizeName: selectedPrize.name,
        prizeIcon: selectedPrize.icon || '🎁',
        prizeDescription: selectedPrize.description || '',
        drawStyle,
        pointMode: eligibility.pointMode,
        pointCost: eligibility.pointCost,
        businessDate,
        requestId,
        actorId: OPENID,
        actorType,
        wheelIndex: selection.index,
        wheelSize: availablePrizes.length,
        stockAfter,
        ruleSnapshot: {
          pointMode: eligibility.pointMode,
          pointCost: eligibility.pointCost,
          dailyDrawLimit: eligibility.dailyDrawLimit
        },
        createdAt: now
      };

      if (stockBefore > 0) {
        await transaction.collection('prizes').doc(selectedPrize.prizeId).update({
          data: { stock: stockAfter, updatedAt: now }
        });
      }

      await recordRef.set({ data: record });
      await transaction.collection('point_ledger').doc(ledgerId).set({
        data: {
          ledgerId,
          familyId: currentChild.familyId,
          childId,
          delta: -eligibility.pointCost,
          sourceType: 'prize_draw',
          sourceId: drawId,
          actorId: OPENID,
          actorType,
          businessDate,
          createdAt: now
        }
      });
      await transaction.collection('children').doc(childId).update({
        data: Object.assign({}, balances, { updatedAt: now })
      });

      const pointsAfter = eligibility.pointMode === 'daily'
        ? balances.dailyPointBalance
        : balances.pointBalance;
      return { alreadyDrawn: false, record, pointsAfter };
    }, 5);

    return result || { error: 'DRAW_FAILED' };
  } catch (error) {
    console.error('drawPrize failed', error);
    return { error: getErrorCode(error) };
  }
};
