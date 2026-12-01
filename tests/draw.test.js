const test = require('node:test');
const assert = require('node:assert/strict');

const storage = new Map();
let writes = 0;

global.wx = {
  getStorageSync(key) {
    const value = storage.get(key);
    return value === undefined ? undefined : JSON.parse(JSON.stringify(value));
  },
  setStorageSync(key, value) {
    writes += 1;
    storage.set(key, JSON.parse(JSON.stringify(value)));
  },
  removeStorageSync(key) {
    storage.delete(key);
  }
};

const { createLocalRepository } = require('../miniprogram/services/repositories/local-repository');
const { createLocalStateStore } = require('../miniprogram/services/repositories/local-state');
const demoStore = createLocalRepository(createLocalStateStore({
  get: (key) => wx.getStorageSync(key),
  set: (key, value) => wx.setStorageSync(key, value),
  has: (key) => storage.has(key)
}));
const { getLocalBusinessDate } = require('../miniprogram/utils/date');
const { selectWeightedPrize, getDrawEligibility } = require('../shared/domain/draw');
const { getPointSummary } = require('../shared/domain/points');

const STORAGE_KEY = 'qmytodo.demo.v1';

async function prepareDemo(options) {
  storage.clear();
  await demoStore.bootstrap();
  const state = wx.getStorageSync(STORAGE_KEY);
  const settings = options && options.settings || {};
  Object.assign(state.familySettings, settings);
  state.prizes = options && options.prizes
    ? options.prizes.map((prize) => Object.assign({ familyId: state.familyId, enabled: true, description: '' }, prize))
    : [{
      prizeId: 'only-prize',
      familyId: state.familyId,
      name: '神秘礼物',
      icon: '🎁',
      weight: 1,
      stock: 1,
      enabled: true,
      sort: 1
    }];
  state.drawRecords = [];
  state.pointLedger = [];
  state.children.forEach((child) => {
    child.pointBalance = 0;
    child.dailyPointDate = getLocalBusinessDate();
    child.dailyPointBalance = 0;
    child.dailyDrawDate = '';
    child.dailyDrawCount = 0;
  });
  const firstChild = state.children[0];
  const points = options && options.points !== undefined ? options.points : 0;
  firstChild.pointBalance = points;
  firstChild.dailyPointBalance = points;
  wx.setStorageSync(STORAGE_KEY, state);
  writes = 0;
  return { state: wx.getStorageSync(STORAGE_KEY), child: firstChild };
}

test('weighted prize selection respects configured weight ranges', () => {
  const prizes = [
    { prizeId: 'a', weight: 1, stock: -1, enabled: true },
    { prizeId: 'b', weight: 3, stock: -1, enabled: true },
    { prizeId: 'out', weight: 100, stock: 0, enabled: true }
  ];
  assert.equal(selectWeightedPrize(prizes, 0).prize.prizeId, 'a');
  assert.equal(selectWeightedPrize(prizes, 1).prize.prizeId, 'b');
  assert.equal(selectWeightedPrize(prizes, 3).prize.prizeId, 'b');
  assert.equal(selectWeightedPrize(prizes, 4).prize.prizeId, 'b');
});

test('configured draw cost is reflected in the point summary', () => {
  assert.deepEqual(
    getPointSummary({ pointMode: 'cumulative', cumulativePoints: 8, threshold: 12 }),
    { pointMode: 'cumulative', points: 8, threshold: 12, remaining: 4, progress: 67, canDraw: false }
  );
});

test('draw eligibility applies the daily draw cap and current business date', () => {
  const eligibility = getDrawEligibility({
    child: {
      pointBalance: 20,
      dailyPointDate: '2026-12-01',
      dailyPointBalance: 20,
      dailyDrawDate: '2026-12-01',
      dailyDrawCount: 1
    },
    settings: { pointMode: 'daily', dailyDrawCost: 7, dailyDrawLimit: 1 },
    businessDate: '2026-12-01',
    availablePrizeCount: 1
  });
  assert.equal(eligibility.canDraw, false);
  assert.equal(eligibility.reason, 'DAILY_DRAW_LIMIT_REACHED');
});

test('a successful demo draw writes the deduction, ledger, prize stock and record together', async () => {
  await prepareDemo({ points: 10 });
  const result = await demoStore.drawPrize({ childId: 'child-1', requestId: 'draw-once' });
  const state = wx.getStorageSync(STORAGE_KEY);
  assert.equal(result.alreadyDrawn, false);
  assert.equal(state.children[0].pointBalance, 0);
  assert.equal(state.children[0].dailyPointBalance, 0);
  assert.equal(state.prizes[0].stock, 0);
  assert.equal(state.drawRecords.length, 1);
  assert.equal(state.pointLedger.length, 1);
  assert.equal(state.pointLedger[0].delta, -10);
  assert.equal(state.pointLedger[0].sourceType, 'prize_draw');
  assert.equal(writes, 1);
});

test('retrying the same request returns the original draw without another deduction', async () => {
  await prepareDemo({ points: 20 });
  const first = await demoStore.drawPrize({ childId: 'child-1', requestId: 'retry-same-id' });
  const second = await demoStore.drawPrize({ childId: 'child-1', requestId: 'retry-same-id' });
  const state = wx.getStorageSync(STORAGE_KEY);
  assert.equal(second.alreadyDrawn, true);
  assert.equal(second.record.drawId, first.record.drawId);
  assert.equal(state.children[0].pointBalance, 10);
  assert.equal(state.drawRecords.length, 1);
  assert.equal(state.pointLedger.length, 1);
});

