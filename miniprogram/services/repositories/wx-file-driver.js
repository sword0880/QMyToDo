const { HISTORY_KEYS, INDEX_FORMAT, fingerprint, canPartition, splitState, joinState } = require('./year-partition');

// Business facts are partitioned by year. The main dual-slot index is the
// only publish point; changed year files are immutable until no saved index
// references them. Old monolithic snapshots are still readable.
const STORAGE_KEY = 'qmytodo.demo.v1';
const PRE_RESTORE_KEY = 'qmytodo.preRestore.v1';
const FILE_NAMES = { [STORAGE_KEY]: 'main', [PRE_RESTORE_KEY]: 'pre-restore' };
const RECOVERY_SLOTS = Array.from({ length: 8 }, (_, i) => i + 2);
const RESET_SLOTS = [10, 11];
const SLOTS = [0, 1, ...RECOVERY_SLOTS, ...RESET_SLOTS];
const FAMILY_FILES = /^(?:qmytodo-(?:main|pre-restore)-(?:\d+|year-\d{4}-[0-9-]+)|QMyToDo-(?:cloud-)?(?:backup-\d+|\d+-\d+-(?:index|\d{4})))\.json$/;

function createWxFileDriver(getWx) {
  const migration = new Map();
  const swept = new Set();
  const nameFor = (key) => {
    if (!Object.prototype.hasOwnProperty.call(FILE_NAMES, key)) throw new Error('UNKNOWN_LOCAL_STORAGE_KEY');
    return FILE_NAMES[key];
  };
  const manifestKey = (key) => 'qmytodo.file-manifest.v1.' + nameFor(key);
  function platform() {
    const wx = getWx();
    if (!wx || !wx.env || !wx.env.USER_DATA_PATH || !wx.getFileSystemManager) throw new Error('FILE_API_UNAVAILABLE');
    return wx;
  }
  const root = () => platform().env.USER_DATA_PATH;
  const fileSystem = () => platform().getFileSystemManager();
  const pathFor = (key, slot) => root() + '/qmytodo-' + nameFor(key) + '-' + slot + '.json';
  function isMissingFile(error) {
    return /ENOENT|not.found|no such file|not exist|不存在/i.test(String(error && (error.errMsg || error.message) || error || ''));
  }
  function exists(path) {
    try { fileSystem().accessSync(path); return true; }
    catch (error) { if (isMissingFile(error)) return false; throw error; }
  }
  const slotExists = (key, slot) => exists(pathFor(key, slot));
  function cacheHas(key) {
    const wx = platform(), value = wx.getStorageSync(key);
    return (value !== undefined && value !== null && value !== '')
      || (typeof wx.getStorageInfoSync === 'function' && wx.getStorageInfoSync().keys.includes(key));
  }
  function manifest(key) {
    finishPendingClear();
    if (!cacheHas(manifestKey(key))) return null;
    const value = platform().getStorageSync(manifestKey(key));
    if (!value || value.version !== 1 || !SLOTS.includes(value.activeSlot)) throw new Error('INVALID_LOCAL_MANIFEST');
    return value;
  }
  function parse(text) { try { return JSON.parse(text); } catch (error) { return text || { invalidFile: true }; } }
  function validPartName(key, file, year) {
    if (typeof file !== 'string' || !/^\d{4}$/.test(year)) return false;
    const prefix = 'qmytodo-' + nameFor(key) + '-year-' + year + '-';
    return file.startsWith(prefix) && /^[0-9-]+\.json$/.test(file.slice(prefix.length));
  }
  function getIndexRefs(key, index) {
    if (!index || index.format !== INDEX_FORMAT) return [];
    if (index.version !== 1 || !Array.isArray(index.years)) throw new Error('LOCAL_ACTIVE_PARTITION_INVALID');
    const years = new Set();
    for (const ref of index.years) {
      if (!ref || years.has(ref.year) || !validPartName(key, ref.file, ref.year) || typeof ref.digest !== 'string') {
        throw new Error('LOCAL_ACTIVE_PARTITION_INVALID');
      }
      years.add(ref.year);
    }
    return index.years;
  }
  function decode(key, text) {
    const value = parse(text);
    if (!value || value.format !== INDEX_FORMAT) return value;
    try {
      const refs = getIndexRefs(key, value);
      const parts = refs.map((ref) => {
        const partText = fileSystem().readFileSync(root() + '/' + ref.file, 'utf8');
        if (fingerprint(partText) !== ref.digest) throw new Error('LOCAL_ACTIVE_PARTITION_INVALID');
        const part = JSON.parse(partText);
        if (part.year !== ref.year) throw new Error('LOCAL_ACTIVE_PARTITION_INVALID');
        return part;
      });
      return joinState(value.header, value.counts, parts);
    } catch (error) { throw new Error('LOCAL_ACTIVE_PARTITION_INVALID'); }
  }
  function readSlot(key, slot) {
    return fileSystem().readFileSync(pathFor(key, slot), 'utf8');
  }
  function has(key) { return !!manifest(key) || cacheHas(key) || SLOTS.some((slot) => slotExists(key, slot)); }
  function get(key) {
    const current = manifest(key);
    if (!current) {
      if (SLOTS.some((slot) => slotExists(key, slot))) throw new Error('INVALID_LOCAL_MANIFEST');
      migration.set(key, cacheHas(key));
      return platform().getStorageSync(key);
    }
    if (!slotExists(key, current.activeSlot)) throw new Error('LOCAL_ACTIVE_FILE_MISSING');
    const text = readSlot(key, current.activeSlot);
    const result = decode(key, text);
    migration.set(key, canPartition(result) && parse(text).format !== INDEX_FORMAT);
    return result;
  }

  function classifyStorageError(error) {
    const text = String(error && (error.errMsg || error.message) || error || '');
    return /quota|no space|not enough space|storage.*limit|size.*limit|exceed.*size|disk full|ENOSPC|空间不足|超出.*限制/i.test(text)
      ? new Error('LOCAL_STORAGE_FULL') : error;
  }
  function writeVerified(path, text) {
    const fs = fileSystem();
    fs.writeFileSync(path, text, 'utf8');
    if (fs.readFileSync(path, 'utf8') !== text) throw new Error('LOCAL_FILE_VERIFICATION_FAILED');
  }
  function readRefs(key, slot) {
    if (!slotExists(key, slot)) return [];
    const index = JSON.parse(readSlot(key, slot));
    if (index && index.format === INDEX_FORMAT) return getIndexRefs(key, index);
    if (index && ((Array.isArray(index.children) && index.years === undefined) || index.format === 'QMyToDo.RecoveryEvidence')) return [];
    throw new Error('LOCAL_ACTIVE_PARTITION_INVALID');
  }
  function prepareIndex(key, value, current, created) {
    if (!canPartition(value)) return JSON.stringify(value);
    const split = splitState(value);
    let old = [];
    if (current && slotExists(key, current.activeSlot)) {
      try { old = readRefs(key, current.activeSlot); } catch (error) { /* explicit repair gets no reused references */ }
    }
    const refs = split.parts.map((part) => {
      const text = JSON.stringify(part), digest = fingerprint(text);
      const existing = old.find((ref) => ref.year === part.year && ref.digest === digest);
      if (existing && exists(root() + '/' + existing.file) && fileSystem().readFileSync(root() + '/' + existing.file, 'utf8') === text) return existing;
      let file;
      do {
        file = 'qmytodo-' + nameFor(key) + '-year-' + part.year + '-' + Date.now() + '-' + Math.floor(Math.random() * 1000000000) + '.json';
      } while (exists(root() + '/' + file));
      const path = root() + '/' + file;
      created.push(path);
      writeVerified(path, text);
      return { year: part.year, file, digest };
    });
    return JSON.stringify({ format: INDEX_FORMAT, version: 1, header: split.header, counts: split.counts, years: refs });
  }
  // An inactive slot can be a recovery candidate even after a failed publish.
  function collectUnused(key, candidates) {
    try {
      const prefix = 'qmytodo-' + nameFor(key) + '-year-';
      const referenced = new Set();
      SLOTS.forEach((slot) => readRefs(key, slot).forEach((ref) => referenced.add(ref.file)));
      const files = candidates || fileSystem().readdirSync(root());
      for (const file of files) {
        if (file.startsWith(prefix) && /^\d{4}-[0-9-]+\.json$/.test(file.slice(prefix.length)) && !referenced.has(file)) {
          try { fileSystem().unlinkSync(root() + '/' + file); }
          catch (error) { if (!isMissingFile(error)) return false; }
        }
      }
      return true;
    } catch (error) { return false; /* damaged candidate: keep its possible files */ }
  }
  function publish(key, slot, value, current, repair) {
    const path = pathFor(key, slot), created = [];
    let overwritten = [];
    try { overwritten = readRefs(key, slot).map((ref) => ref.file); } catch (error) { swept.delete(key); }
    let staged = false;
    try {
      const text = prepareIndex(key, value, repair ? null : current, created);
      staged = true;
      writeVerified(path, text);
      platform().setStorageSync(manifestKey(key), { version: 1, activeSlot: slot });
    } catch (error) {
      // A failed pointer write can be ambiguous. Never delete referenced year
      // files unless the old pointer is confirmed and no index was staged.
      try {
        const pointer = platform().getStorageSync(manifestKey(key));
        if (!pointer || pointer.activeSlot !== slot) {
          if (repair || !current) {
            if (staged && exists(path)) fileSystem().unlinkSync(path);
            created.forEach((file) => { if (exists(file)) fileSystem().unlinkSync(file); });
          } else if (!staged) {
            created.forEach((file) => { if (exists(file)) fileSystem().unlinkSync(file); });
          }
        }
        if (staged && current && pointer && [current.activeSlot, slot].includes(pointer.activeSlot)) {
          if (!collectUnused(key, overwritten)) swept.delete(key);
        }
      } catch (cleanupError) { /* conserve files if outcome unknown */ }
      throw classifyStorageError(error);
    }
    migration.set(key, false);
    if (!collectUnused(key, overwritten)) swept.delete(key);
  }
  function set(key, value) {
    const current = manifest(key);
    if (!current && SLOTS.some((slot) => slotExists(key, slot))) throw new Error('INVALID_LOCAL_MANIFEST');
    if (current && !swept.has(key) && slotExists(key, current.activeSlot) && collectUnused(key)) swept.add(key);
    publish(key, current && current.activeSlot === 0 ? 1 : 0, value, current, false);
  }
  function candidates(key) {
    finishPendingClear();
    return SLOTS.filter((slot) => slotExists(key, slot)).map((slot) => {
      const raw = readSlot(key, slot);
      try { return { slot, text: JSON.stringify(decode(key, raw)) }; }
      catch (error) { return { slot, text: raw }; }
    });
  }
  function captureRecovery(key) {
    finishPendingClear();
    const rawParts = {};
    SLOTS.filter((slot) => slotExists(key, slot)).forEach((slot) => {
      try {
        const raw = readSlot(key, slot);
        decode(key, raw);
      } catch (error) {
        // Preserve any readable partitions of an invalid candidate, even
        // though they cannot yet be used as a reconciled backup.
        try { readRefs(key, slot).forEach((ref) => {
          if (exists(root() + '/' + ref.file)) rawParts[ref.file] = fileSystem().readFileSync(root() + '/' + ref.file, 'utf8');
        }); } catch (ignored) { /* malformed index is preserved as raw text */ }
      }
    });
    return { format: 'QMyToDo.RecoveryEvidence', manifest: platform().getStorageSync(manifestKey(key)) || null,
      capturedAt: new Date().toISOString(), candidates: candidates(key), legacy: platform().getStorageSync(key) || null, rawParts };
  }
  function recover(key, value) {
    finishPendingClear();
    const slot = RECOVERY_SLOTS.find((item) => !slotExists(key, item));
    if (slot === undefined) throw new Error('RECOVERY_SLOTS_EXHAUSTED');
    publish(key, slot, value, null, true);
  }

  function clearTargets(activeSlot) {
    const keptFile = 'qmytodo-main-' + activeSlot + '.json';
    const keys = [STORAGE_KEY, PRE_RESTORE_KEY, manifestKey(PRE_RESTORE_KEY),
      'qmytodo.activeChildId', 'qmytodo.encouragementEnabled'];
    return {
      files: fileSystem().readdirSync(root()).filter((file) => file !== keptFile && FAMILY_FILES.test(file)),
      keys: platform().getStorageInfoSync().keys.filter((key) => keys.includes(key)
        || key.startsWith('qmytodo.pendingDraw.') || key.startsWith('qmytodo.pendingCorrection.local.'))
    };
  }

  function finishPendingClear() {
    const pointer = platform().getStorageSync(manifestKey(STORAGE_KEY));
    if (!pointer || pointer.clearing !== true) return;
    const { activeSlot } = pointer;
    try {
      if (pointer.version !== 1 || !RESET_SLOTS.includes(activeSlot)) throw new Error('INVALID_LOCAL_MANIFEST');
      const snapshot = decode(STORAGE_KEY, readSlot(STORAGE_KEY, activeSlot));
      if (!canPartition(snapshot) || HISTORY_KEYS.some((key) => snapshot[key] && snapshot[key].length > 0)) throw new Error('INVALID_LOCAL_DATA');
      const targets = clearTargets(activeSlot);
      for (const file of targets.files) {
        try { fileSystem().unlinkSync(root() + '/' + file); }
        catch (error) { if (!isMissingFile(error)) throw error; }
      }
      for (const key of targets.keys) platform().removeStorageSync(key);
      platform().setStorageSync(manifestKey(STORAGE_KEY), { version: 1, activeSlot });
      migration.clear();
      swept.clear();
    } catch (error) { throw new Error('LOCAL_CLEAR_INCOMPLETE'); }
  }

  function clearFamilyData(value) {
    const wx = platform(), key = manifestKey(STORAGE_KEY);
    const pointer = wx.getStorageSync(key);
    // A committed clear is safe to resume. An uncommitted attempt may only
    // have written a new empty slot, leaving all previous facts intact.
    const activeSlot = pointer && pointer.clearing === true && RESET_SLOTS.includes(pointer.activeSlot)
      ? pointer.activeSlot : RESET_SLOTS.find((slot) => !pointer || slot !== pointer.activeSlot);
    const stagingPath = pathFor(STORAGE_KEY, activeSlot);
    let stagingStarted = false;
    try {
      clearTargets(activeSlot);
      stagingStarted = true;
      writeVerified(stagingPath, prepareIndex(STORAGE_KEY, value, null, []));
      wx.setStorageSync(key, { version: 1, activeSlot, clearing: true });
    } catch (error) {
      const current = wx.getStorageSync(key);
      if (current && current.clearing === true) throw new Error('LOCAL_CLEAR_INCOMPLETE');
      if (stagingStarted) {
        try { if (exists(stagingPath)) fileSystem().unlinkSync(stagingPath); }
        catch (cleanupError) { /* Only the empty staging file may remain. */ }
      }
      throw classifyStorageError(error);
    }
    finishPendingClear();
  }

  return { get, set, has, candidates, captureRecovery, recover, clearFamilyData, needsMigration: (key) => migration.get(key) === true };
}

module.exports = { createWxFileDriver, STORAGE_KEY, PRE_RESTORE_KEY };
