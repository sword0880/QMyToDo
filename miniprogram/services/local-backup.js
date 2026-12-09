const { localStateStore, getCloudCutover } = require('./repositories/index');
const { validateState, migrateLegacy } = require('./repositories/local-state');
const { splitState, joinState, fingerprint } = require('./repositories/year-partition');
const { parentPin } = require('./parent-pin');

const FORMAT = 'QMyToDo.Backup';
const VERSION = 1;
// Bound a single import to avoid exhausting mobile JS memory. The persistent
// file driver is not constrained by the storage-cache key size.
const MAX_BYTES = 32 * 1024 * 1024;

function utf8Size(text) {
  let bytes = 0;
  for (const char of text) {
    const point = char.codePointAt(0);
    bytes += point <= 0x7f ? 1 : point <= 0x7ff ? 2 : point <= 0xffff ? 3 : 4;
  }
  return bytes;
}

function encode(state) {
  validateState(state, true);
  const data = JSON.parse(JSON.stringify(state));
  // Device-local UI generation is not part of the transferable business data.
  delete data.storageGeneration;
  const text = JSON.stringify({ format: FORMAT, version: VERSION, exportedAt: new Date().toISOString(), data });
  if (utf8Size(text) > MAX_BYTES) throw new Error('BACKUP_TOO_LARGE');
  return text;
}

function decode(text) {
  if (typeof text !== 'string') throw new Error('INVALID_BACKUP_FILE');
  if (text.length > MAX_BYTES || utf8Size(text) > MAX_BYTES) throw new Error('BACKUP_TOO_LARGE');
  let envelope;
  try { envelope = JSON.parse(text); } catch (error) { throw new Error('INVALID_BACKUP_FILE'); }
  if (!envelope || envelope.format !== FORMAT) throw new Error('INVALID_BACKUP_FILE');
  if (envelope.version !== VERSION) throw new Error('UNSUPPORTED_BACKUP_VERSION');
  if (typeof envelope.exportedAt !== 'string' || !Number.isFinite(Date.parse(envelope.exportedAt))) {
    throw new Error('INVALID_BACKUP_FILE');
  }
  envelope.data = migrateLegacy(envelope.data).state;
  validateState(envelope.data, true);
  return envelope;
}

const ANNUAL_INDEX = 'QMyToDo.AnnualBackupIndex';
const ANNUAL_YEAR = 'QMyToDo.AnnualBackupYear';
function encodeAnnual(state, prefix = 'QMyToDo') {
  validateState(state, true);
  const split = splitState(state);
  delete split.header.storageGeneration;
  const bundleId = Date.now() + '-' + Math.floor(Math.random() * 1000000000);
  const exportedAt = new Date().toISOString();
  const years = split.parts.map((part) => ({ year: part.year, digest: fingerprint(JSON.stringify(part)) }));
  const index = { format: ANNUAL_INDEX, version: 1, bundleId, exportedAt, header: split.header, counts: split.counts, years };
  const files = [{ id: 'index', name: prefix + '-' + bundleId + '-index.json', text: JSON.stringify(index) }]
    .concat(split.parts.map((part) => ({ id: part.year, name: prefix + '-' + bundleId + '-' + part.year + '.json',
      text: JSON.stringify({ format: ANNUAL_YEAR, version: 1, bundleId, year: part.year, part }) })));
  files.forEach((file) => {
    file.bytes = utf8Size(file.text);
    if (file.bytes > MAX_BYTES) throw new Error('BACKUP_TOO_LARGE');
  });
  return { bundleId, files };
}