test('two separate requests cannot spend the same final ticket', async () => {
  await prepareDemo({ points: 10 });
  const results = await Promise.allSettled([
    demoStore.drawPrize({ childId: 'child-1', requestId: 'tap-a' }),
    demoStore.drawPrize({ childId: 'child-1', requestId: 'tap-b' })
  ]);
  const state = wx.getStorageSync(STORAGE_KEY);
  assert.equal(results.filter((item) => item.status === 'fulfilled').length, 1);
  assert.equal(results.filter((item) => item.status === 'rejected').length, 1);
  assert.equal(state.children[0].pointBalance, 0);
  assert.equal(state.drawRecords.length, 1);
  assert.equal(state.pointLedger.length, 1);
});

test('insufficient points leave every persisted reward record unchanged', async () => {
  await prepareDemo({ points: 9 });
  const before = JSON.stringify(wx.getStorageSync(STORAGE_KEY));
  await assert.rejects(
    demoStore.drawPrize({ childId: 'child-1', requestId: 'not-enough' }),
    /INSUFFICIENT_POINTS/
  );
  assert.equal(JSON.stringify(wx.getStorageSync(STORAGE_KEY)), before);
  assert.equal(writes, 0);
});

test('daily mode consumes its daily points and enforces one draw by default', async () => {
  await prepareDemo({
    points: 14,
    settings: { pointMode: 'daily', dailyDrawCost: 7, dailyDrawLimit: 1 },
    prizes: [{
      prizeId: 'unlimited-daily-prize',
      name: '每日奖品',
      icon: '🎁',
      weight: 1,
      stock: -1,
      enabled: true,
      sort: 1
    }]
  });
  const first = await demoStore.drawPrize({ childId: 'child-1', requestId: 'daily-first' });
  await assert.rejects(
    demoStore.drawPrize({ childId: 'child-1', requestId: 'daily-second' }),
    /DAILY_DRAW_LIMIT_REACHED/
  );
  const state = wx.getStorageSync(STORAGE_KEY);
  assert.equal(first.record.pointCost, 7);
  assert.equal(state.children[0].pointBalance, 7);
  assert.equal(state.children[0].dailyPointBalance, 7);
  assert.equal(state.children[0].dailyDrawCount, 1);
  assert.equal(state.drawRecords.length, 1);
});


test('prize management creates, edits and soft-deletes prizes', async () => {
  await prepareDemo({ points: 0 });
  const created = await demoStore.managePrizes({
    action: 'save',
    childId: 'child-1',
    name: '亲子电影夜',
    icon: '🎬',
    description: '周末一起看电影',
    weight: 4,
    stock: 2,
    enabled: true
  });
  assert.equal(created.prize.name, '亲子电影夜');
  assert.equal(created.prize.stock, 2);

  await demoStore.managePrizes({
    action: 'save',
    childId: 'child-1',
    prizeId: created.prize.prizeId,
    name: '家庭电影夜',
    icon: '🍿',
    description: '一起看电影',
    weight: 5,
    stock: 1,
    enabled: true
  });
  let state = wx.getStorageSync(STORAGE_KEY);
  const edited = state.prizes.find((item) => item.prizeId === created.prize.prizeId);
  assert.equal(edited.name, '家庭电影夜');
  assert.equal(edited.weight, 5);
  assert.equal(edited.stock, 1);

  await demoStore.managePrizes({
    action: 'delete',
    childId: 'child-1',
    prizeId: created.prize.prizeId
  });
  state = wx.getStorageSync(STORAGE_KEY);
  const deleted = state.prizes.find((item) => item.prizeId === created.prize.prizeId);
  assert.equal(deleted.enabled, false);
  assert.ok(deleted.deletedAt);
});

test('prize management updates draw style and configurable costs', async () => {
  await prepareDemo({ points: 0 });
  const result = await demoStore.managePrizes({
    action: 'settings',
    childId: 'child-1',
    drawStyle: 'wheel',
    cumulativeDrawCost: 12,
    dailyDrawCost: 8,
    dailyDrawLimit: 2
  });
  assert.equal(result.familySettings.drawStyle, 'wheel');
  assert.equal(result.familySettings.cumulativeDrawCost, 12);
  assert.equal(result.familySettings.dailyDrawCost, 8);
  assert.equal(result.familySettings.dailyDrawLimit, 2);
});

test('a finite prize stock cannot be awarded twice after it reaches zero', async () => {
  await prepareDemo({ points: 10 });
  const state = wx.getStorageSync(STORAGE_KEY);
  state.children[1].pointBalance = 10;
  state.children[1].dailyPointDate = getLocalBusinessDate();
  state.children[1].dailyPointBalance = 10;
  wx.setStorageSync(STORAGE_KEY, state);
  const results = await Promise.allSettled([
    demoStore.drawPrize({ childId: 'child-1', requestId: 'stock-child-a' }),
    demoStore.drawPrize({ childId: 'child-2', requestId: 'stock-child-b' })
  ]);
  const latest = wx.getStorageSync(STORAGE_KEY);
  assert.equal(results.filter((item) => item.status === 'fulfilled').length, 1);
  assert.equal(latest.prizes[0].stock, 0);
  assert.equal(latest.drawRecords.length, 1);
});
