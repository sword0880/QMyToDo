const { validateState } = require('./local-state');
const { HISTORY_KEYS, DRAW_CHANCE_HISTORY } = require('./year-partition');

async function downloadCloudFamily(invoke, familyId) {
  const manifest = await invoke('exportManifest', {}, familyId);
  if (!manifest || manifest.familyId !== familyId || !Number.isSafeInteger(manifest.revision) || manifest.revision < 0
    || !Number.isSafeInteger(manifest.pageRows) || manifest.pageRows < 1 || manifest.pageRows > 512
    || typeof manifest.header !== 'string' || !manifest.counts) throw new Error('INVALID_CLOUD_RESPONSE');
  const { revision, pageRows, counts } = manifest;
  let state;
  try { state = JSON.parse(manifest.header); }
  catch (error) { throw new Error('INVALID_CLOUD_RESPONSE'); }
  if (!state || state.familyId !== familyId || state.revision !== revision) throw new Error('INVALID_CLOUD_RESPONSE');

  await Promise.all(HISTORY_KEYS.map(async (kind) => {
    const count = counts[kind];
    if (kind === DRAW_CHANCE_HISTORY && count === undefined) return;
    if (!Number.isSafeInteger(count) || count < 0 || count > 2000000) throw new Error('INVALID_CLOUD_RESPONSE');
    const rows = [];
    for (let page = 0; page * pageRows < count; page += 1) {
      const result = await invoke('exportPage', { revision, kind, page }, familyId);
      if (!result || result.familyId !== familyId || result.revision !== revision || result.kind !== kind || result.page !== page
        || !Array.isArray(result.rows) || result.rows.length !== Math.min(pageRows, count - page * pageRows)) {
        throw new Error('INVALID_CLOUD_RESPONSE');
      }
      rows.push(...result.rows);
    }
    state[kind] = rows;
  }));
  validateState(state, true);
  const confirmed = await invoke('finishExport', { revision }, familyId);
  if (!confirmed || confirmed.familyId !== familyId || confirmed.revision !== revision) throw new Error('INVALID_CLOUD_RESPONSE');
  return state;
}

module.exports = { downloadCloudFamily };
