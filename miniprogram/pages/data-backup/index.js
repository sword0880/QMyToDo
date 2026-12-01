const backup = require('../../services/local-backup');

function call(api, options) {
  return new Promise((resolve, reject) => api(Object.assign({}, options, { success: resolve, fail: reject })));
}

Page({
  data: { busy: false, health: null, healthLabel: '', candidates: [] },
  onShow() { this.refreshHealth(); },
  refreshHealth() {
    const health = backup.getStorageHealth();
    const healthLabel = health.status === 'healthy' ? (health.bytes / 1024).toFixed(1) + ' KB（当前业务快照）' : '当前数据无法正常读取，请勿清除微信数据';
    let candidates = [];
    if (health.status !== 'healthy') { try { candidates = backup.listCandidates(); } catch (error) { /* external backup remains available */ } }
    this.setData({ health, healthLabel, candidates });
  },

  async shareBackup(previous, slot) {
    if (this.data.busy) return;
    this.setData({ busy: true });
    let path;
    let fs;
    try {
      if (!wx.shareFileMessage || !wx.getFileSystemManager) throw new Error('FILE_API_UNAVAILABLE');
      const text = slot !== undefined ? backup.exportCandidate(slot) : previous ? backup.exportPreviousBackup() : backup.exportBackup();
      const filename = 'QMyToDo-backup-' + Date.now() + '.json';
      path = wx.env.USER_DATA_PATH + '/' + filename;
      fs = wx.getFileSystemManager();
      fs.writeFileSync(path, text, 'utf8');
      // User chooses the destination; no automatic external upload.
      await call((options) => wx.shareFileMessage(options), { filePath: path, fileName: filename });
      wx.showToast({ title: '备份已分享', icon: 'success' });
    } catch (error) {
      this.showError(error);
    } finally {
      if (path && fs) {
        try { fs.unlinkSync(path); } catch (error) { /* scratch file only */ }
      }
      this.setData({ busy: false });
    }
  },

  onExport() { return this.shareBackup(false); },
  onExportPrevious() { return this.shareBackup(true); },
  onExportCandidate(event) { return this.shareBackup(false, event.currentTarget.dataset.slot); },
  onShowCandidates() {
    if (this.data.busy) return;
    try { this.setData({ showCandidates: true, candidates: backup.listCandidates() }); } catch (error) { this.showError(error); }
  },

  async onImport() {
    if (this.data.busy) return;
    this.setData({ busy: true });
    try {
      if (!wx.chooseMessageFile || !wx.getFileSystemManager) throw new Error('FILE_API_UNAVAILABLE');
      const selected = await call((options) => wx.chooseMessageFile(options), { count: 1, type: 'file' });
      const file = selected.tempFiles && selected.tempFiles[0];
      if (!file || !file.path) throw new Error('INVALID_BACKUP_FILE');
      if (file.size > backup.MAX_BYTES) throw new Error('BACKUP_TOO_LARGE');
      const text = wx.getFileSystemManager().readFileSync(file.path, 'utf8');
      const info = backup.inspectBackup(text);
      const date = info.exportedAt.slice(0, 10);
      const answer = await call((options) => wx.showModal(options), {
        title: '确认覆盖本机数据？',
        content: '备份日期：' + date + '\n孩子：' + info.children.join('、')
          + '\n打卡 ' + info.completionCount + ' 条，抽奖 ' + info.drawCount
          + ' 条。恢复将替换本机全部家庭数据，不合并；系统会先保留恢复前副本或异常候选证据。',
        confirmText: '确认恢复',
        confirmColor: '#b45309'
      });
      if (!answer.confirm) return;
      backup.restoreBackup(text);
      wx.showToast({ title: '恢复成功', icon: 'success' });
      setTimeout(() => wx.navigateBack(), 350);
    } catch (error) {
      this.showError(error);
    } finally {
      this.setData({ busy: false });
    }
  },

  showError(error) {
    const code = error && (error.message || error.errMsg) || '';
    if (/cancel/i.test(code)) return;
    const messages = {
      INVALID_BACKUP_FILE: '不是有效的 QMyToDo 备份文件',
      INVALID_LOCAL_DATA: '数据异常或积分记录不完整，未覆盖本机数据',
      INVALID_LOCAL_MANIFEST: '提交指针异常，请从候选快照导出或选择有效外部备份恢复',
      LOCAL_ACTIVE_FILE_MISSING: '活动文件缺失，请选择有效备份恢复',
      LOCAL_STORAGE_FULL: '可用空间不足，原已提交数据保留，请释放空间或备份后重试',
      RECOVERY_SLOTS_EXHAUSTED: '异常恢复槽位已用完，请保留数据并导出备份后处理',
      BACKUP_TOO_LARGE: '备份超过当前版本支持的 32 MB，请勿删除原始数据',
      UNSUPPORTED_DATA_VERSION: '备份数据版本不受支持',
      UNSUPPORTED_BACKUP_VERSION: '备份格式版本不受支持，请升级小程序',
      NO_PRE_RESTORE_BACKUP: '尚无恢复前副本',
      FILE_API_UNAVAILABLE: '当前微信版本不支持文件备份，请升级微信'
    };
    wx.showModal({
      title: '操作未完成',
      content: messages[code] || '文件或存储操作失败，请检查微信版本及剩余存储空间后重试。',
      showCancel: false
    });
  }
});
