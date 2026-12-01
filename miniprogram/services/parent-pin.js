const bcrypt = require('../vendor/bcrypt');

const STORAGE_KEY = 'qmytodo.parentPin.v1';
const ATTEMPT_LIMIT = 5;
const LOCKOUT_MS = 60 * 1000;
const COST = 10;
const HASH_PATTERN = /^\$2[aby]\$10\$[./A-Za-z0-9]{53}$/;
const isPin = (value) => typeof value === 'string' && /^[0-9]{6}$/.test(value);

function createParentPin(platform, now = Date.now) {
  let busy = false;

  function read() {
    const value = platform().getStorageSync(STORAGE_KEY);
    if (value === undefined || value === '') return null;
    if (!value || !HASH_PATTERN.test(value.pinHash) || !HASH_PATTERN.test(value.recoveryHash)
      || !Number.isInteger(value.failures) || value.failures < 0 || value.failures >= ATTEMPT_LIMIT
      || !Number.isSafeInteger(value.lockedUntil) || value.lockedUntil < 0) {
      throw new Error('PARENT_PIN_STORAGE_ERROR');
    }
    return value;
  }

  function write(value) {
    platform().setStorageSync(STORAGE_KEY, value);
  }

  function randomBytes(length) {
    return new Promise((resolve, reject) => {
      const device = platform();
      const fail = () => reject(new Error('PARENT_PIN_RANDOM_UNAVAILABLE'));
      if (typeof device.getRandomValues !== 'function') return fail();
      device.getRandomValues({ length, fail, success({ randomValues }) {
        if (!(randomValues instanceof ArrayBuffer) || randomValues.byteLength !== length) return fail();
        resolve(new Uint8Array(randomValues));
      } });
    });
  }

  async function exclusive(operation) {
    if (busy) throw new Error('PARENT_PIN_BUSY');
    busy = true;
    try { return await operation(); }
    finally { busy = false; }
  }

  async function verify(value, credential, hashField) {
    if (value.lockedUntil > now()) throw new Error('PARENT_PIN_LOCKED');
    if (await bcrypt.compare(credential, value[hashField])) {
      if (value.failures || value.lockedUntil) write({ ...value, failures: 0, lockedUntil: 0 });
      return;
    }
    const lockout = value.failures + 1 >= ATTEMPT_LIMIT;
    write({ ...value, failures: lockout ? 0 : value.failures + 1, lockedUntil: lockout ? now() + LOCKOUT_MS : 0 });
    throw new Error(lockout ? 'PARENT_PIN_LOCKED' : hashField === 'pinHash' ? 'PARENT_PIN_WRONG' : 'PARENT_PIN_WRONG_RECOVERY');
  }

  async function save(pin) {
    const bytes = await randomBytes(40);
    const code = Array.from(bytes.subarray(32), (byte) => ('0' + byte.toString(16)).slice(-2)).join('').toUpperCase();
    const makeSalt = (offset) => '$2b$' + COST + '$' + bcrypt.encodeBase64(bytes.subarray(offset, offset + 16), 16);
    const pinHash = await bcrypt.hash(pin, makeSalt(0));
    const recoveryHash = await bcrypt.hash(code, makeSalt(16));
    write({ pinHash, recoveryHash, failures: 0, lockedUntil: 0 });
    return code.match(/.{4}/g).join('-');
  }

  return {
    isEnabled: () => read() !== null,
    unlock(pin) {
      return exclusive(async () => {
        const current = read();
        if (!current) return;
        if (!isPin(pin)) throw new Error('PARENT_PIN_FORMAT');
        await verify(current, pin, 'pinHash');
      });
    },
    setPin({ currentPin, newPin }) {
      return exclusive(async () => {
        if (!isPin(newPin) || (currentPin && !isPin(currentPin))) throw new Error('PARENT_PIN_FORMAT');
        const current = read();
        if (current) {
          if (!isPin(currentPin)) throw new Error('PARENT_PIN_FORMAT');
          await verify(current, currentPin, 'pinHash');
        }
        return save(newPin);
      });
    },
    disable(pin) {
      return exclusive(async () => {
        const current = read();
        if (!current) return;
        if (!isPin(pin)) throw new Error('PARENT_PIN_FORMAT');
        await verify(current, pin, 'pinHash');
        platform().removeStorageSync(STORAGE_KEY);
      });
    },
    recover(recoveryCode, newPin) {
      return exclusive(async () => {
        const current = read();
        if (!current) throw new Error('PARENT_PIN_DISABLED');
        const code = String(recoveryCode || '').replace(/[\s-]/g, '').toUpperCase();
        if (!/^[0-9A-F]{16}$/.test(code)) throw new Error('PARENT_PIN_RECOVERY_FORMAT');
        if (!isPin(newPin)) throw new Error('PARENT_PIN_FORMAT');
        await verify(current, code, 'recoveryHash');
        return save(newPin);
      });
    }
  };
}

const errors = {
  PARENT_PIN_FORMAT: '请输入 6 位数字 PIN',
  PARENT_PIN_MISMATCH: '两次输入的新 PIN 不一致',
  PARENT_PIN_WRONG: 'PIN 不正确，请重试',
  PARENT_PIN_WRONG_RECOVERY: '恢复码不正确，请重试',
  PARENT_PIN_LOCKED: '输错次数过多，请稍后重试（最长等待 1 分钟）',
  PARENT_PIN_RECOVERY_FORMAT: '请输入 16 位恢复码，可省略横线',
  PARENT_PIN_RANDOM_UNAVAILABLE: '当前微信无法生成安全恢复码，请升级微信后重试',
  PARENT_PIN_DISABLED: '家长 PIN 尚未启用'
};

function pinError(error) {
  return errors[error && error.message] || '无法读取或保存家长 PIN，请稍后重试';
}

module.exports = { createParentPin, parentPin: createParentPin(() => wx), pinError };
