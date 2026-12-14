const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const root = path.resolve(__dirname, '../miniprogram');
const app = require('../miniprogram/app.json');
const api = require('../miniprogram/services/api');
const { clips, createEncouragement } = require('../miniprogram/services/encouragement');
const { createInitialState } = require('../miniprogram/services/repositories/initial-state');
const { correction } = require('../miniprogram/services/repositories/family-operations');
const { parentPin } = require('../miniprogram/services/parent-pin');
const backup = require('../miniprogram/services/local-backup');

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
  assert.equal(options.length, 10);
  assert.deepEqual(createInitialState().children.map((child) => child.avatarId), ['sheep', 'tiger']);
  for (const option of options) {
    const data = fs.readFileSync(path.join(root, option.image.slice(1)));
    assert.deepEqual(data.subarray(0, 8), Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
    assert.equal(data.readUInt32BE(16), 160);
    assert.equal(data.readUInt32BE(20), 160);
  }
});

test('home displays the WeChat version or the bundled build version', (t) => {
  const originalWx = global.wx;
  t.after(() => { global.wx = originalWx; });
  const buildVersion = require('../package.json').version;
  const verify = (getAccountInfoSync, version, label, channel) => {
    global.wx = { getAccountInfoSync };
    const home = instance('pages/home/index');
    home.onLoad();
    assert.equal(home.data.appVersion, version);
    assert.equal(home.data.versionLabel, label);
    assert.equal(home.data.versionChannel, channel);
  };
  verify(() => ({ miniProgram: { envVersion: 'release', version: '1.2.3' } }), '1.2.3', '小程序版本', '正式版');
  verify(() => ({ miniProgram: { envVersion: 'trial', version: '' } }), buildVersion, '构建版本', '体验版');
  verify(() => ({ miniProgram: { envVersion: 'develop' } }), buildVersion, '构建版本', '开发版');
  verify(undefined, buildVersion, '构建版本', '');
  verify(() => { throw new Error('UNAVAILABLE'); }, buildVersion, '构建版本', '');
});

test('a directly opened parent page waits for PIN validation before loading its data', async () => {
  const originalEnabled = parentPin.isEnabled;
  const originalUnlock = parentPin.unlock;
  const originalManageTasks = api.manageTasks;
  let loaded = 0;
  parentPin.isEnabled = () => true;
  parentPin.unlock = async (pin) => {
    if (pin !== '012345') throw new Error('PARENT_PIN_WRONG');
  };
  api.manageTasks = async () => { loaded += 1; return { tasks: [], children: [] }; };
  try {
    const locked = instance('pages/task-management/index');
    locked.onLoad({});
    await locked.onShow();
    assert.equal(locked.data.parentPrompt, true);
    assert.equal(locked.data.parentOpen, false);
    assert.equal(loaded, 0);

    locked.onParentInput({ detail: { value: '111111' } });
    await locked.onParentUnlock();
    assert.equal(locked.data.parentOpen, false);
    assert.equal(locked.data.parentInput, '');
    locked.onParentInput({ detail: { value: '012345' } });
    await locked.onParentUnlock();
    assert.equal(locked.data.parentOpen, true);
    assert.equal(loaded, 1);

    locked.onUnload();
    const reopened = instance('pages/task-management/index');
    reopened.onLoad({});
    await reopened.onShow();
    assert.equal(reopened.data.parentOpen, false);
    assert.equal(loaded, 1);
  } finally {
    parentPin.isEnabled = originalEnabled;
    parentPin.unlock = originalUnlock;
    api.manageTasks = originalManageTasks;
  }
});

test('encouragement can choose any first clip and excludes the previous clip', () => {
  for (const [index, clip] of clips.entries()) {
    const random = () => (index + 0.5) / clips.length;
    const encouragement = createEncouragement(() => null, random);
    assert.equal(encouragement.next(), clip);
    assert.notEqual(encouragement.next(), clip);
  }
});

