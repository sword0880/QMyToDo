const { localStateStore } = require('./repositories/index');
const { validateState, migrateLegacy } = require('./repositories/local-state');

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

function createBackupService(store) {
  return {
    exportBackup: () => store.query(encode),
    exportPreviousBackup: () => encode(store.readPrevious()),
    inspectBackup: (text) => summarize(decode(text)),
    getStorageHealth() {
      try {
        return store.query((state) => {
          validateState(state, true);
          const bytes = utf8Size(JSON.stringify(state));
          return { status: 'healthy', bytes, warning: bytes >= MAX_BYTES * 0.75, revision: state.revision };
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

module.exports = Object.assign({ createBackupService, MAX_BYTES }, createBackupService(localStateStore));
