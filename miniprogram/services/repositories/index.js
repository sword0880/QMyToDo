const config = require('../../config/index');
const { createLocalRepository } = require('./local-repository');
const { createLocalStateStore, createWxDriver } = require('./local-state');
const { createCloudBaseTransport, createCloudBaseRepository } = require('./cloudbase-repository');
const { createCloudCutover, createCloudCutoverStorage } = require('./cloudbase-cutover');
const { METHODS, assertRepository } = require('./contract');

if (config.storageProvider !== 'local') throw new Error('UNSUPPORTED_STORAGE_PROVIDER');
const cutoverStorage = createCloudCutoverStorage(() => wx);
const localStateStore = createLocalStateStore(createWxDriver(), () => !cutoverStorage.read(), (returnId) => {
  const marker = cutoverStorage.read();
  return marker && marker.phase === 'returning' && marker.returnId === returnId;
});
const local = createLocalRepository(localStateStore);
const ENVIRONMENT_KEY = 'qmytodo.cloudEnvironment.v1';
const VALID_ENVIRONMENT = /^[a-zA-Z0-9-]{1,80}$/;
let cloudService;

function storageMode() {
  const marker = cutoverStorage.read();
  if (marker) return { phase: marker.phase, envId: marker.envId };
  const preference = wx.getStorageSync(ENVIRONMENT_KEY);
  const envId = preference && typeof preference.envId === 'string' ? preference.envId : config.cloudEnvironmentId;
  return { phase: '', envId: envId || '' };
}

function setCloudEnvironment(value) {
  if (cutoverStorage.read()) throw new Error('CLOUD_ENV_LOCKED');
  if (typeof value !== 'string') throw new Error('INVALID_CLOUD_ENV');
  const envId = value.trim();
  if (envId && !VALID_ENVIRONMENT.test(envId)) throw new Error('INVALID_CLOUD_ENV');
  wx.setStorageSync(ENVIRONMENT_KEY, { envId });
}

function servicesFor(envId) {
  if (!cloudService || cloudService.envId !== envId) {
    const invoke = createCloudBaseTransport(() => wx.cloud, envId);
    cloudService = { envId, invoke, cutover: createCloudCutover({ localStore: localStateStore, storage: cutoverStorage, envId, invoke }) };
  }
  return cloudService;
}

function getCloudCutover() { return servicesFor(storageMode().envId).cutover; }

function selectRepository() {
  const marker = cutoverStorage.read();
  if (marker && marker.phase === 'returning') throw new Error('CLOUD_RETURN_IN_PROGRESS');
  if (!marker || marker.phase !== 'active') return local;
  return createCloudBaseRepository(servicesFor(marker.envId).invoke, marker.familyId);
}

const repository = assertRepository(Object.fromEntries(METHODS.map((method) => [method, async (...args) => selectRepository()[method](...args)])));

module.exports = { repository, localStateStore, getCloudCutover, storageMode, setCloudEnvironment };
