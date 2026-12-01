const config = require('../../config/index');
const { createLocalRepository } = require('./local-repository');
const { createLocalStateStore, createWxDriver } = require('./local-state');

// Explicit selection, no silent fallback to a second source of truth.
// Phase 2 adds a CloudBaseRepository only after verified migration.
if (config.storageProvider !== 'local') throw new Error('UNSUPPORTED_STORAGE_PROVIDER');
const localStateStore = createLocalStateStore(createWxDriver());
const repository = createLocalRepository(localStateStore);

module.exports = { repository, localStateStore };
