const cloud = require('wx-server-sdk');
const crypto = require('crypto');

cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV });
const db = cloud.database({ throwOnNotFound: false });

const DEFAULT_TASKS = [
  ['wakeup', '按时起床', '🌞'],
  ['bed', '整理床铺', '🛏️'],
  ['homework', '完成作业', '📚'],
  ['reading', '阅读 30 分钟', '📖'],
  ['sport', '运动 20 分钟', '⚽'],
  ['room', '整理房间', '🧸'],
  ['bag', '整理书包', '🎒'],
  ['teeth', '按时刷牙', '🪥'],
  ['milk', '喝牛奶', '🥛'],
  ['sleep', '按时睡觉', '🌙']
];

const DEFAULT_PRIZES = [
  ['starter_game_time', '额外游戏时间 15 分钟', '🎮', 3, -1],
  ['starter_dessert', '周末甜品一份', '🍰', 2, 10],
  ['starter_surprise', '神秘小礼物', '🎁', 1, 5]
];

function hash(value) {
  return crypto.createHash('sha256').update(value).digest('hex').slice(0, 24);
}

exports.main = async () => {
  const { OPENID } = cloud.getWXContext();
  if (!OPENID) return { error: 'UNAUTHENTICATED' };

  try {
    const familyId = 'family_' + hash(OPENID);
    const familyRef = db.collection('families').doc(familyId);
    const familyResult = await familyRef.get();
    let family = familyResult.data;

    if (!family) {
      family = {
        familyId,
        ownerOpenId: OPENID,
        timezone: 'Asia/Shanghai',
        createdAt: new Date()
      };
      await familyRef.set({ data: family });
    } else if (family.ownerOpenId !== OPENID) {
      return { error: 'FAMILY_ACCESS_DENIED' };
    }

    const childResult = await db.collection('children').where({ familyId }).get();
    const children = childResult.data || [];
    const childDefaults = [
      { slot: 1, nickname: '大宝', avatarId: 'bear' },
      { slot: 2, nickname: '二宝', avatarId: 'rabbit' }
    ];

    for (const item of childDefaults) {
      const childId = familyId + '_child_' + item.slot;
      const exists = children.some((child) => child.childId === childId);
      if (!exists) {
        await db.collection('children').doc(childId).set({
          data: {
            childId,
            familyId,
            slot: item.slot,
            nickname: item.nickname,
            avatarId: item.avatarId,
            checkInMode: 'parent_only',
            pointBalance: 0,
            dailyPointDate: '',
            dailyPointBalance: 0,
            dailyDrawDate: '',
            dailyDrawCount: 0,
            createdAt: new Date()
          }
        });
      }
    }

    const taskResult = await db.collection('task_templates').where({ familyId }).get();
    let tasks = taskResult.data || [];
    const existingTaskIds = new Set(tasks.map((task) => task.taskId));
    const childIds = [familyId + '_child_1', familyId + '_child_2'];

    // Repair partial initialization safely: only create missing deterministic task documents.
    for (let index = 0; index < DEFAULT_TASKS.length; index += 1) {
      const item = DEFAULT_TASKS[index];
      const taskId = familyId + '_task_' + (index + 1);
      if (existingTaskIds.has(taskId)) continue;

      await db.collection('task_templates').doc(taskId).set({
        data: {
          taskId,
          familyId,
          title: item[1],
          icon: item[2],
          enabled: true,
          sort: index + 1,
          pointValue: 1,
          applicableChildIds: childIds,
          createdAt: new Date()
        }
      });
    }

    const refreshed = await db.collection('task_templates').where({ familyId }).get();
    tasks = refreshed.data || [];

    const settingsRef = db.collection('family_settings').doc(familyId);
    const settingsResult = await settingsRef.get();
    const existingSettings = settingsResult.data || {};
    const familySettings = Object.assign({
      familyId,
      pointMode: 'cumulative',
      drawStyle: 'chest',
      timezone: family.timezone || 'Asia/Shanghai',
      cumulativeDrawCost: 10,
      dailyDrawCost: 7,
      dailyDrawLimit: 1,
      createdAt: new Date()
    }, existingSettings);
    const settingsPatch = {};
    ['drawStyle', 'timezone', 'cumulativeDrawCost', 'dailyDrawCost', 'dailyDrawLimit', 'pointMode']
      .forEach((key) => {
        if (existingSettings[key] === undefined || existingSettings[key] === null) {
          settingsPatch[key] = familySettings[key];
        }
      });
    if (!settingsResult.data) {
      await settingsRef.set({ data: familySettings });
    } else if (Object.keys(settingsPatch).length) {
      await settingsRef.update({ data: settingsPatch });
    }

    const prizeResult = await db.collection('prizes').where({ familyId }).limit(1).get();
    if (!(prizeResult.data || []).length) {
      for (let index = 0; index < DEFAULT_PRIZES.length; index += 1) {
        const item = DEFAULT_PRIZES[index];
        const prizeId = familyId + '_prize_' + item[0];
        await db.collection('prizes').doc(prizeId).set({
          data: {
            prizeId,
            familyId,
            name: item[1],
            icon: item[2],
            description: '',
            weight: item[3],
            stock: item[4],
            enabled: true,
            sort: index + 1,
            createdAt: new Date(),
            updatedAt: new Date()
          }
        });
      }
    }

    const refreshedChildren = await db.collection('children')
      .where({ familyId })
      .get();

    return {
      familyId,
      children: (refreshedChildren.data || []).sort((a, b) => a.slot - b.slot),
      familySettings,
      tasks: tasks.sort((a, b) => a.sort - b.sort)
    };
  } catch (error) {
    console.error('bootstrap failed', error);
    return { error: 'BOOTSTRAP_FAILED' };
  }
};
