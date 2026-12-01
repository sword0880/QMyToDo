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
      timezone: family.timezone || 'Asia/Shanghai'
    };
    const businessDate = getBusinessDate(familySettings.timezone);
    const [taskResult, completionResult] = await Promise.all([
      db.collection('task_templates').where({ familyId: child.familyId, enabled: true }).get(),
      db.collection('daily_completions').where({ childId, businessDate }).get()
    ]);

    const completedTaskIds = new Set((completionResult.data || []).map((item) => item.taskId));
    const tasks = (taskResult.data || [])
      .filter((task) => !task.applicableChildIds || task.applicableChildIds.indexOf(childId) >= 0)
      .sort((a, b) => a.sort - b.sort)
      .map((task) => Object.assign({}, task, { completed: completedTaskIds.has(task.taskId) }));

    const dailyPoints = child.dailyPointDate === businessDate ? child.dailyPointBalance || 0 : 0;
    const points = familySettings.pointMode === 'daily'
      ? dailyPoints
      : child.pointBalance || 0;
    const configuredCost = familySettings.pointMode === 'daily'
      ? Number(familySettings.dailyDrawCost)
      : Number(familySettings.cumulativeDrawCost);
    const defaultThreshold = familySettings.pointMode === 'daily' ? 7 : 10;
    const threshold = Number.isInteger(configuredCost) && configuredCost > 0 ? configuredCost : defaultThreshold;

    return {
      child,
      actorType,
      familySettings,
      businessDate,
      tasks,
      points: {
        pointMode: familySettings.pointMode,
        points,
        threshold,
        remaining: Math.max(0, threshold - points),
        progress: Math.min(100, Math.round((points / threshold) * 100)),
        canDraw: points >= threshold
      }
    };
  } catch (error) {
    console.error('getDashboard failed', error);
    return { error: 'DASHBOARD_LOAD_FAILED' };
  }
};
