const config = require('../config/index');

function getLocalBusinessDate(timezone = config.timezone, now = new Date()) {
  // Phase 1 supports the configured Asia/Shanghai business date independently
  // of the phone timezone (China is UTC+8 without daylight saving).
  if (timezone !== 'Asia/Shanghai') throw new Error('UNSUPPORTED_TIMEZONE');
  return new Date(now.getTime() + 8 * 60 * 60 * 1000).toISOString().slice(0, 10);
}

module.exports = { getLocalBusinessDate };
