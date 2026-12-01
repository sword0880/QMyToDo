const { getLocalBusinessDate } = require('../utils/date');

function validDate(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(value + 'T00:00:00Z');
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

function nextDate(date) {
  if (!validDate(date)) throw new Error('INVALID_BUSINESS_DATE');
  return new Date(new Date(date + 'T00:00:00Z').getTime() + 86400000).toISOString().slice(0, 10);
}

function getWeekday(date) {
  const day = new Date(date + 'T00:00:00Z').getUTCDay();
  return day === 0 ? 7 : day;
}

function taskAvailable(task, childId, date) {
  return !!task.enabled && !task.deletedAt
    && (!task.applicableChildIds || task.applicableChildIds.includes(childId))
    && (!task.effectiveFrom || task.effectiveFrom <= date)
    && (task.repeat !== 'weekly' || (task.weekdays || []).includes(getWeekday(date)));
}

function taskSnapshot(task, legacy = false) {
  return { title: task.title, icon: task.icon || '⭐', pointValue: 1, legacy,
    applicableChildIds: (task.applicableChildIds || []).slice(), effectiveFrom: task.effectiveFrom || '',
    repeat: task.repeat || 'daily', weekdays: (task.weekdays || []).slice() };
}

function effectiveSettings(settings, date = getLocalBusinessDate(settings.timezone)) {
  const next = Object.assign({}, settings);
  if (next.pendingPointMode && next.pendingPointMode.effectiveDate <= date) {
    next.pointMode = next.pendingPointMode.pointMode;
    delete next.pendingPointMode;
  }
  return next;
}

function applyPointMovement(child, delta, date, originalDate = date) {
  const pointBalance = child.pointBalance + delta;
  if (!Number.isSafeInteger(pointBalance) || pointBalance < 0) throw new Error('INSUFFICIENT_POINTS');
  const dailyBase = child.dailyPointDate === date ? child.dailyPointBalance : 0;
  // Historical reversal removes from cumulative points, not today's earnings;
  // today's available subset can never exceed the cumulative balance.
  const dailyDelta = originalDate === date ? delta : 0;
  return {
    pointBalance,
    dailyPointDate: date,
    dailyPointBalance: Math.min(pointBalance, Math.max(0, dailyBase + dailyDelta))
  };
}

module.exports = { validDate, nextDate, taskAvailable, taskSnapshot, effectiveSettings, applyPointMovement };
