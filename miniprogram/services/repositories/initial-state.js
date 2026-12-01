const config = require('../../config/index');

const DEFAULT_TASKS = [
  { taskId: 'task_wakeup', title: '按时起床', icon: '🌞', sort: 1 },
  { taskId: 'task_bed', title: '整理床铺', icon: '🛏️', sort: 2 },
  { taskId: 'task_homework', title: '完成作业', icon: '📚', sort: 3 },
  { taskId: 'task_reading', title: '阅读 30 分钟', icon: '📖', sort: 4 },
  { taskId: 'task_sport', title: '运动 20 分钟', icon: '⚽', sort: 5 },
  { taskId: 'task_room', title: '整理房间', icon: '🧸', sort: 6 },
  { taskId: 'task_bag', title: '整理书包', icon: '🎒', sort: 7 },
  { taskId: 'task_teeth', title: '按时刷牙', icon: '🪥', sort: 8 },
  { taskId: 'task_milk', title: '喝牛奶', icon: '🥛', sort: 9 },
  { taskId: 'task_sleep', title: '按时睡觉', icon: '🌙', sort: 10 }
];

const DEFAULT_PRIZES = [
  { prizeId: 'prize_game_time', name: '额外游戏时间 15 分钟', icon: '🎮', description: '', weight: 3, stock: -1, enabled: true, sort: 1 },
  { prizeId: 'prize_dessert', name: '周末甜品一份', icon: '🍰', description: '', weight: 2, stock: 10, enabled: true, sort: 2 },
  { prizeId: 'prize_surprise', name: '神秘小礼物', icon: '🎁', description: '', weight: 1, stock: 5, enabled: true, sort: 3 }
];

function createInitialState() {
  return {
    schemaVersion: 2,
    revision: 0,
    familyId: 'local-family-' + Date.now() + '-' + Math.floor(Math.random() * 1000000000),
    familySettings: {
      pointMode: 'cumulative',
      drawStyle: 'chest',
      timezone: config.timezone,
      cumulativeDrawCost: 10,
      dailyDrawCost: 7,
      dailyDrawLimit: 1
    },
    children: [
      {
        childId: 'child-1',
        nickname: '大宝',
        avatarId: 'bear',
        checkInMode: 'parent_only',
        pointBalance: 0,
        dailyPointDate: '',
        dailyPointBalance: 0,
        dailyDrawDate: '',
        dailyDrawCount: 0
      },
      {
        childId: 'child-2',
        nickname: '二宝',
        avatarId: 'rabbit',
        checkInMode: 'parent_only',
        pointBalance: 0,
        dailyPointDate: '',
        dailyPointBalance: 0,
        dailyDrawDate: '',
        dailyDrawCount: 0
      }
    ],
    tasks: DEFAULT_TASKS.map((task) => Object.assign({}, task, { enabled: true, applicableChildIds: ['child-1', 'child-2'], effectiveFrom: '1970-01-01', repeat: 'daily', weekdays: [] })),
    completions: [],
    corrections: [],
    pointLedger: [],
    prizes: DEFAULT_PRIZES.map((prize) => Object.assign({}, prize)),
    drawRecords: []
  };
}

module.exports = { createInitialState, DEFAULT_PRIZES };
