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
  if (!config.useCloud) return demoStore.drawPrize(options);
  return callCloudFunction('drawPrize', options);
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
