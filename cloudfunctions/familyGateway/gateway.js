const { documentId, PAGE_ROWS, HISTORY, DRAW_CHANCE_HISTORY } = require('./store');

const CHILD_QUERIES = new Set(['getDashboard', 'getRewards']);
const BUSINESS_OPERATIONS = new Set(['bootstrap', 'getDashboard', 'getRewards', 'checkInTask', 'managePrizes', 'drawPrize',
  'updateChildProfile', 'manageTasks', 'setPointMode', 'correction', 'getHistory']);
const CHECKSUM = /^\d+-[0-9a-f]{8}$/;
const MIGRATION_ID = /^[0-9a-f]{32}$/;
const FAMILY_ROWS = ['children', 'tasks', 'prizes', ...HISTORY];

function createFamilyGateway({ store, operations, createInitialState, validateState, fingerprint, limits, expectedAppId }) {
  const { MAX_IMPORT_BYTES, PART_BYTES, MAX_PARTS } = limits;

  function makeFamily(snapshot, ownerId, imported) {
    const state = { ...snapshot, familyId: 'cloud-' + ownerId, storageGeneration: 'cloud-' + ownerId };
    for (const kind of FAMILY_ROWS) {
      if (kind === DRAW_CHANCE_HISTORY && snapshot[kind] === undefined) continue;
      state[kind] = snapshot[kind].map((row) => {
        const copy = { ...row, familyId: state.familyId };
        if (imported && !['children', 'tasks', 'prizes'].includes(kind)) {
          copy.originalActorId = typeof row.actorId === 'string' ? row.actorId : '';
          copy.originalSource = typeof row.source === 'string' ? row.source : 'local';
          copy.actorId = 'local-import:' + copy.originalActorId;
          copy.source = 'local-import';
        }
        return copy;
      });
    }
    validateState(state, true);
    return state;
  }

  async function readVerifiedImport(ownerId, migrationId) {
    const { descriptor, text } = await store.readImport(ownerId, migrationId);
    if (Buffer.byteLength(text) !== descriptor.bytes || fingerprint(text) !== descriptor.checksum) {
      throw new Error('CLOUD_IMPORT_CHECKSUM_MISMATCH');
    }
    let snapshot;
    try {
      snapshot = JSON.parse(text, (key, value) => {
        if (['__proto__', 'constructor', 'prototype'].includes(key)) throw new Error('INVALID_LOCAL_DATA');
        return value;
      });
    } catch (error) { throw new Error('INVALID_LOCAL_DATA'); }
    validateState(snapshot, true);
    if (snapshot.familyId !== descriptor.sourceFamilyId || snapshot.revision !== descriptor.sourceRevision) {
      throw new Error('CLOUD_IMPORT_SOURCE_MISMATCH');
    }
    const state = makeFamily(snapshot, ownerId, true);
    return { state, descriptor };
  }

  async function beginImport(ownerId, args) {
    const { requestId, descriptor } = args;
    if (typeof requestId !== 'string' || !/^[A-Za-z0-9_-]{8,80}$/.test(requestId) || !descriptor) {
      throw new Error('INVALID_CLOUD_IMPORT');
    }
    const { sourceFamilyId, sourceRevision, bytes, parts, checksum } = descriptor;
    if (typeof sourceFamilyId !== 'string' || !sourceFamilyId || sourceFamilyId.length > 128
      || !Number.isSafeInteger(sourceRevision) || sourceRevision < 0 || !Number.isSafeInteger(bytes) || bytes < 1 || bytes > MAX_IMPORT_BYTES
      || !Number.isSafeInteger(parts) || parts < 1 || parts > MAX_PARTS || parts > bytes || parts * PART_BYTES < bytes
      || typeof checksum !== 'string' || !CHECKSUM.test(checksum)) throw new Error('INVALID_CLOUD_IMPORT');
    const migrationId = documentId(ownerId, requestId);
    await store.beginImport(ownerId, migrationId, { sourceFamilyId, sourceRevision, bytes, parts, checksum });
    return { migrationId };
  }

  async function handleImport(ownerId, operation, args) {
    if (operation === 'beginImport') return beginImport(ownerId, args);
    const { migrationId } = args;
    if (typeof migrationId !== 'string' || !MIGRATION_ID.test(migrationId)) throw new Error('INVALID_CLOUD_IMPORT');
    if (operation === 'cancelImport') {
      await store.cancelImport(ownerId, migrationId);
      return { migrationId, status: 'cancelled' };
    }
    if (operation === 'putImportPart') {
      const { index, text } = args;
      if (!Number.isSafeInteger(index) || index < 0 || typeof text !== 'string' || !text || Buffer.byteLength(text) > PART_BYTES) {
        throw new Error('INVALID_CLOUD_IMPORT_PART');
      }
      await store.putPart(ownerId, migrationId, index, text);
      return { migrationId, index };
    }
    if (operation === 'publishImport') {
      const head = await store.getHead(ownerId);
      if (head && head.publishedMigration === migrationId) return { migrationId, familyId: head.familyId, status: 'published' };
      if (head) throw new Error('CLOUD_FAMILY_EXISTS');
    }
    const { state, descriptor } = await readVerifiedImport(ownerId, migrationId);
    if (operation === 'verifyImport') {
      const counts = {};
      for (const name of FAMILY_ROWS) {
        if (state[name] !== undefined) counts[name] = state[name].length;
      }
      const balances = state.children.map(({ childId, nickname, pointBalance, dailyPointBalance, dailyPointDate, dailyDrawCount, dailyDrawDate }) =>
        ({ childId, nickname, pointBalance, dailyPointBalance, dailyPointDate, dailyDrawCount, dailyDrawDate }));
      return { migrationId, descriptor, counts, balances, status: 'verified' };
    }
    if (args.sourceRevision !== descriptor.sourceRevision || args.checksum !== descriptor.checksum) throw new Error('CLOUD_IMPORT_SOURCE_MISMATCH');
    const result = await store.publish(ownerId, state, migrationId, operations.buildDashboardSummary(state));
    if (result === 'familyExists') throw new Error('CLOUD_FAMILY_EXISTS');
    if (result === 'notStaging') throw new Error('CLOUD_IMPORT_NOT_STAGING');
    try { await store.removeImportParts(migrationId); } catch (error) { /* Publication already committed. */ }
    return { migrationId, familyId: state.familyId, status: 'published' };
  }

  async function runBusinessOperation(ownerId, operation, args, expectedFamilyId = '') {
    const actor = { actorId: 'wechat-' + ownerId, actorType: 'parent', source: 'wechat' };
    const input = CHILD_QUERIES.has(operation) ? args.childId : args;
    const readOnly = operation === 'getHistory' || operation === 'getRewards'
      || (['managePrizes', 'manageTasks'].includes(operation) && args.action === 'list');
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const head = await store.getHead(ownerId);
      if (!head) throw new Error('CLOUD_FAMILY_REQUIRED');
      if (expectedFamilyId && head.familyId !== expectedFamilyId) throw new Error('CLOUD_FAMILY_MISMATCH');
      if (operation === 'bootstrap') return operations.bootstrap(store.readHeader(head));
      if (operation === 'getDashboard') {
        const dashboard = operations.getDashboard(store.readHeader(head), input, head.dashboard);
        return dashboard || operations.getDashboard(await store.readState(head), input);
      }
      const state = await store.readState(head);
      if (readOnly) return operations[operation](state, input, actor);
      const before = JSON.stringify(state);
      state.familySettings = operations.effectiveSettings(state.familySettings);
      const result = operations[operation](state, input, actor);
      if (JSON.stringify(state) === before) return result;
      state.revision += 1;
      validateState(state);
      if (await store.writeRevision(ownerId, head, state, operations.buildDashboardSummary(state))) return result;
    }
    throw new Error('CLOUD_WRITE_CONFLICT');
  }

  async function exportFamily(ownerId, expectedFamilyId, operation, args) {
    const head = await store.getHead(ownerId);
    if (!head) throw new Error('CLOUD_FAMILY_REQUIRED');
    if (head.familyId !== expectedFamilyId) throw new Error('CLOUD_FAMILY_MISMATCH');
    const { familyId, revision } = head;
    if (operation === 'exportManifest') {
      return { familyId, revision, header: head.header, counts: head.counts, pageRows: PAGE_ROWS };
    }
    if (args.revision !== revision) throw new Error('CLOUD_EXPORT_CHANGED');
    if (operation === 'finishExport') return { familyId, revision };
    const { kind, page } = args;
    return { familyId, revision, kind, page, rows: await store.readExportPage(head, kind, page) };
  }

  return async (event, context) => {
    try {
      if (!expectedAppId || !/^wx[0-9a-f]{16}$/.test(expectedAppId)) throw new Error('CLOUD_APP_NOT_CONFIGURED');
      if (!context || typeof context.OPENID !== 'string' || !context.OPENID) throw new Error('UNAUTHENTICATED');
      if (context.APPID !== expectedAppId) throw new Error('CLOUD_APP_ACCESS_DENIED');
      if (!event || event.version !== 2 || !event.args || typeof event.args !== 'object' || Array.isArray(event.args)) {
        throw new Error('INVALID_CLOUD_REQUEST');
      }
      const { operation, args } = event;
      const ownerId = documentId(context.APPID, context.OPENID);
      let result;
      if (operation === 'initializeFamily') {
        const state = makeFamily(createInitialState(), ownerId, false);
        const outcome = await store.publish(ownerId, state, '', operations.buildDashboardSummary(state));
        if (outcome === 'importOpen') throw new Error('CLOUD_IMPORT_ALREADY_OPEN');
        result = await runBusinessOperation(ownerId, 'bootstrap', {});
      } else if (BUSINESS_OPERATIONS.has(operation)) {
        result = await runBusinessOperation(ownerId, operation, args, event.expectedFamilyId);
      } else if (['exportManifest', 'exportPage', 'finishExport'].includes(operation)) {
        result = await exportFamily(ownerId, event.expectedFamilyId, operation, args);
      } else if (['beginImport', 'putImportPart', 'verifyImport', 'publishImport', 'cancelImport'].includes(operation)) {
        result = await handleImport(ownerId, operation, args);
      } else throw new Error('UNKNOWN_CLOUD_OPERATION');
      return { ok: true, data: result };
    } catch (error) {
      const code = error && error.message;
      return { ok: false, error: typeof code === 'string' && /^[A-Z][A-Z0-9_]+$/.test(code) ? code : 'CLOUD_GATEWAY_FAILED' };
    }
  };
}

module.exports = { createFamilyGateway };
