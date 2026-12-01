const operations = require('./local-operations');
const { assertRepository } = require('./contract');

function createLocalRepository(store) {
  return assertRepository({
    async bootstrap() { return store.query(operations.bootstrap); },
    async getDashboard(childId) { return store.query((state) => operations.getDashboard(state, childId)); },
    async checkInTask(options) { return store.transact((state) => operations.checkInTask(state, options)); },
    async getRewards(childId) { return store.query((state) => operations.getRewards(state, childId)); },
    async managePrizes(options) {
      const execute = (state) => operations.managePrizes(state, options);
      return options.action === 'list' ? store.query(execute) : store.transact(execute);
    },
    async manageTasks(options) {
      const run = (state) => operations.manageTasks(state, options);
      return options.action === 'list' ? store.query(run) : store.transact(run);
    },
    async setPointMode(options) { return store.transact((state) => operations.setPointMode(state, options)); },
    async correction(options) { return store.transact((state) => operations.correction(state, options)); },
    async getHistory(options) { return store.query((state) => operations.getHistory(state, options)); },
    async drawPrize(options) { return store.transact((state) => operations.drawPrize(state, options)); },
    async updateChildProfile(options) { return store.transact((state) => operations.updateChildProfile(state, options)); }
  });
}

module.exports = { createLocalRepository };
