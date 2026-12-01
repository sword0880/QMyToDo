const test = require('node:test');
const assert = require('node:assert/strict');
const {
  getAvailablePrizes,
  getDrawEligibility,
  selectWeightedPrize,
  calculateDrawBalances,
  isValidDrawRequestId,
  buildWheelSegments,
  getWheelTargetRotation
} = require('../shared/domain/draw');

const today = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Asia/Shanghai',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit'
}).format(new Date());

function prize(prizeId, weight, stock, sort) {
  return {
    prizeId,
    name: prizeId,
    weight,
    stock,
    enabled: true,
    sort: sort || 0
  };
}

test('available prize pool excludes disabled, deleted and exhausted prizes', () => {
  const available = getAvailablePrizes([
    prize('limited-empty', 10, 0, 1),
    Object.assign(prize('disabled', 10, 3, 2), { enabled: false }),
    Object.assign(prize('deleted', 10, 3, 3), { deletedAt: 'deleted' }),
    prize('unlimited', 1, -1, 4),
    prize('limited', 3, 2, 5)
  ]);

  assert.deepEqual(available.map((item) => item.prizeId), ['unlimited', 'limited']);
});

test('weighted prize selection follows weight boundaries', () => {
  const prizes = [prize('a', 1, -1, 1), prize('b', 3, -1, 2)];
  assert.equal(selectWeightedPrize(prizes, 0).prize.prizeId, 'a');
  assert.equal(selectWeightedPrize(prizes, 1).prize.prizeId, 'b');
  assert.equal(selectWeightedPrize(prizes, 3).prize.prizeId, 'b');
  assert.equal(selectWeightedPrize([], 0), null);
});

test('daily draw consumes both shared and same-day balances and increments daily count', () => {
  const result = calculateDrawBalances({
    child: {
      pointBalance: 20,
      dailyPointDate: today,
      dailyPointBalance: 7,
      dailyDrawDate: today,
      dailyDrawCount: 0
    },
    businessDate: today,
    pointCost: 7,
    pointMode: 'daily'
  });

  assert.equal(result.pointBalance, 13);
  assert.equal(result.dailyPointDate, today);
  assert.equal(result.dailyPointBalance, 0);
  assert.equal(result.dailyDrawDate, today);
  assert.equal(result.dailyDrawCount, 1);
});

test('cumulative draw consumes the shared balance without incrementing daily draw count', () => {
  const result = calculateDrawBalances({
    child: {
      pointBalance: 25,
      dailyPointDate: today,
      dailyPointBalance: 4,
      dailyDrawDate: today,
      dailyDrawCount: 1
    },
    businessDate: today,
    pointCost: 10,
    pointMode: 'cumulative'
  });

  assert.equal(result.pointBalance, 15);
  assert.equal(result.dailyPointDate, today);
  assert.equal(result.dailyPointBalance, 0);
  assert.equal(result.dailyDrawDate, undefined);
  assert.equal(result.dailyDrawCount, undefined);
});

test('daily draw eligibility enforces configured daily limit', () => {
  const result = getDrawEligibility({
    child: {
      pointBalance: 30,
      dailyPointDate: today,
      dailyPointBalance: 14,
      dailyDrawDate: today,
      dailyDrawCount: 1
    },
    settings: {
      pointMode: 'daily',
      dailyDrawCost: 7,
      dailyDrawLimit: 1
    },
    businessDate: today,
    availablePrizeCount: 2
  });

  assert.equal(result.canDraw, false);
  assert.equal(result.reason, 'DAILY_DRAW_LIMIT_REACHED');
});

test('wheel segments use the same prize weights as server selection', () => {
  const wheel = buildWheelSegments([
    prize('a', 1, -1, 1),
    prize('b', 3, 2, 2),
    prize('empty', 100, 0, 3)
  ]);

  assert.equal(wheel.totalWeight, 4);
  assert.equal(wheel.segments.length, 2);
  assert.equal(wheel.segments[0].startAngle, 0);
  assert.equal(wheel.segments[0].endAngle, 90);
  assert.equal(wheel.segments[1].startAngle, 90);
  assert.equal(wheel.segments[1].endAngle, 360);
  assert.match(wheel.background, /^conic-gradient\(/);
});

test('wheel rotation places the selected prize segment under the fixed pointer', () => {
  const wheel = buildWheelSegments([
    prize('a', 1, -1, 1),
    prize('b', 3, -1, 2)
  ]);

  assert.equal(getWheelTargetRotation(0, 'b', wheel.segments), 1575);
  assert.equal(getWheelTargetRotation(1800, 'missing', wheel.segments), null);
});

test('draw request id accepts only bounded idempotency-safe characters', () => {
  assert.equal(isValidDrawRequestId('draw-123.456:abc_789'), true);
  assert.equal(isValidDrawRequestId(''), false);
  assert.equal(isValidDrawRequestId('has space'), false);
  assert.equal(isValidDrawRequestId('bad/slash'), false);
  assert.equal(isValidDrawRequestId('x'.repeat(81)), false);
});
