const { INDEX_FORMAT, fingerprint, canPartition, splitState, joinState } = require('./year-partition');

// Business facts are partitioned by year. The main dual-slot index is the
// only publish point; changed year files are immutable until no saved index
// references them. Old monolithic snapshots are still readable.
const FILE_NAMES = { 'qmytodo.demo.v1': 'main', 'qmytodo.preRestore.v1': 'pre-restore' };
const SLOTS = Array.from({ length: 10 }, (_, i) => i);

function createWxFileDriver(getWx) {
  const migration = new Map();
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
    return getIndexRefs(key, parse(readSlot(key, slot)));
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
  // Only remove superseded immutable part versions after a successful publish,
  // and only when none of the remaining index slots references them.
  function collectUnused(key, overwrittenRefs) {
    try {
      const referenced = new Set();
      SLOTS.forEach((slot) => readRefs(key, slot).forEach((ref) => referenced.add(ref.file)));
      overwrittenRefs.forEach((ref) => {
        if (!referenced.has(ref.file) && validPartName(key, ref.file, ref.year) && exists(root() + '/' + ref.file)) {
          try { fileSystem().unlinkSync(root() + '/' + ref.file); } catch (error) { /* retained orphan, no business loss */ }
        }
      });
    } catch (error) { /* damaged candidate: conserve files instead of guessing */ }
  }
  function publish(key, slot, value, current, repair) {
    const path = pathFor(key, slot), created = [];
    let overwrittenRefs = [];
    try { overwrittenRefs = readRefs(key, slot); } catch (error) { /* do not delete unknown references */ }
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
      } catch (cleanupError) { /* conserve files if outcome unknown */ }
      throw classifyStorageError(error);
    }
    migration.set(key, false);
    collectUnused(key, overwrittenRefs);
  }
  function set(key, value) {
    const current = manifest(key);
    if (!current && SLOTS.some((slot) => slotExists(key, slot))) throw new Error('INVALID_LOCAL_MANIFEST');
    publish(key, current && current.activeSlot === 0 ? 1 : 0, value, current, false);
  }
  function candidates(key) {
    return SLOTS.filter((slot) => slotExists(key, slot)).map((slot) => {
      const raw = readSlot(key, slot);
      try { return { slot, text: JSON.stringify(decode(key, raw)) }; }
      catch (error) { return { slot, text: raw }; }
    });
  }
  function captureRecovery(key) {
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
    const slot = SLOTS.slice(2).find((item) => !slotExists(key, item));
    if (slot === undefined) throw new Error('RECOVERY_SLOTS_EXHAUSTED');
    publish(key, slot, value, null, true);
  }
  return { get, set, has, candidates, captureRecovery, recover, needsMigration: (key) => migration.get(key) === true };
}

module.exports = { createWxFileDriver };
