const test = require('node:test');
const assert = require('node:assert/strict');
const { MODES: CHECK_IN_MODES, canActorCheckIn } = require('../shared/domain/check-in');
const { MODES: POINT_MODES, getPointSummary } = require('../shared/domain/points');

test('parent_only only allows parent ordinary check-in', () => {
  assert.equal(canActorCheckIn(CHECK_IN_MODES.PARENT_ONLY, 'parent'), true);
  assert.equal(canActorCheckIn(CHECK_IN_MODES.PARENT_ONLY, 'child'), false);
});

test('child_only only allows child ordinary check-in', () => {
  assert.equal(canActorCheckIn(CHECK_IN_MODES.CHILD_ONLY, 'parent'), false);
  assert.equal(canActorCheckIn(CHECK_IN_MODES.CHILD_ONLY, 'child'), true);
});

test('both allows parent and child check-in', () => {
  assert.equal(canActorCheckIn(CHECK_IN_MODES.BOTH, 'parent'), true);
  assert.equal(canActorCheckIn(CHECK_IN_MODES.BOTH, 'child'), true);
});

test('unknown actor and mode are denied', () => {
  assert.equal(canActorCheckIn('unknown', 'parent'), false);
  assert.equal(canActorCheckIn(CHECK_IN_MODES.BOTH, 'guest'), false);
});

test('cumulative mode uses 10-point threshold', () => {
  assert.deepEqual(
    getPointSummary({ pointMode: POINT_MODES.CUMULATIVE, cumulativePoints: 6 }),
    { pointMode: 'cumulative', points: 6, threshold: 10, remaining: 4, progress: 60, canDraw: false }
  );
});

test('daily mode uses 7-point threshold', () => {
  assert.deepEqual(
    getPointSummary({ pointMode: POINT_MODES.DAILY, dailyPoints: 7 }),
    { pointMode: 'daily', points: 7, threshold: 7, remaining: 0, progress: 100, canDraw: true }
  );
});

test('point summary clamps negative values and progress', () => {
  assert.equal(getPointSummary({ cumulativePoints: -2 }).points, 0);
  assert.equal(getPointSummary({ cumulativePoints: 20 }).progress, 100);
});
