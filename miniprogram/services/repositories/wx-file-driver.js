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
  function manifest(key) {
    if (!cacheHas(manifestKey(key))) return null;
    const value = platform().getStorageSync(manifestKey(key));
    if (!value || value.version !== 1 || ![0, 1].includes(value.activeSlot)) {
      throw new Error('INVALID_LOCAL_MANIFEST');
    }
    return value;
  }
  function slotExists(key, slot) {
    try { fileSystem().accessSync(pathFor(key, slot)); return true; } catch (error) { return false; }
  }
  function has(key) {
    return !!manifest(key) || cacheHas(key) || slotExists(key, 0) || slotExists(key, 1);
  }
  function get(key) {
    const current = manifest(key);
    if (!current) {
      // If files already exist but the pointer is missing, do not guess
      // which snapshot committed or silently load an older cache value.
      if (slotExists(key, 0) || slotExists(key, 1)) throw new Error('INVALID_LOCAL_MANIFEST');
      return platform().getStorageSync(key);
    }
    const text = fileSystem().readFileSync(pathFor(key, current.activeSlot), 'utf8');
    try { return JSON.parse(text); } catch (error) {
      // Preserve readable corrupt bytes for the explicit pre-restore copy;
      // the state validator will reject this value on normal reads.
      return text || { invalidFile: true };
    }
  }
  function set(key, value) {
    const current = manifest(key);
    const nextSlot = current ? 1 - current.activeSlot : 0;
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
      throw error;
    }
  }
  return { get, set, has, needsMigration: (key) => !manifest(key) && cacheHas(key) };
}

module.exports = { createWxFileDriver };