test('prize management retries the same confirmed gift after reopening', async (t) => {
  const cache = new Map(), calls = [];
  let showModal;
  const oldWx = global.wx;
  global.wx = {
    getStorageSync: (key) => cache.get(key), setStorageSync: (key, value) => cache.set(key, value),
    removeStorageSync: (key) => cache.delete(key), showToast() {},
    showModal(options) { showModal = options; }
  };
  t.after(() => { global.wx = oldWx; });
  t.mock.method(parentPin, 'isEnabled', () => false);
  t.mock.method(api, 'storageMode', () => ({ phase: 'active', envId: 'test-env' }));
  t.mock.method(api, 'managePrizes', async (args) => {
    if (args.action === 'list') return {
      familyId: 'test-family', storageGeneration: 'generation', prizes: [], familySettings: {},
      children: [{ childId: 'child-1', nickname: '大宝', drawChances: 0 }, { childId: 'child-2', nickname: '二宝', drawChances: 0 }]
    };
    calls.push(args);
    if (calls.length === 1) throw new Error('CLOUD_UNAVAILABLE');
    return { record: args };
  });

  const first = instance('pages/prize-management/index');
  first.onGrantDrawChances();
  assert.equal(showModal, undefined);
  first.onLoad({ childId: 'child-1' });
  await first.onShow();
  first.onGrantChild({ detail: { value: '1' } });
  first.onGrantQuantity({ detail: { value: '3' } });
  first.onGrantDrawChances();
  assert.match(showModal.content, /二宝.*3/);
  assert.equal(calls.length, 0);
  await showModal.success({ confirm: true });
  assert.equal(first.data.pendingGrant, true);

  const reopened = instance('pages/prize-management/index');
  reopened.onLoad({ childId: 'child-1' });
  await reopened.onShow();
  assert.equal(reopened.data.grantChildIndex, 1);
  assert.equal(reopened.data.grantQuantity, '3');
  assert.equal(reopened.data.pendingGrant, true);
  await reopened.onGrantDrawChances();
  assert.equal(calls.length, 2);
  assert.deepEqual(calls[0], calls[1]);
  assert.equal(reopened.data.pendingGrant, false);
  assert.equal(cache.size, 0);
});

test('history retries a committed correction after reopening without adjusting points twice', async (t) => {
  const state = createInitialState(), cache = new Map(), calls = [];
  let modal, failToSave = true;
  const oldWx = global.wx;
  global.wx = {
    getStorageSync: (key) => cache.get(key),
    setStorageSync(key, value) {
      if (failToSave) throw new Error('CACHE_FULL');
      cache.set(key, structuredClone(value));
    },
    removeStorageSync: (key) => cache.delete(key),
    showToast() {},
    showModal(options) { modal = options; }
  };
  t.after(() => { global.wx = oldWx; });
  t.mock.method(parentPin, 'isEnabled', () => false);
  t.mock.method(api, 'storageMode', () => ({ phase: 'active', envId: 'test-env' }));
  t.mock.method(api, 'bootstrap', async () => ({ familyId: state.familyId, children: state.children, storageGeneration: 'generation' }));
  t.mock.method(api, 'getHistory', async ({ childId }) => ({ child: state.children.find((child) => child.childId === childId),
    rows: [], total: 0, hasMore: false, revision: state.revision }));
  t.mock.method(api, 'correction', async (payload) => {
    calls.push(payload);
    const result = correction(state, payload);
    if (calls.length === 1) throw new Error('CLOUD_UNAVAILABLE');
    return result;
  });

  const first = instance('pages/history/index');
  first.onLoad({ childId: 'child-2', kind: 'corrections' });
  await first.onShow();
  first.setData({ delta: '5', reason: '补录积分' });
  first.onAdjust();
  await modal.success({ confirm: true });
  assert.equal(calls.length, 0);

  failToSave = false;
  first.onAdjust();
  await modal.success({ confirm: true });
  assert.equal(state.children[1].pointBalance, 5);
  assert.equal(cache.size, 1);
  first.onUnload();

  const reopened = instance('pages/history/index');
  reopened.onLoad({ childId: 'child-1' });
  await reopened.onShow();
  assert.match(reopened.data.pendingCorrectionLabel, /二宝.*5/);
  await reopened.onRetryCorrection();
  assert.deepEqual(calls[0], calls[1]);
  assert.deepEqual(state.children.map((child) => child.pointBalance), [0, 5]);
  assert.equal(state.corrections.length, 1);
  assert.equal(cache.size, 0);
  assert.equal(reopened.data.pendingCorrectionLabel, '');
});

