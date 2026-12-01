const test = require('node:test');
const assert = require('node:assert/strict');
const { randomBytes } = require('node:crypto');
const { createParentPin } = require('../miniprogram/services/parent-pin');

test('PIN lifecycle and retry limit survive recreation of the local service', async () => {
  const storage = new Map();
  let time = 1;
  const wx = {
    getStorageSync: (key) => storage.get(key),
    setStorageSync: (key, value) => storage.set(key, value),
    removeStorageSync: (key) => storage.delete(key),
    getRandomValues({ length, success }) { success({ randomValues: Uint8Array.from(randomBytes(length)).buffer }); }
  };
  const pin = createParentPin(() => wx, () => time);
  assert.equal(pin.isEnabled(), false);
  const code = await pin.setPin({ newPin: '012345' });
  assert.match(code, /^(?:[0-9A-F]{4}-){3}[0-9A-F]{4}$/);
  const record = [...storage.values()][0];
  assert.match(record.pinHash, /^\$2b\$10\$/);
  assert.notEqual(record.recoveryHash, record.pinHash);
  assert.equal(record.pin, undefined);
  assert.equal(record.recoveryCode, undefined);

  const reopened = createParentPin(() => wx, () => time);
  assert.equal(reopened.isEnabled(), true);
  await assert.rejects(reopened.setPin({ newPin: '987654' }), /PARENT_PIN_FORMAT/);
  for (let index = 0; index < 4; index++) {
    await assert.rejects(reopened.unlock('999999'), /PARENT_PIN_WRONG$/);
  }
  await assert.rejects(reopened.unlock('999999'), /PARENT_PIN_LOCKED/);
  await assert.rejects(pin.unlock('012345'), /PARENT_PIN_LOCKED/);
  time += 60_000;
  await reopened.unlock('012345');

  const changed = await reopened.setPin({ currentPin: '012345', newPin: '987654' });
  await assert.rejects(reopened.recover(code, '246810'), /PARENT_PIN_WRONG_RECOVERY/);
  await assert.rejects(reopened.disable('012345'), /PARENT_PIN_WRONG$/);
  const replacement = await pin.recover(changed.replace(/-/g, '').toLowerCase(), '246810');
  assert.notEqual(replacement, changed);
  await pin.disable('246810');
  assert.equal(reopened.isEnabled(), false);
});

test('failed secure randomness and unreadable credential storage do not silently disable a PIN', async () => {
  let stored;
  const pin = createParentPin(() => ({ getStorageSync: () => stored, setStorageSync: (key, value) => { stored = value; } }));
  await assert.rejects(pin.setPin({ newPin: '012345' }), /PARENT_PIN_RANDOM_UNAVAILABLE/);
  assert.equal(stored, undefined);
  stored = { pinHash: 'unexpected' };
  assert.throws(() => pin.isEnabled(), /PARENT_PIN_STORAGE_ERROR/);
});
