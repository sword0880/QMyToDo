const DRAW_CHANCE_HISTORY = 'drawChanceGrants';
const HISTORY_KEYS = Object.freeze(['completions', 'corrections', 'pointLedger', 'drawRecords', DRAW_CHANCE_HISTORY]);
const INDEX_FORMAT = 'QMyToDo.YearIndex';
const YEAR_FORMAT = 'QMyToDo.YearPart';

function fingerprint(text) {
  let value = 2166136261;
  for (let i = 0; i < text.length; i++) value = Math.imul(value ^ text.charCodeAt(i), 16777619);
  return text.length + '-' + (value >>> 0).toString(16).padStart(8, '0');
}

function canPartition(state) {
  return state && state.schemaVersion === 2
    && HISTORY_KEYS.every((key) => Array.isArray(state[key]) || (key === DRAW_CHANCE_HISTORY && state[key] === undefined));
}

function splitState(state) {
  if (!canPartition(state)) throw new Error('INVALID_YEAR_SNAPSHOT');
  const header = Object.assign({}, state), parts = new Map(), counts = {};
  HISTORY_KEYS.forEach((key) => {
    if (key === DRAW_CHANCE_HISTORY && state[key] === undefined) return;
    counts[key] = state[key].length;
    delete header[key];
    state[key].forEach((row, sequence) => {
      const year = typeof row.businessDate === 'string' && row.businessDate.slice(0, 4);
      if (!/^\d{4}$/.test(year)) throw new Error('INVALID_YEAR_SNAPSHOT');
      if (!parts.has(year)) {
        const rows = {};
        HISTORY_KEYS.forEach((name) => { if (name !== DRAW_CHANCE_HISTORY) rows[name] = []; });
        parts.set(year, { format: YEAR_FORMAT, version: 1, year, rows });
      }
      // Preserve original append order even across clock changes or years.
      const rows = parts.get(year).rows;
      if (!rows[key]) rows[key] = [];
      rows[key].push({ sequence, row });
    });
  });
  return { header, counts, parts: Array.from(parts.values()).sort((a, b) => a.year.localeCompare(b.year)) };
}

function joinState(header, counts, parts) {
  if (!header || typeof header !== 'object' || !counts || !Array.isArray(parts)) throw new Error('INVALID_YEAR_SNAPSHOT');
  const state = Object.assign({}, header), years = new Set();
  const indexed = {};
  HISTORY_KEYS.forEach((key) => {
    if (key === DRAW_CHANCE_HISTORY && counts[key] === undefined) return;
    if (!Number.isSafeInteger(counts[key]) || counts[key] < 0 || counts[key] > 2000000) throw new Error('INVALID_YEAR_SNAPSHOT');
    indexed[key] = new Map();
    state[key] = [];
  });
  parts.forEach((part) => {
    if (!part || part.format !== YEAR_FORMAT || part.version !== 1 || !/^\d{4}$/.test(part.year)
      || years.has(part.year) || !part.rows) throw new Error('INVALID_YEAR_SNAPSHOT');
    years.add(part.year);
    HISTORY_KEYS.forEach((key) => {
      if (key === DRAW_CHANCE_HISTORY && part.rows[key] === undefined) return;
      if (!indexed[key]) throw new Error('INVALID_YEAR_SNAPSHOT');
      if (!Array.isArray(part.rows[key])) throw new Error('INVALID_YEAR_SNAPSHOT');
      part.rows[key].forEach((entry) => {
        if (!entry || !Number.isSafeInteger(entry.sequence) || entry.sequence < 0 || entry.sequence >= counts[key]
          || indexed[key].has(entry.sequence) || !entry.row || typeof entry.row.businessDate !== 'string'
          || entry.row.businessDate.slice(0, 4) !== part.year) throw new Error('INVALID_YEAR_SNAPSHOT');
        indexed[key].set(entry.sequence, entry.row);
      });
    });
  });
  HISTORY_KEYS.forEach((key) => {
    if (!indexed[key]) return;
    if (indexed[key].size !== counts[key]) throw new Error('INVALID_YEAR_SNAPSHOT');
    for (let i = 0; i < counts[key]; i++) state[key].push(indexed[key].get(i));
  });
  return state;
}
module.exports = { HISTORY_KEYS, DRAW_CHANCE_HISTORY, INDEX_FORMAT, YEAR_FORMAT, fingerprint, canPartition, splitState, joinState };
