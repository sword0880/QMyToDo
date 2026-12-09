const { createCloudImport, prepareCloudImport } = require('./cloudbase-import');
const { downloadCloudFamily } = require('./cloudbase-export');

const CUTOVER_KEY = 'qmytodo.cloudCutover.v1';
const MIGRATION_ID = /^[0-9a-f]{32}$/;
const FAMILY_ID = /^cloud-[0-9a-f]{32}$/;
const RETURN_ID = /^offline-[0-9]+-[0-9]+$/;
const BEGIN_REFUSED = new Set(['CLOUD_FAMILY_EXISTS', 'CLOUD_IMPORT_ALREADY_OPEN', 'CLOUD_IMPORT_ID_ALREADY_USED', 'INVALID_CLOUD_IMPORT']);
const sameSource = (a, b) => ['sourceFamilyId', 'sourceRevision', 'bytes', 'parts', 'checksum'].every((key) => a[key] === b[key]);

function createCloudCutoverStorage(getWx) {
  return {
    read() {
      const value = getWx().getStorageSync(CUTOVER_KEY);
      if (value === undefined || value === '') return null;
      if (!value || !['staging', 'verified', 'publishing', 'active', 'returning'].includes(value.phase) || !value.envId) {
        throw new Error('INVALID_CLOUD_CUTOVER');
      }
      if (['active', 'returning'].includes(value.phase)) {
        if (!FAMILY_ID.test(value.familyId) || (value.phase === 'returning' && !RETURN_ID.test(value.returnId))) {
          throw new Error('INVALID_CLOUD_CUTOVER');
        }
      } else if (!value.requestId || !value.descriptor) throw new Error('INVALID_CLOUD_CUTOVER');
      return value;
    },
    write: (value) => getWx().setStorageSync(CUTOVER_KEY, value),
    remove: () => getWx().removeStorageSync(CUTOVER_KEY)
  };
}

