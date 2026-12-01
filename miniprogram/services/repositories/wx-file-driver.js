// Large business snapshots live in the Mini Program's persistent user-file
// directory. Only a tiny commit pointer lives in wx storage. Each write stages
// the inactive file, verifies it, and then publishes the pointer.
const FILE_NAMES = {
  'qmytodo.demo.v1': 'main',
  'qmytodo.preRestore.v1': 'pre-restore'
};

function createWxFileDriver(getWx) {
  const manifestKey = (key) => 'qmytodo.file-manifest.v1.' + nameFor(key);
  function nameFor(key) {
    if (!Object.prototype.hasOwnProperty.call(FILE_NAMES, key)) throw new Error('UNKNOWN_LOCAL_STORAGE_KEY');
    return FILE_NAMES[key];
  }
  function platform() {
    const wx = getWx();
    if (!wx || !wx.env || !wx.env.USER_DATA_PATH || !wx.getFileSystemManager) {
      throw new Error('FILE_API_UNAVAILABLE');
    }
    return wx;
  }
  function pathFor(key, slot) {
    return platform().env.USER_DATA_PATH + '/qmytodo-' + nameFor(key) + '-' + slot + '.json';
  }
  function fileSystem() { return platform().getFileSystemManager(); }
  function cacheHas(key) {
    const wx = platform();
    const value = wx.getStorageSync(key);
    return (value !== undefined && value !== null && value !== '')
      || (typeof wx.getStorageInfoSync === 'function' && wx.getStorageInfoSync().keys.includes(key));
  }
  const SLOTS = Array.from({ length: 10 }, (_, i) => i);
  function manifest(key) {
    if (!cacheHas(manifestKey(key))) return null;
    const value = platform().getStorageSync(manifestKey(key));
    if (!value || value.version !== 1 || !SLOTS.includes(value.activeSlot)) {
      throw new Error('INVALID_LOCAL_MANIFEST');
    }
    return value;
  }
  function slotExists(key, slot) {
    try { fileSystem().accessSync(pathFor(key, slot)); return true; } catch (error) {
      const text = String(error && (error.errMsg || error.message) || error || '');
      if (/ENOENT|not.found|no such file|not exist|不存在/i.test(text)) return false;
      throw error;
    }
  }
  function has(key) {
    return !!manifest(key) || cacheHas(key) || SLOTS.some((slot) => slotExists(key, slot));
  }
  function get(key) {
    const current = manifest(key);
    if (!current) {
      // If files already exist but the pointer is missing, do not guess
      // which snapshot committed or silently load an older cache value.
      if (SLOTS.some((slot) => slotExists(key, slot))) throw new Error('INVALID_LOCAL_MANIFEST');
      return platform().getStorageSync(key);
    }
    if (!slotExists(key, current.activeSlot)) throw new Error('LOCAL_ACTIVE_FILE_MISSING');
    const text = fileSystem().readFileSync(pathFor(key, current.activeSlot), 'utf8');
    try { return JSON.parse(text); } catch (error) {
      // Preserve readable corrupt bytes for the explicit pre-restore copy;
      // the state validator will reject this value on normal reads.
      return text || { invalidFile: true };
    }
  }
  function set(key, value) {
    const current = manifest(key);
    if (!current && SLOTS.some((slot) => slotExists(key, slot))) throw new Error('INVALID_LOCAL_MANIFEST');
    const nextSlot = current && current.activeSlot === 0 ? 1 : 0;
    const path = pathFor(key, nextSlot);
    const fs = fileSystem();
    const text = JSON.stringify(value);
    try {
      fs.writeFileSync(path, text, 'utf8');
      if (fs.readFileSync(path, 'utf8') !== text) throw new Error('LOCAL_FILE_VERIFICATION_FAILED');
      platform().setStorageSync(manifestKey(key), { version: 1, activeSlot: nextSlot });
    } catch (error) {
      // On a failed initial commit, clean up the unpublished scratch slot
      // only when we can verify there is no published pointer.
      if (!current) {
        try { if (!manifest(key)) fs.unlinkSync(path); } catch (cleanupError) { /* fail closed on next load */ }
      }
      throw classifyStorageError(error);
    }
  }
  function classifyStorageError(error) {
    const text = String(error && (error.errMsg || error.message) || error || '');
    if (/quota|no space|not enough space|storage.*limit|size.*limit|exceed.*size|disk full|ENOSPC|空间不足|超出.*限制/i.test(text)) return new Error('LOCAL_STORAGE_FULL');
    return error;
  }
  function candidates(key) {
    return SLOTS.filter((slot) => slotExists(key, slot)).map((slot) => {
      const text = fileSystem().readFileSync(pathFor(key, slot), 'utf8');
      return { slot, text };
    });
  }
  function captureRecovery(key) {
    return { format: 'QMyToDo.RecoveryEvidence', manifest: platform().getStorageSync(manifestKey(key)) || null,
      capturedAt: new Date().toISOString(), candidates: candidates(key), legacy: platform().getStorageSync(key) || null };
  }
  // Only the explicit, validated restore workflow may use a fresh emergency
  // slot. Neither old slot nor the invalid manifest is modified until publish.
  function recover(key, value) {
    const slot = SLOTS.slice(2).find((item) => !slotExists(key, item));
    if (slot === undefined) throw new Error('RECOVERY_SLOTS_EXHAUSTED');
    const path = pathFor(key, slot), fs = fileSystem(), text = JSON.stringify(value);
    try {
      fs.writeFileSync(path, text, 'utf8');
      if (fs.readFileSync(path, 'utf8') !== text) throw new Error('LOCAL_FILE_VERIFICATION_FAILED');
      platform().setStorageSync(manifestKey(key), { version: 1, activeSlot: slot });
    } catch (error) {
      try {
        const pointer = platform().getStorageSync(manifestKey(key));
        if (!pointer || pointer.activeSlot !== slot) fs.unlinkSync(path);
      } catch (cleanupError) { /* preserve evidence if outcome is unclear */ }
      throw classifyStorageError(error);
    }
  }
  return { get, set, has, candidates, captureRecovery, recover, needsMigration: (key) => !manifest(key) && cacheHas(key) };
}

module.exports = { createWxFileDriver };
