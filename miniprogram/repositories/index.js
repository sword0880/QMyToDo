const { assertRepository } = require('./repository-contract');
const { createLocalRepository } = require('./local-repository');

let activeRepository = null;

function getRepository() {
  if (!activeRepository) activeRepository = assertRepository(createLocalRepository());
  return activeRepository;
}

function configureRepository(repository) {
  activeRepository = assertRepository(repository);
}

function resetRepository() {
  activeRepository = null;
}

module.exports = { getRepository, configureRepository, resetRepository };