function decodeAnnual(texts) {
  if (!Array.isArray(texts) || !texts.length) throw new Error('ANNUAL_BACKUP_INCOMPLETE');
  const envelopes = texts.map((text) => {
    if (typeof text !== 'string' || utf8Size(text) > MAX_BYTES) throw new Error('BACKUP_TOO_LARGE');
    let item;
    try { item = JSON.parse(text); } catch (error) { throw new Error('INVALID_ANNUAL_BACKUP'); }
    if (!item || ![ANNUAL_INDEX, ANNUAL_YEAR].includes(item.format) || item.version !== 1
      || typeof item.bundleId !== 'string' || !/^[0-9-]+$/.test(item.bundleId)) throw new Error('INVALID_ANNUAL_BACKUP');
    return item;
  });
  if (new Set(envelopes.map((item) => item.bundleId)).size !== 1) throw new Error('ANNUAL_BACKUP_MIXED_BATCH');
  const indexes = envelopes.filter((item) => item.format === ANNUAL_INDEX);
  if (!indexes.length) throw new Error('ANNUAL_BACKUP_INCOMPLETE');
  if (indexes.length !== 1) throw new Error('INVALID_ANNUAL_BACKUP');
  const index = indexes[0];
  if (!Array.isArray(index.years) || !Number.isFinite(Date.parse(index.exportedAt))) throw new Error('INVALID_ANNUAL_BACKUP');
  const references = new Map();
  index.years.forEach((ref) => {
    if (!ref || !/^\d{4}$/.test(ref.year) || references.has(ref.year) || typeof ref.digest !== 'string') throw new Error('INVALID_ANNUAL_BACKUP');
    references.set(ref.year, ref.digest);
  });
  const parts = new Map();
  envelopes.filter((item) => item.format === ANNUAL_YEAR).forEach((item) => {
    if (parts.has(item.year) || !references.has(item.year) || !item.part || item.part.year !== item.year
      || fingerprint(JSON.stringify(item.part)) !== references.get(item.year)) throw new Error('INVALID_ANNUAL_BACKUP');
    parts.set(item.year, item.part);
  });
  if (parts.size !== references.size) throw new Error('ANNUAL_BACKUP_INCOMPLETE');
  const data = joinState(index.header, index.counts, Array.from(parts.values()));
  validateState(data, true);
  return { exportedAt: index.exportedAt, data };
}

function summarize(envelope) {
  const state = envelope.data;
  return {
    exportedAt: envelope.exportedAt,
    familyId: state.familyId,
    revision: state.revision,
    children: state.children.map((child) => child.nickname),
    taskCount: state.tasks.length,
    completionCount: state.completions.length,
    correctionCount: state.corrections.length,
    ledgerCount: state.pointLedger.length,
    prizeCount: state.prizes.length,
    drawCount: state.drawRecords.length
  };
}

function createBackupService(store, administrator = parentPin) {
  return {
    async clearFamilyData(pin) {
      if (!administrator.isEnabled()) throw new Error('PARENT_PIN_REQUIRED');
      await administrator.unlock(pin);
      store.clearFamilyData();
    },
    exportBackup: () => store.query(encode),
    exportAnnualBackup: () => store.query(encodeAnnual),
    inspectAnnualBackup: (texts) => summarize(decodeAnnual(texts)),
    restoreAnnualBackup(texts) {
      const envelope = decodeAnnual(texts);
      store.replace(envelope.data);
      return summarize(envelope);
    },
    exportPreviousBackup: () => encode(store.readPrevious()),
    exportAnnualPreviousBackup: () => encodeAnnual(store.readPrevious()),
    inspectBackup: (text) => summarize(decode(text)),
    getStorageHealth() {
      try {
        return store.query((state) => {
          validateState(state, true);
          const bytes = utf8Size(JSON.stringify(state));
          return { status: 'healthy', bytes, warning: bytes >= MAX_BYTES * 0.75, revision: state.revision, years: splitState(state).parts.map(part => part.year) };
        });
      } catch (error) { return { status: 'unavailable', code: error.message }; }
    },
    listCandidates() {
      return store.recoveryCandidates().map((row) => {
        try {
          const state = migrateLegacy(JSON.parse(row.text)).state;
          validateState(state, true);
          return { slot: String(row.slot), valid: true, revision: state.revision, children: state.children.map((child) => child.nickname).join('、'),
            completionCount: state.completions.length, drawCount: state.drawRecords.length };
        } catch (error) { return { slot: String(row.slot), valid: false }; }
      });
    },
    exportAnnualCandidate(slot) {
      const row = store.recoveryCandidates().find((item) => String(item.slot) === String(slot));
      if (!row) throw new Error('RECOVERY_CANDIDATE_NOT_FOUND');
      return encodeAnnual(migrateLegacy(JSON.parse(row.text)).state);
    },
    exportCandidate(slot) {
      const row = store.recoveryCandidates().find((item) => String(item.slot) === String(slot));
      if (!row) throw new Error('RECOVERY_CANDIDATE_NOT_FOUND');
      return encode(migrateLegacy(JSON.parse(row.text)).state);
    },
    restoreBackup(text) {
      const envelope = decode(text);
      store.replace(envelope.data);
      return summarize(envelope);
    }
  };
}

async function exportCloudBackup(annual) {
  const snapshot = await getCloudCutover().readCloudSnapshot();
  return annual ? encodeAnnual(snapshot, 'QMyToDo-cloud') : encode(snapshot);
}

module.exports = Object.assign({ createBackupService, exportCloudBackup, MAX_BYTES }, createBackupService(localStateStore));
