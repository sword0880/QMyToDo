const { createHash, randomUUID } = require('node:crypto');

const COLLECTIONS = Object.freeze({
  heads: 'qmytodo_v2_family_heads', history: 'qmytodo_v2_history_pages',
  imports: 'qmytodo_v2_imports', parts: 'qmytodo_v2_import_parts'
});
const DRAW_CHANCE_HISTORY = 'drawChanceGrants';
const HISTORY = ['completions', 'corrections', 'pointLedger', 'drawRecords', DRAW_CHANCE_HISTORY];
const PAGE_ROWS = 128;
const QUERY_LIMIT = 24;
const MAX_DOCUMENT_BYTES = 256 * 1024;

function documentId(...parts) {
  return createHash('sha256').update(JSON.stringify(parts)).digest('hex').slice(0, 32);
}

function unpack(state) {
  const header = { ...state };
  const counts = {};
  for (const key of HISTORY) {
    if (key === DRAW_CHANCE_HISTORY && header[key] === undefined) continue;
    counts[key] = header[key].length;
    delete header[key];
  }
  return { header: serialize(header), counts };
}

function serialize(value) {
  const text = JSON.stringify(value);
  if (Buffer.byteLength(text) > MAX_DOCUMENT_BYTES) throw new Error('CLOUD_DOCUMENT_TOO_LARGE');
  return text;
}

