const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function clone(value) {
  if (value === undefined) return undefined;
  return JSON.parse(JSON.stringify(value));
}

function businessDate() {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Shanghai',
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

function createSeed(options) {
  const today = businessDate();
  const children = {};
  (options.childIds || ['child-1']).forEach((childId) => {
    children[childId] = {
      childId,
      familyId: 'family-1',
      pointBalance: options.pointBalance === undefined ? 10 : options.pointBalance,
      dailyPointDate: today,
      dailyPointBalance: 10,
      dailyDrawDate: '',
      dailyDrawCount: 0
    };
  });

  return {
    children,
    families: {
      'family-1': {
        familyId: 'family-1',
        ownerOpenId: 'parent-openid',
        timezone: 'Asia/Shanghai'
      }
    },
    family_settings: {
      'family-1': {
        familyId: 'family-1',
        pointMode: options.pointMode || 'cumulative',
        drawStyle: options.drawStyle || 'chest',
        timezone: 'Asia/Shanghai',
        cumulativeDrawCost: 10,
        dailyDrawCost: 7,
        dailyDrawLimit: 1
      }
    },
    prizes: {
      'prize-1': {
        prizeId: 'prize-1',
        familyId: 'family-1',
        name: '神秘礼物',
        icon: '🎁',
        description: '',
        weight: 1,
        stock: options.stock === undefined ? 2 : options.stock,
        enabled: true,
        sort: 1
      }
    },
    draw_records: {},
    point_ledger: {},
    child_bindings: {}
  };
}

function createHarness(options) {
  let state = createSeed(options || {});
  let transactionTail = Promise.resolve();

  function collectionApi(getState, name, transactional) {
    return {
      doc(id) {
        return {
          get: async () => ({ data: clone((getState()[name] || {})[id]) }),
          set: async ({ data }) => {
            if (transactional && options && options.failLedger && name === 'point_ledger') {
              throw new Error('SIMULATED_LEDGER_FAILURE');
            }
            const current = getState();
            if (!current[name]) current[name] = {};
            current[name][id] = clone(data);
            return {};
          },
          update: async ({ data }) => {
            const current = getState();
            if (!current[name] || !current[name][id]) throw new Error('DOCUMENT_NOT_FOUND');
            current[name][id] = Object.assign({}, current[name][id], clone(data));
            return {};
          }
        };
      },
      where(filter) {
        return {
          limit(count) {
            return {
              get: async () => {
                const documents = Object.values(getState()[name] || {});
                return {
                  data: documents
                    .filter((document) => Object.keys(filter).every((key) => document[key] === filter[key]))
                    .slice(0, count)
                    .map(clone)
                };
              }
            };
          }
        };
      }
    };
  }

  const db = {
    collection(name) {
      return collectionApi(() => state, name, false);
    },
    runTransaction(callback) {
      const execute = async () => {
        const workingState = clone(state);
        const transaction = {
          collection(name) {
            return collectionApi(() => workingState, name, true);
          }
        };
        const result = await callback(transaction);
        state = workingState;
        return result;
      };

      const next = transactionTail.then(execute, execute);
      transactionTail = next.then(() => undefined, () => undefined);
      return next;
    }
  };

  const cloud = {
    DYNAMIC_CURRENT_ENV: 'test',
    init() {},
    getWXContext() {
      return { OPENID: 'parent-openid' };
    },
    database() {
      return db;
    }
  };

  const moduleObject = { exports: {} };
  const sourcePath = path.join(__dirname, '..', 'cloudfunctions', 'drawPrize', 'index.js');
  const source = fs.readFileSync(sourcePath, 'utf8');
  vm.runInNewContext(source, {
    module: moduleObject,
    exports: moduleObject.exports,
    require(name) {
      if (name === 'wx-server-sdk') return cloud;
      return require(name);
    },
    console: { log() {}, error() {} },
    Intl,
    Date,
    Promise,
    Math,
    Object,
    Array,
    String,
    Number,
    RegExp,
    Error
  }, { filename: sourcePath });

  return {
    main: moduleObject.exports.main,
    snapshot() {
      return clone(state);
    }
  };
}

function normalize(value) {
  return JSON.parse(JSON.stringify(value));
}

test('same child and requestId submitted concurrently commits only one draw', async () => {
  const harness = createHarness({ stock: 2 });
  const [first, second] = await Promise.all([
    harness.main({ childId: 'child-1', requestId: 'retry-001' }),
    harness.main({ childId: 'child-1', requestId: 'retry-001' })
  ]);

  const results = [normalize(first), normalize(second)];
  const state = harness.snapshot();

  assert.equal(results.filter((item) => item.alreadyDrawn === false).length, 1);
  assert.equal(results.filter((item) => item.alreadyDrawn === true).length, 1);
  assert.equal(Object.keys(state.draw_records).length, 1);
  assert.equal(Object.keys(state.point_ledger).length, 1);
  assert.equal(state.children['child-1'].pointBalance, 0);
  assert.equal(state.prizes['prize-1'].stock, 1);
});

test('different concurrent requestIds cannot overspend one child balance', async () => {
  const harness = createHarness({ stock: 2, pointBalance: 10 });
  const [first, second] = await Promise.all([
    harness.main({ childId: 'child-1', requestId: 'draw-a' }),
    harness.main({ childId: 'child-1', requestId: 'draw-b' })
  ]);

  const results = [normalize(first), normalize(second)];
  const state = harness.snapshot();

  assert.equal(results.filter((item) => !!item.record).length, 1);
  assert.equal(results.filter((item) => item.error === 'INSUFFICIENT_POINTS').length, 1);
  assert.equal(Object.keys(state.draw_records).length, 1);
  assert.equal(Object.keys(state.point_ledger).length, 1);
  assert.equal(state.children['child-1'].pointBalance, 0);
});

test('finite prize stock cannot be sold twice across concurrent children', async () => {
  const harness = createHarness({ childIds: ['child-1', 'child-2'], pointBalance: 10, stock: 1 });
  const [first, second] = await Promise.all([
    harness.main({ childId: 'child-1', requestId: 'child-one-draw' }),
    harness.main({ childId: 'child-2', requestId: 'child-two-draw' })
  ]);

  const results = [normalize(first), normalize(second)];
  const state = harness.snapshot();

  assert.equal(results.filter((item) => !!item.record).length, 1);
  assert.equal(results.filter((item) => item.error === 'NO_AVAILABLE_PRIZES').length, 1);
  assert.equal(Object.keys(state.draw_records).length, 1);
  assert.equal(Object.keys(state.point_ledger).length, 1);
  assert.equal(state.prizes['prize-1'].stock, 0);
  assert.equal(
    [state.children['child-1'].pointBalance, state.children['child-2'].pointBalance].filter((points) => points === 10).length,
    1
  );
});

test('ledger write failure rolls back prize stock, draw record and child balance', async () => {
  const harness = createHarness({ stock: 1, failLedger: true });
  const result = normalize(await harness.main({ childId: 'child-1', requestId: 'rollback-001' }));
  const state = harness.snapshot();

  assert.equal(result.error, 'SIMULATED_LEDGER_FAILURE');
  assert.equal(state.children['child-1'].pointBalance, 10);
  assert.equal(state.prizes['prize-1'].stock, 1);
  assert.equal(Object.keys(state.draw_records).length, 0);
  assert.equal(Object.keys(state.point_ledger).length, 0);
});