function createCloudCutover({ localStore, storage, envId, invoke }) {
  if (!envId) throw new Error('CLOUD_ENV_REQUIRED');
  const remote = createCloudImport(invoke);
  let busy = false;

  async function exclusive(operation) {
    if (busy) throw new Error('CLOUD_CUTOVER_BUSY');
    busy = true;
    try { return await operation(); } finally { busy = false; }
  }

  function current() {
    const marker = storage.read();
    if (marker && marker.envId !== envId) throw new Error('CLOUD_ENV_MISMATCH');
    return marker;
  }

  function importMarker() {
    const marker = current();
    if (marker && ['active', 'returning'].includes(marker.phase)) throw new Error('CLOUD_CUTOVER_ALREADY_ACTIVE');
    return marker;
  }

  async function withMigrationId(marker) {
    if (marker.migrationId) return marker;
    let response;
    try { response = await remote.begin(marker.descriptor, marker.requestId); }
    catch (error) {
      // The server definitively refused this request, so there is no upload to resume.
      if (BEGIN_REFUSED.has(error.message)) storage.remove();
      throw error;
    }
    if (!response || !MIGRATION_ID.test(response.migrationId)) throw new Error('INVALID_CLOUD_RESPONSE');
    const next = { ...marker, migrationId: response.migrationId };
    storage.write(next);
    return next;
  }

  return {
    stage(requestId) {
      return exclusive(async () => {
        let marker = importMarker();
        if (marker && marker.phase === 'publishing') throw new Error('CLOUD_PUBLISH_PENDING');
        const snapshot = localStore.query(prepareCloudImport);
        if (!marker) {
          if (typeof requestId !== 'string' || !/^[A-Za-z0-9_-]{8,80}$/.test(requestId)) throw new Error('INVALID_CLOUD_IMPORT');
          marker = { phase: 'staging', envId, requestId, descriptor: snapshot.descriptor };
          storage.write(marker);
        }
        if (!sameSource(marker.descriptor, snapshot.descriptor)) throw new Error('CLOUD_IMPORT_SOURCE_MISMATCH');
        marker = await withMigrationId(marker);
        if (marker.phase !== 'verified') await remote.upload(marker.migrationId, snapshot.parts);
        const verified = await remote.verify(marker.migrationId, snapshot.drawChanceGrantCount);
        if (!verified || verified.status !== 'verified' || verified.migrationId !== marker.migrationId
          || !verified.descriptor || !sameSource(marker.descriptor, verified.descriptor)) throw new Error('INVALID_CLOUD_RESPONSE');
        storage.write({ ...marker, phase: 'verified' });
        return verified;
      });
    },
    publish() {
      return exclusive(async () => {
        const marker = importMarker();
        if (!marker || !['verified', 'publishing'].includes(marker.phase)) throw new Error('CLOUD_IMPORT_NOT_VERIFIED');
        if (!sameSource(marker.descriptor, localStore.query(prepareCloudImport).descriptor)) throw new Error('CLOUD_IMPORT_SOURCE_MISMATCH');
        storage.write({ ...marker, phase: 'publishing' });
        const result = await remote.publish(marker.migrationId, marker.descriptor);
        if (!result || result.status !== 'published' || result.migrationId !== marker.migrationId || !FAMILY_ID.test(result.familyId)) {
          throw new Error('INVALID_CLOUD_RESPONSE');
        }
        storage.write({ phase: 'active', envId, familyId: result.familyId });
        return result;
      });
    },
    cancel() {
      return exclusive(async () => {
        const marker = importMarker();
        if (!marker) return;
        if (marker.phase === 'publishing') throw new Error('CLOUD_PUBLISH_PENDING');
        let job;
        try { job = await withMigrationId(marker); }
        catch (error) { if (BEGIN_REFUSED.has(error.message)) return; throw error; }
        const result = await remote.cancel(job.migrationId);
        if (!result || result.status !== 'cancelled' || result.migrationId !== job.migrationId) throw new Error('INVALID_CLOUD_RESPONSE');
        storage.remove();
      });
    },
    connectExisting() {
      return exclusive(async () => {
        if (importMarker()) throw new Error('CLOUD_IMPORT_ALREADY_OPEN');
        const family = await invoke('bootstrap');
        if (!family || !FAMILY_ID.test(family.familyId)) throw new Error('INVALID_CLOUD_RESPONSE');
        storage.write({ phase: 'active', envId, familyId: family.familyId });
        return family;
      });
    },
    readCloudSnapshot() {
      return exclusive(() => {
        const marker = current();
        if (!marker || marker.phase !== 'active') throw new Error('CLOUD_CUTOVER_NOT_ACTIVE');
        return downloadCloudFamily(invoke, marker.familyId);
      });
    },
    returnOffline() {
      return exclusive(async () => {
        let marker = current();
        if (!marker || !['active', 'returning'].includes(marker.phase)) throw new Error('CLOUD_CUTOVER_NOT_ACTIVE');
        if (marker.phase === 'active') {
          marker = { ...marker, phase: 'returning', returnId: 'offline-' + Date.now() + '-' + Math.floor(Math.random() * 1000000000) };
          storage.write(marker);
        }
        // If the local snapshot committed before a restart, finish the switch without downloading it again.
        if (!localStore.hasCloudSnapshot(marker.returnId)) {
          localStore.restoreCloudSnapshot(await downloadCloudFamily(invoke, marker.familyId), marker.returnId);
        }
        storage.remove();
      });
    },
    cancelReturn() {
      return exclusive(() => {
        const marker = current();
        if (!marker || marker.phase !== 'returning') throw new Error('CLOUD_RETURN_NOT_PENDING');
        if (localStore.hasCloudSnapshot(marker.returnId)) throw new Error('CLOUD_RETURN_ALREADY_SAVED');
        storage.write({ phase: 'active', envId, familyId: marker.familyId });
      });
    }
  };
}

module.exports = { createCloudCutover, createCloudCutoverStorage };