function createCloudFamilyStore(db) {
  const doc = (handle, collection, id) => handle.collection(collection).doc(id);
  const read = async (handle, collection, id) => (await doc(handle, collection, id).get()).data || null;
  const write = (handle, collection, id, data) => doc(handle, collection, id).set({ data });

  function getHead(ownerId) { return read(db, COLLECTIONS.heads, ownerId); }

  async function readRows(collection, where, orderBy, count) {
    const rows = [];
    for (let offset = 0; offset < count; offset += QUERY_LIMIT) {
      const limit = Math.min(QUERY_LIMIT, count - offset);
      const result = await db.collection(collection).where(where).orderBy(orderBy, 'asc').skip(offset).limit(limit).get();
      if (!Array.isArray(result.data) || result.data.length !== limit) throw new Error('CLOUD_DATA_INCOMPLETE');
      rows.push(...result.data);
    }
    return rows;
  }

  function readHeader(head) {
    const state = JSON.parse(head.header);
    if (state.familyId !== head.familyId || state.revision !== head.revision) throw new Error('CLOUD_DATA_INCOMPLETE');
    return state;
  }

  async function readState(head) {
    const state = readHeader(head);
    await Promise.all(HISTORY.map(async (kind) => {
      const count = head.counts[kind];
      if (kind === DRAW_CHANCE_HISTORY && count === undefined) return;
      if (!Number.isSafeInteger(count) || count < 0 || count > 2000000) throw new Error('CLOUD_DATA_INCOMPLETE');
      const pages = await readRows(COLLECTIONS.history, { datasetId: head.datasetId, kind }, 'page', Math.ceil(count / PAGE_ROWS));
      state[kind] = [];
      pages.forEach((row, page) => {
        state[kind].push(...unpackPage(row, page, count));
      });
    }));
    return state;
  }

  function unpackPage(row, page, count) {
    const items = row && JSON.parse(row.rows);
    const expected = Math.min(PAGE_ROWS, count - page * PAGE_ROWS);
    // A later commit may append to this same page. The captured head fixes its readable prefix.
    if (!row || row.page !== page || !Array.isArray(items) || items.length < expected || items.length > PAGE_ROWS) {
      throw new Error('CLOUD_DATA_INCOMPLETE');
    }
    return items.slice(0, expected);
  }

  async function readExportPage(head, kind, page) {
    if (!HISTORY.includes(kind)) throw new Error('INVALID_CLOUD_EXPORT_PAGE');
    const count = head.counts[kind];
    if (!Number.isSafeInteger(count) || !Number.isSafeInteger(page) || page < 0 || page >= Math.ceil(count / PAGE_ROWS)) {
      throw new Error('INVALID_CLOUD_EXPORT_PAGE');
    }
    const row = await read(db, COLLECTIONS.history, documentId(head.datasetId, kind, page));
    return unpackPage(row, page, count);
  }

  function* changedPages(datasetId, state, counts) {
    for (const kind of HISTORY) {
      const start = counts[kind] || 0;
      const rows = kind === DRAW_CHANCE_HISTORY && state[kind] === undefined ? [] : state[kind];
      if (rows.length < start) throw new Error('CLOUD_HISTORY_NOT_APPEND_ONLY');
      for (let offset = Math.floor(start / PAGE_ROWS) * PAGE_ROWS; rows.length > start && offset < rows.length; offset += PAGE_ROWS) {
        yield { datasetId, kind, page: offset / PAGE_ROWS, rows: serialize(rows.slice(offset, offset + PAGE_ROWS)) };
      }
    }
  }

  function writePage(handle, page) {
    return write(handle, COLLECTIONS.history, documentId(page.datasetId, page.kind, page.page), page);
  }

  async function removeUnpublishedPages(pages) {
    for (const page of pages) {
      try { await doc(db, COLLECTIONS.history, documentId(page.datasetId, page.kind, page.page)).remove(); }
      catch (error) { /* Unreferenced dataset. */ }
    }
  }

  async function writeRevision(ownerId, expected, next, dashboard = null) {
    if (next.revision !== expected.revision + 1 || next.familyId !== expected.familyId) throw new Error('INVALID_CLOUD_REVISION');
    const packed = unpack(next);
    if (HISTORY.some((kind) => (packed.counts[kind] || 0) - (expected.counts[kind] || 0) > 1)) throw new Error('CLOUD_MUTATION_TOO_LARGE');
    const pages = Array.from(changedPages(expected.datasetId, next, expected.counts));
    return db.runTransaction(async (transaction) => {
      const current = await read(transaction, COLLECTIONS.heads, ownerId);
      if (!current || current.revision !== expected.revision || current.datasetId !== expected.datasetId) return false;
      for (const page of pages) await writePage(transaction, page);
      await write(transaction, COLLECTIONS.heads, ownerId, {
        ...packed, dashboard, datasetId: current.datasetId, familyId: current.familyId, revision: next.revision,
        publishedMigration: current.publishedMigration || ''
      });
      return true;
    });
  }

  async function publish(ownerId, state, migrationId = '', dashboard = null) {
    const datasetId = randomUUID();
    const packed = unpack(state);
    const pages = Array.from(changedPages(datasetId, state, {}));
    for (let offset = 0; offset < pages.length; offset += 8) {
      const results = await Promise.allSettled(pages.slice(offset, offset + 8).map((page) => writePage(db, page)));
      const failed = results.find((result) => result.status === 'rejected');
      if (failed) {
        await removeUnpublishedPages(pages.slice(0, offset + 8));
        throw failed.reason;
      }
    }
    const outcome = await db.runTransaction(async (transaction) => {
      const current = await read(transaction, COLLECTIONS.heads, ownerId);
      if (current) return migrationId && current.publishedMigration === migrationId ? 'alreadyPublished' : 'familyExists';
      const job = await read(transaction, COLLECTIONS.imports, ownerId);
      if (migrationId) {
        if (!job || job.migrationId !== migrationId || job.status !== 'staging') return 'notStaging';
        await write(transaction, COLLECTIONS.imports, ownerId, { migrationId, status: 'published', descriptor: job.descriptor });
      } else if (job && ['staging', 'cancelling'].includes(job.status)) return 'importOpen';
      await write(transaction, COLLECTIONS.heads, ownerId, {
        ...packed, dashboard, datasetId, familyId: state.familyId, revision: state.revision, publishedMigration: migrationId
      });
      return 'published';
    });
    if (outcome !== 'published') {
      // A losing publisher has a private dataset which cannot be read via a head.
      // A thrown transaction leaves storage intact because the commit may have succeeded.
      await removeUnpublishedPages(pages);
    }
    return outcome;
  }

  async function beginImport(ownerId, migrationId, descriptor) {
    return db.runTransaction(async (transaction) => {
      const head = await read(transaction, COLLECTIONS.heads, ownerId);
      const existing = await read(transaction, COLLECTIONS.imports, ownerId);
      if (head) throw new Error('CLOUD_FAMILY_EXISTS');
      if (existing && existing.status === 'cancelling') throw new Error('CLOUD_IMPORT_ALREADY_OPEN');
      if (existing && existing.status === 'staging') {
        if (existing.migrationId !== migrationId || Object.keys(descriptor).some((key) => existing.descriptor[key] !== descriptor[key])) {
          throw new Error('CLOUD_IMPORT_ALREADY_OPEN');
        }
        return;
      }
      if (existing && existing.migrationId === migrationId) throw new Error('CLOUD_IMPORT_ID_ALREADY_USED');
      await write(transaction, COLLECTIONS.imports, ownerId, { migrationId, status: 'staging', descriptor });
    });
  }

  async function putPart(ownerId, migrationId, index, text) {
    return db.runTransaction(async (transaction) => {
      const job = await read(transaction, COLLECTIONS.imports, ownerId);
      if (!job || job.migrationId !== migrationId || job.status !== 'staging') throw new Error('CLOUD_IMPORT_NOT_STAGING');
      if (index >= job.descriptor.parts) throw new Error('INVALID_CLOUD_IMPORT_PART');
      const id = documentId(migrationId, index);
      const current = await read(transaction, COLLECTIONS.parts, id);
      if (current && current.text !== text) throw new Error('CLOUD_IMPORT_PART_CONFLICT');
      if (!current) await write(transaction, COLLECTIONS.parts, id, { migrationId, index, text });
    });
  }

  async function readImport(ownerId, migrationId) {
    const job = await read(db, COLLECTIONS.imports, ownerId);
    if (!job || job.migrationId !== migrationId || job.status !== 'staging') throw new Error('CLOUD_IMPORT_NOT_STAGING');
    const parts = await readRows(COLLECTIONS.parts, { migrationId }, 'index', job.descriptor.parts);
    if (parts.some((part, index) => part.index !== index)) throw new Error('CLOUD_DATA_INCOMPLETE');
    return { descriptor: job.descriptor, text: parts.map((part) => part.text).join('') };
  }

  async function cancelImport(ownerId, migrationId) {
    const job = await db.runTransaction(async (transaction) => {
      const current = await read(transaction, COLLECTIONS.imports, ownerId);
      if (!current || current.migrationId !== migrationId || !['staging', 'cancelling', 'cancelled'].includes(current.status)) {
        throw new Error('CLOUD_IMPORT_NOT_STAGING');
      }
      if (current.status === 'staging') {
        await write(transaction, COLLECTIONS.imports, ownerId, { migrationId, status: 'cancelling', descriptor: current.descriptor });
      }
      return current;
    });
    if (job.status === 'cancelled') return;
    await removeImportParts(migrationId);
    await db.runTransaction(async (transaction) => {
      const current = await read(transaction, COLLECTIONS.imports, ownerId);
      if (current && current.migrationId === migrationId && current.status === 'cancelling') {
        await write(transaction, COLLECTIONS.imports, ownerId, { migrationId, status: 'cancelled', descriptor: job.descriptor });
      }
    });
  }

  async function removeImportParts(migrationId) {
    for (;;) {
      const result = await db.collection(COLLECTIONS.parts).where({ migrationId }).limit(QUERY_LIMIT).get();
      if (!result.data.length) break;
      for (const part of result.data) await doc(db, COLLECTIONS.parts, documentId(migrationId, part.index)).remove();
    }
  }

  return { getHead, readHeader, readState, readExportPage, writeRevision, publish, beginImport, putPart, readImport, cancelImport, removeImportParts };
}

module.exports = { createCloudFamilyStore, COLLECTIONS, documentId, PAGE_ROWS, HISTORY, DRAW_CHANCE_HISTORY };
