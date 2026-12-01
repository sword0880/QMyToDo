const api = require('../../services/api');

Page({
  data: {
    loading: true,
    saving: false,
    backupBusy: false,
    pointMode: 'cumulative',
    drawStyle: 'chest',
    pointModes: [
      { value: 'cumulative', title: '累计积分', description: '所有日期的积分累计，达到 10 分获得抽奖资格。' },
      { value: 'daily', title: '每日积分', description: '每天重新计算，当天达到 7 分获得抽奖资格。' }
    ],
    drawStyles: [
      { value: 'chest', title: '神秘宝箱', description: '以宝箱形式展示抽奖结果。' },
      { value: 'wheel', title: '幸运转盘', description: '以转盘形式展示抽奖结果。' }
    ]
  },

  async onShow() {
    try {
      const data = await api.bootstrap();
      const settings = data.familySettings || {};
      this.setData({
        loading: false,
        pointMode: settings.pointMode || 'cumulative',
        drawStyle: settings.drawStyle || 'chest'
      });
    } catch (error) {
      this.setData({ loading: false });
      wx.showToast({ title: '读取设置失败', icon: 'none' });
    }
  },

  async saveSettings(patch) {
    if (this.data.saving) return;
    this.setData({ saving: true });
    try {
      const settings = await api.updateFamilySettings(patch);
      this.setData({ pointMode: settings.pointMode, drawStyle: settings.drawStyle });
      wx.showToast({ title: '设置已保存', icon: 'success' });
    } catch (error) {
      wx.showToast({ title: '保存失败，请重试', icon: 'none' });
    } finally {
      this.setData({ saving: false });
    }
  },

  onSelectPointMode(event) {
    const pointMode = event.currentTarget.dataset.value;
    if (pointMode && pointMode !== this.data.pointMode) this.saveSettings({ pointMode });
  },

  onSelectDrawStyle(event) {
    const drawStyle = event.currentTarget.dataset.value;
    if (drawStyle && drawStyle !== this.data.drawStyle) this.saveSettings({ drawStyle });
  },

  onOpenTaskSettings() {
    wx.navigateTo({ url: '/pages/task-settings/index' });
  },

  async onExportBackup() {
    if (this.data.backupBusy) return;
    this.setData({ backupBusy: true });
    try {
      const content = await api.exportBackup();
      const fileName = 'QMyToDo-backup-' + Date.now() + '.json';
      const filePath = wx.env.USER_DATA_PATH + '/' + fileName;
      await new Promise((resolve, reject) => {
        wx.getFileSystemManager().writeFile({
          filePath, data: content, encoding: 'utf8', success: resolve, fail: reject
        });
      });
      if (typeof wx.shareFileMessage === 'function') {
        await new Promise((resolve) => {
          wx.shareFileMessage({
            filePath, fileName,
            success: () => {
              wx.showToast({ title: '备份文件已分享', icon: 'none' });
              resolve();
            },
            fail: () => this.copyBackupText(content).then(resolve)
          });
        });
      } else {
        await this.copyBackupText(content);
      }
    } catch (error) {
      wx.showToast({ title: '导出备份失败', icon: 'none' });
    } finally {
      this.setData({ backupBusy: false });
    }
  },

  copyBackupText(content) {
    return new Promise((resolve) => {
      wx.setClipboardData({
        data: content,
        success: () => wx.showModal({
          title: '备份内容已复制',
          content: '请将剪贴板中的 JSON 内容保存到安全位置。恢复时选择备份文件。',
          showCancel: false,
          complete: resolve
        }),
        fail: () => {
          wx.showToast({ title: '备份导出失败', icon: 'none' });
          resolve();
        }
      });
    });
  },

  onImportBackup() {
    if (this.data.backupBusy) return;
    if (typeof wx.chooseMessageFile !== 'function') {
      wx.showToast({ title: '当前微信版本不支持选择备份文件', icon: 'none' });
      return;
    }
    this.setData({ backupBusy: true });
    wx.chooseMessageFile({
      count: 1,
      type: 'file',
      extension: ['json'],
      success: (result) => {
        const file = result.tempFiles && result.tempFiles[0];
        if (!file) {
          this.setData({ backupBusy: false });
          return;
        }
        wx.getFileSystemManager().readFile({
          filePath: file.path || file.tempFilePath,
          encoding: 'utf8',
          success: (readResult) => {
            wx.showModal({
              title: '恢复本地备份',
              content: '导入备份会替换当前手机上的全部 QMyToDo 数据。建议先导出当前数据。是否继续？',
              confirmText: '恢复备份',
              confirmColor: '#D58A54',
              success: async (modalResult) => {
                if (!modalResult.confirm) {
                  this.setData({ backupBusy: false });
                  return;
                }
                try {
                  await api.importBackup(readResult.data);
                  wx.showToast({ title: '备份恢复成功', icon: 'success' });
                  setTimeout(() => wx.reLaunch({ url: '/pages/home/index' }), 500);
                } catch (error) {
                  const message = error && error.message === 'UNSUPPORTED_DATA_VERSION'
                    ? '备份版本较新，请升级小程序后再恢复'
                    : '备份文件无效，当前数据未更改';
                  wx.showModal({ title: '恢复失败', content: message, showCancel: false });
                } finally {
                  this.setData({ backupBusy: false });
                }
              },
              fail: () => this.setData({ backupBusy: false })
            });
          },
          fail: () => {
            this.setData({ backupBusy: false });
            wx.showToast({ title: '读取备份文件失败', icon: 'none' });
          }
        });
      },
      fail: () => this.setData({ backupBusy: false })
    });
  }
});
