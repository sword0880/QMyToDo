const { validateState } = require('./local-state');
const { fingerprint } = require('./year-partition');

const MAX_IMPORT_BYTES = 32 * 1024 * 1024;
const PART_BYTES = 48 * 1024;
const MAX_PARTS = Math.ceil(MAX_IMPORT_BYTES / (PART_BYTES - 3));

function prepareCloudImport(snapshot) {
  validateState(snapshot, true);
  const data = { ...snapshot };
  delete data.storageGeneration;
  const text = JSON.stringify(data);
  const parts = [];
  let start = 0, cursor = 0, partBytes = 0, bytes = 0;
  for (const character of text) {
    const point = character.codePointAt(0);
    const width = point <= 0x7f ? 1 : point <= 0x7ff ? 2 : point <= 0xffff ? 3 : 4;
    if (partBytes + width > PART_BYTES) {
      parts.push(text.slice(start, cursor));
      start = cursor;
      partBytes = 0;
    }
    cursor += character.length;
    partBytes += width;
    bytes += width;
    if (bytes > MAX_IMPORT_BYTES) throw new Error('CLOUD_IMPORT_TOO_LARGE');
  }
  parts.push(text.slice(start));
  return { parts, drawChanceGrantCount: data.drawChanceGrants ? data.drawChanceGrants.length : 0,
    descriptor: { sourceFamilyId: data.familyId, sourceRevision: data.revision,
    bytes, parts: parts.length, checksum: fingerprint(text) } };
}

function createCloudImport(invoke) {
  const begin = (descriptor, requestId) => invoke('beginImport', { descriptor, requestId });
  async function verify(migrationId, drawChanceGrantCount = 0) {
    const result = await invoke('verifyImport', { migrationId });
    if (drawChanceGrantCount && (!result || !result.counts || result.counts.drawChanceGrants !== drawChanceGrantCount)) {
      throw new Error('CLOUD_DRAW_CHANCE_IMPORT_MISMATCH');
    }
    return result;
  }
  async function upload(migrationId, parts) {
    for (const [index, text] of parts.entries()) await invoke('putImportPart', { migrationId, index, text });
  }
  return {
    begin, upload, verify,
    async stage(snapshot, requestId) {
      const { descriptor, parts, drawChanceGrantCount } = prepareCloudImport(snapshot);
      const { migrationId } = await begin(descriptor, requestId);
      await upload(migrationId, parts);
      return verify(migrationId, drawChanceGrantCount);
    },
    publish: (migrationId, descriptor) => invoke('publishImport', {
      migrationId, sourceRevision: descriptor.sourceRevision, checksum: descriptor.checksum
    }),
    cancel: (migrationId) => invoke('cancelImport', { migrationId })
  };
}

module.exports = { prepareCloudImport, createCloudImport, MAX_IMPORT_BYTES, PART_BYTES, MAX_PARTS };