test('backup page shares the selected cloud export only in the parent area', async (t) => {
  const files = new Map(), shared = [], errors = [];
  const previousWx = global.wx;
  global.wx = {
    env: { USER_DATA_PATH: 'wxfile://usr' },
    getFileSystemManager: () => ({
      writeFileSync: (path, content) => files.set(path, content),
      unlinkSync: (path) => files.delete(path)
    }),
    shareFileMessage({ filePath, fileName, success }) {
      shared.push({ fileName, content: files.get(filePath) });
      success();
    },
    showToast() {},
    showModal: ({ content }) => errors.push(content)
  };
  t.after(() => { global.wx = previousWx; });
  const annual = { id: 'index', name: 'QMyToDo-cloud-123-456-index.json', bytes: 5, text: 'index' };
  const exportCloud = t.mock.method(backup, 'exportCloudBackup', async (byYear) => {
    return byYear ? { files: [annual] } : 'snapshot';
  });
  const page = instance('pages/data-backup/index');
  page.setData({ cloudPhase: 'active' });
  await page.onExportCloud();
  page.setData({ parentOpen: true, cloudPhase: '' });
  await page.onPrepareCloudAnnual();
  assert.equal(exportCloud.mock.callCount(), 0);

  page.setData({ cloudPhase: 'active' });
  await page.onExportCloud();
  await page.onPrepareCloudAnnual();
  assert.equal(page.data.annualSource, 'cloud');
  assert.deepEqual(page.data.annualFiles, [{ id: 'index', name: annual.name, size: '0.0 KB' }]);
  const shareIndex = { currentTarget: { dataset: { id: 'index' } } };
  await page.onShareAnnual(shareIndex);
  assert.match(shared[0].fileName, /^QMyToDo-cloud-backup-\d+\.json$/);
  assert.deepEqual(shared.map(({ content }) => content), ['snapshot', 'index']);
  assert.equal(files.size, 0);

  exportCloud.mock.mockImplementation(async () => { throw new Error('CLOUD_EXPORT_CHANGED'); });
  await page.onPrepareCloudAnnual();
  await page.onShareAnnual(shareIndex);
  assert.deepEqual(page.data.annualFiles, []);
  assert.equal(page.data.busy, false);
  assert.equal(shared.length, 2);
  assert.match(errors[0], /云端资料有更新/);
});

test('clear-family form submits the PIN only after the final confirmation', async () => {
  const originalClear = backup.clearFamilyData;
  const submitted = [];
  const routes = [];
  let confirmed = false;
  global.wx = {
    showModal: ({ success }) => success({ confirm: confirmed }),
    reLaunch: ({ url }) => routes.push(url)
  };
  backup.clearFamilyData = async (pin) => { submitted.push(pin); };
  const page = instance('pages/data-backup/index');
  const form = { detail: { value: { currentPin: '012345' } } };
  try {
    await page.onClearFamilyData(form);
    assert.deepEqual(submitted, []);
    page.setData({ parentOpen: true, pinEnabled: true });
    page.onStartClear();
    await page.onClearFamilyData(form);
    assert.deepEqual(submitted, []);
    assert.equal(page.data.confirmingClear, false);

    page.onStartClear();
    confirmed = true;
    page._annualFiles = [{ text: 'old backup' }];
    page._annualImportTexts = ['old selection'];
    await page.onClearFamilyData(form);
    assert.deepEqual(submitted, ['012345']);
    assert.deepEqual(routes, ['/pages/home/index']);
    assert.deepEqual(page._annualFiles, []);
    assert.deepEqual(page._annualImportTexts, []);
  } finally {
    backup.clearFamilyData = originalClear;
    delete global.wx;
  }
});

test('home plays matching encouragement only for new successful check-ins when voice is enabled', async () => {
  const original = api.checkInTask;
  const writes = new Map();
  const played = [];
  const titles = [];
  const scratch = new Map();
  const decoded = new Map();
  const input = { currentTarget: { dataset: { taskId: 'task-1' } } };
  global.wx = {
    setStorageSync: (key, value) => writes.set(key, value),
    showToast: ({ title }) => titles.push(title),
    getFileSystemManager: () => ({
      readFileSync: (path) => path,
      writeFileSync: (path, bytes) => scratch.set(path, bytes),
      unlinkSync: (path) => scratch.delete(path)
    }),
    env: { USER_DATA_PATH: 'wxfile://usr' },
    createInnerAudioContext: () => ({
      onEnded() {}, onError() {}, destroy() {},
      play() {
        // A native decoder may retain the first audio resolved from a path
        // even after JavaScript replaces or unlinks that file.
        if (!decoded.has(this.src)) decoded.set(this.src, scratch.get(this.src));
        played.push(decoded.get(this.src));
      }
    })
  };
  const page = instance('pages/home/index');
  page.setData({ activeChildId: 'child-1', loading: false });
  page.loadDashboard = async () => {};
  try {
    api.checkInTask = async () => ({ alreadyCompleted: false });
    await page.onCheckTask(input);
    await page.onCheckTask(input);
    assert.equal(played.length, 2);
    assert.notEqual(played[0], played[1]);
    assert.deepEqual(titles, played.map((file) => clips.find((clip) => clip.file === file).text + ' +1 分'));
    assert.equal(scratch.size, 1);

    api.checkInTask = async () => ({ alreadyCompleted: true });
    await page.onCheckTask(input);
    api.checkInTask = async () => { throw new Error('TASK_NOT_AVAILABLE'); };
    await page.onCheckTask(input);
    page.onToggleEncouragement();
    assert.equal(writes.get('qmytodo.encouragementEnabled'), false);
    api.checkInTask = async () => ({ alreadyCompleted: false });
    await page.onCheckTask(input);
    assert.equal(played.length, 2);
    assert.equal(scratch.size, 0);
  } finally {
    page.onUnload();
    api.checkInTask = original;
    delete global.wx;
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
