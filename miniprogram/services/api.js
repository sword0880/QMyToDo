const config = require('../config/index');
const demoStore = require('./demo-store');

function callCloudFunction(name, data) {
  const app = getApp();
  if (!app.globalData.cloudReady) {
    return Promise.reject(new Error('CLOUD_NOT_READY'));
  }

  return wx.cloud.callFunction({ name, data: data || {} }).then((response) => {
    if (!response || !response.result) {
      throw new Error('EMPTY_CLOUD_RESULT');
    }
    if (response.result.error) {
      throw new Error(response.result.error);
    }
    return response.result;
  });
}

function bootstrap() {
  if (!config.useCloud) return demoStore.bootstrap();
  return callCloudFunction('bootstrap');
}

function getDashboard(childId) {
  if (!config.useCloud) return demoStore.getDashboard(childId);
  return callCloudFunction('getDashboard', { childId });
}

function checkInTask(options) {
  if (!config.useCloud) return demoStore.checkInTask(options);
  return callCloudFunction('checkInTask', options);
}

function getRewards(childId) {
  if (!config.useCloud) return demoStore.getRewards(childId);
  return callCloudFunction('getRewards', { childId });
}

function managePrizes(options) {
  if (!config.useCloud) return demoStore.managePrizes(options);
  return callCloudFunction('managePrizes', options);
}

function drawPrize(options) {
  const childId = String(options && options.childId || '').trim();
  const requestId = String(options && options.requestId || '').trim();
  if (!childId || !requestId || requestId.length > 80 || !/^[A-Za-z0-9._:-]+$/.test(requestId)) {
    return Promise.reject(new Error('INVALID_DRAW_REQUEST'));
  }

  const request = { childId, requestId };
  const result = !config.useCloud
    ? demoStore.drawPrize(request)
    : callCloudFunction('drawPrize', request);

  return result.then((response) => {
    const record = response && response.record;
    if (!record || record.childId !== childId || record.requestId !== requestId) {
      throw new Error('INVALID_DRAW_RESPONSE');
    }
    return response;
  });
}

function updateChildProfile(options) {
  if (!config.useCloud) return demoStore.updateChildProfile(options);
  return callCloudFunction('updateChildProfile', options);
}

module.exports = {
  bootstrap,
  getDashboard,
  checkInTask,
  getRewards,
  managePrizes,
  drawPrize,
  updateChildProfile
};
