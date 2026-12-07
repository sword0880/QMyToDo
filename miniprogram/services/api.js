const { repository, storageMode } = require('./repositories/index');
const { isValidDrawRequestId } = require('../domain/draw');

async function drawPrize(options) {
  const childId = String(options && options.childId || '').trim();
  const requestId = String(options && options.requestId || '').trim();
  if (!childId || !isValidDrawRequestId(requestId)) throw new Error('INVALID_DRAW_REQUEST');
  const response = await repository.drawPrize({ childId, requestId, ...(options.payment === undefined ? {} : { payment: options.payment }) });
  const record = response && response.record;
  if (!record || record.childId !== childId || record.requestId !== requestId) {
    throw new Error('INVALID_DRAW_RESPONSE');
  }
  return response;
}

module.exports = {
  storageMode,
  bootstrap: () => repository.bootstrap(),
  getDashboard: (childId) => repository.getDashboard(childId),
  checkInTask: (options) => repository.checkInTask(options),
  getRewards: (childId) => repository.getRewards(childId),
  managePrizes: (options) => repository.managePrizes(options),
  manageTasks: (options) => repository.manageTasks(options),
  setPointMode: (options) => repository.setPointMode(options),
  correction: (options) => repository.correction(options),
  getHistory: (options) => repository.getHistory(options),
  drawPrize,
  updateChildProfile: (options) => repository.updateChildProfile(options)
};
