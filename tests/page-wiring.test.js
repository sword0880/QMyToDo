const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const root = path.resolve(__dirname, '../miniprogram');
const app = require('../miniprogram/app.json');
const api = require('../miniprogram/services/api');

function capturePage(route) {
  const modulePath = path.join(root, route + '.js');
  delete require.cache[require.resolve(modulePath)];
  let page;
  global.Page = (config) => { page = config; };
  try { require(modulePath); } finally { delete global.Page; }
  assert.ok(page, route);
  return page;
}
function instance(route) {
  const page = capturePage(route);
  return Object.assign({}, page, { data: JSON.parse(JSON.stringify(page.data)), setData(fields) { Object.assign(this.data, fields); } });
}
test('all native Mini Program page files, handlers and navigation targets are present', () => {
  const routes = new Set(app.pages);
  for (const route of routes) {
    for (const ext of ['.js', '.json', '.wxml', '.wxss']) assert.ok(fs.existsSync(path.join(root, route + ext)), route + ext);
    JSON.parse(fs.readFileSync(path.join(root, route + '.json'), 'utf8'));
    const page = capturePage(route);
    const markup = fs.readFileSync(path.join(root, route + '.wxml'), 'utf8');
    for (const match of markup.matchAll(/(?:bind|catch)(?:tap|input|change|submit|confirm|longpress|error|load)="([A-Za-z_$][\w$]*)"/g)) {
      assert.equal(typeof page[match[1]], 'function', route + ': ' + match[1]);
    }
    const source = fs.readFileSync(path.join(root, route + '.js'), 'utf8');
    for (const match of source.matchAll(/url:\s*['"]\/(pages\/[\w-]+\/index)/g)) assert.ok(routes.has(match[1]), match[1]);
  }
});

test('avatar pack has valid PNG headers and stable profile ids', () => {
  const options = require('../miniprogram/config/index').avatarOptions;
  assert.equal(options.length, 8);
  for (const option of options) {
    const data = fs.readFileSync(path.join(root, option.image.slice(1)));
    assert.deepEqual(data.subarray(0, 8), Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
    assert.equal(data.readUInt32BE(16), 160);
    assert.equal(data.readUInt32BE(20), 160);
  }
});

test('late dashboard response from previously selected child cannot overwrite the latest child', async () => {
  const original = api.getDashboard;
  global.getApp = () => ({ globalData: {} });
  const pending = new Map();
  api.getDashboard = (id) => new Promise((resolve) => pending.set(id, resolve));
  const page = instance('pages/home/index');
  const response = (id) => ({ child: { childId: id, avatarId: 'bear', checkInMode: 'parent_only' }, familySettings: { pointMode: 'cumulative' },
    points: { points: id === 'child-1' ? 1 : 2 }, tasks: [] });
  try {
    page.data.activeChildId = 'child-1';
    const a = page.loadDashboard('child-1');
    page.data.activeChildId = 'child-2';
    const b = page.loadDashboard('child-2');
    pending.get('child-2')(response('child-2')); await b;
    pending.get('child-1')(response('child-1')); await a;
    assert.equal(page.data.child.childId, 'child-2');
    assert.equal(page.data.points.points, 2);
  } finally { api.getDashboard = original; delete global.getApp; }
});

test('skipping a draw animation completes only the presentation wait', async () => {
  const page = instance('pages/rewards/index');
  const promise = page.waitAnimation(5000);
  assert.equal(typeof page._finishAnimation, 'function');
  page.onSkipAnimation();
  await promise;
  assert.equal(page._finishAnimation, null);
});
