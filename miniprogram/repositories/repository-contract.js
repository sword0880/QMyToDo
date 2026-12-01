const REQUIRED_METHODS = ['load', 'save', 'exportBackup', 'importBackup'];

function assertRepository(repository) {
  const missing = REQUIRED_METHODS.filter((name) => (
    !repository || typeof repository[name] !== 'function'
  ));
  if (missing.length) throw new Error('INVALID_REPOSITORY: ' + missing.join(', '));
  return repository;
}

module.exports = { REQUIRED_METHODS, assertRepository };
