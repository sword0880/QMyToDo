// Operation-level Repository: one command = one business transaction.
// All methods return Promises and reject on failure. A successful command
// means the whole operation was persisted, not just its first write.
const METHODS = Object.freeze([
  'bootstrap', 'getDashboard', 'checkInTask', 'getRewards',
  'managePrizes', 'drawPrize', 'updateChildProfile', 'manageTasks', 'setPointMode', 'correction', 'getHistory'
]);

function assertRepository(repository) {
  METHODS.forEach((name) => {
    if (!repository || typeof repository[name] !== 'function') {
      throw new Error('INVALID_REPOSITORY: ' + name);
    }
  });
  return repository;
}

module.exports = { METHODS, assertRepository };
