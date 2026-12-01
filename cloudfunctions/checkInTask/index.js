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

function canCheckIn(mode, actorType) {
  if (mode === 'parent_only') return actorType === 'parent';
  if (mode === 'child_only') return actorType === 'child';
  if (mode === 'both') return actorType === 'parent' || actorType === 'child';
  return false;
}

exports.main = async (event) => {
  const { OPENID } = cloud.getWXContext();
  const childId = event && event.childId;
  const taskId = event && event.taskId;
  if (!OPENID) return { error: 'UNAUTHENTICATED' };
  if (!childId || !taskId) return { error: 'CHILD_AND_TASK_REQUIRED' };

  let completionId = '';
  let ledgerId = '';
  let businessDate = '';
  try {
    const childSnapshot = await db.collection('children').doc(childId).get();
    const child = childSnapshot.data;
    if (!child) return { error: 'CHILD_NOT_FOUND' };

    const familySnapshot = await db.collection('families').doc(child.familyId).get();
    const family = familySnapshot.data;
    if (!family) return { error: 'FAMILY_NOT_FOUND' };

    const settingsSnapshot = await db.collection('family_settings').doc(child.familyId).get();
    const settings = settingsSnapshot.data || { timezone: family.timezone || 'Asia/Shanghai' };
    businessDate = getBusinessDate(settings.timezone);
    completionId = hash(childId + ':' + taskId + ':' + businessDate);
    ledgerId = 'task_' + completionId;
    const requestId = String(event.requestId || completionId).slice(0, 80);

    const result = await db.runTransaction(async (transaction) => {
      const childResult = await transaction.collection('children').doc(childId).get();
      const familyResult = await transaction.collection('families').doc(child.familyId).get();
      const currentChild = childResult.data;
      const currentFamily = familyResult.data;

      if (!currentChild || !currentFamily) {
        await transaction.rollback({ code: 'CHILD_OR_FAMILY_NOT_FOUND' });
        return null;
      }

      const actorType = currentFamily.ownerOpenId === OPENID ? 'parent' : 'child';
      if (actorType === 'child') {
        const bindingId = hash(OPENID + ':' + childId, 24);
        const bindingResult = await transaction.collection('child_bindings').doc(bindingId).get();
        if (!bindingResult.data || bindingResult.data.status !== 'active') {
          await transaction.rollback({ code: 'CHILD_ACCESS_DENIED' });
          return null;
        }
      }

      if (!canCheckIn(currentChild.checkInMode || 'parent_only', actorType)) {
        await transaction.rollback({ code: 'CHECK_IN_FORBIDDEN' });
        return null;
      }

      const completionRef = transaction.collection('daily_completions').doc(completionId);
      const existing = await completionRef.get();
      if (existing.data) {
        const currentPoints = settings.pointMode === 'daily'
          ? (currentChild.dailyPointDate === businessDate ? currentChild.dailyPointBalance || 0 : 0)
          : currentChild.pointBalance || 0;
        return {
          alreadyCompleted: true,
          childId,
          taskId,
          points: currentPoints
        };
      }

      const taskResult = await transaction.collection('task_templates').doc(taskId).get();
      const task = taskResult.data;
      if (!task || task.familyId !== currentChild.familyId || !task.enabled) {
        await transaction.rollback({ code: 'TASK_NOT_AVAILABLE' });
        return null;
      }

      if (task.applicableChildIds && task.applicableChildIds.indexOf(childId) < 0) {
        await transaction.rollback({ code: 'TASK_NOT_ASSIGNED_TO_CHILD' });
        return null;
      }

      const now = new Date();
      const dailyBase = currentChild.dailyPointDate === businessDate
        ? currentChild.dailyPointBalance || 0
        : 0;
      const nextPointBalance = (currentChild.pointBalance || 0) + 1;
      const nextDailyBalance = dailyBase + 1;

      await completionRef.set({
        data: {
          completionId,
          familyId: currentChild.familyId,
          childId,
          taskId,
          businessDate,
          actorId: OPENID,
          actorType,
          source: 'wechat-miniprogram',
          requestId,
          completedAt: now
        }
      });

      await transaction.collection('point_ledger').doc(ledgerId).set({
        data: {
          ledgerId,
          familyId: currentChild.familyId,
          childId,
          delta: 1,
          sourceType: 'task_completion',
          sourceId: completionId,
          actorId: OPENID,
          actorType,
          businessDate,
          createdAt: now
        }
      });

      await transaction.collection('children').doc(childId).update({
        data: {
          pointBalance: nextPointBalance,
          dailyPointDate: businessDate,
          dailyPointBalance: nextDailyBalance,
          updatedAt: now
        }
      });

      const activePoints = settings.pointMode === 'daily' ? nextDailyBalance : nextPointBalance;
      return {
        alreadyCompleted: false,
        childId,
        taskId,
        actorType,
        points: activePoints,
        completedAt: now.toISOString()
      };
    }, 3);

    return result || { error: 'CHECK_IN_FAILED' };
  } catch (error) {
    console.error('checkInTask failed', error);
    const code = error && error.code ? error.code : '';
    if (code) return { error: code };

    // If a concurrent request committed first, return the persisted result as an idempotent success.
    try {
      const existing = await db.collection('daily_completions').doc(completionId).get();
      if (existing.data) return { alreadyCompleted: true, childId, taskId };
    } catch (readError) {
      console.error('idempotency lookup failed', readError);
    }
    return { error: 'CHECK_IN_FAILED' };
  }
};
