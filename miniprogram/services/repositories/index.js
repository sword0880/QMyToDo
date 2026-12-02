const config = require('../../config/index');
const { createLocalRepository } = require('./local-repository');
const { createLocalStateStore, createWxDriver } = require('./local-state');
const { createCloudBaseTransport, createCloudBaseRepository } = require('./cloudbase-repository');
const { createCloudCutover, createCloudCutoverStorage } = require('./cloudbase-cutover');
const { METHODS, assertRepository } = require('./contract');

if (config.storageProvider !== 'local') throw new Error('UNSUPPORTED_STORAGE_PROVIDER');
const cutoverStorage = createCloudCutoverStorage(() => wx);
const localStateStore = createLocalStateStore(createWxDriver(), () => !cutoverStorage.read());
const local = createLocalRepository(localStateStore);
const envId = config.cloudEnvironmentId;
const invoke = envId ? createCloudBaseTransport(() => wx.cloud, envId) : null;
const cloudCutover = invoke ? createCloudCutover({ localStore: localStateStore, storage: cutoverStorage, envId, invoke }) : null;

function selectRepository() {
  const marker = cutoverStorage.read();
  if (!marker || marker.phase !== 'active') return local;
  if (!invoke || marker.envId !== envId) throw new Error('CLOUD_ENV_MISMATCH');
  return createCloudBaseRepository(invoke, marker.familyId);
}

const repository = assertRepository(Object.fromEntries(METHODS.map((method) => [method, async (...args) => selectRepository()[method](...args)])));

module.exports = { repository, localStateStore, cloudCutover, cutoverStorage };
