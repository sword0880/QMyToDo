const config = require('./config/index');

App({
  globalData: {
    cloudReady: false,
    children: [],
    familySettings: null,
    activeChildId: ''
  },

  onLaunch() {
    if (!config.useCloud) {
      return;
    }

    if (!wx.cloud) {
      console.error('当前微信基础库不支持云开发，请升级微信或基础库。');
      return;
    }

    if (!config.cloudEnvId) {
      console.error('已启用云端模式，但 cloudEnvId 尚未配置。');
      return;
    }

    wx.cloud.init({
      env: config.cloudEnvId,
      traceUser: true
    });
    this.globalData.cloudReady = true;
  }
});
