const backup = require('../../services/local-backup');
const { parentPage } = require('../../services/parent-page');
const { parentPin, pinError } = require('../../services/parent-pin');
const { getCloudCutover, storageMode, setCloudEnvironment } = require('../../services/repositories/index');

function call(api, options) {
  return new Promise((resolve, reject) => api(Object.assign({}, options, { success: resolve, fail: reject })));
}

Page(parentPage({
  data: { busy: false, health: null, healthLabel: '', candidates: [], annualSource: '', annualFiles: [], annualImportCount: 0,
    pinEnabled: false, confirmingClear: false, clearError: '', cloudEnvId: '', cloudPhase: '', cloudSummary: null },
  onShow() {
    this.refreshHealth();
    this.refreshCloudPhase();
    try { this.setData({ pinEnabled: parentPin.isEnabled() }); }
    catch (error) { this.setData({ pinEnabled: false, clearError: pinError(error) }); }
  },
  refreshCloudPhase() {
    try {
      const { phase, envId } = storageMode();
      this.setData({ cloudPhase: phase, cloudEnvId: envId });
    } catch (error) {
      this.setData({ cloudPhase: 'unavailable', cloudError: '无法核验云端迁移记录，请检查当前版本和环境。' });
    }
  },
  refreshHealth() {
    const health = backup.getStorageHealth();
    let healthLabel = '当前数据无法正常读取，请勿清除微信数据';
    if (health.status === 'healthy') healthLabel = (health.bytes / 1024).toFixed(1) + ' KB（当前业务快照）';
    if (health.code === 'LOCAL_CLEAR_INCOMPLETE') healthLabel = '上次清除尚未完成，请在下方重试';
    let candidates = [];
    if (health.status !== 'healthy') { try { candidates = backup.listCandidates(); } catch (error) { /* external backup remains available */ } }
    this.setData({ health, healthLabel, candidates });
    return health;
  },

  async shareBackup(build, filename = 'QMyToDo-backup-' + Date.now() + '.json') {
    if (!this.data.parentOpen || this.data.busy) return;
    this.setData({ busy: true });
    let path;
    let fs;
    try {
      if (!wx.shareFileMessage || !wx.getFileSystemManager) throw new Error('FILE_API_UNAVAILABLE');
      const text = await build();
      if (this._parentClosed) return;
      path = wx.env.USER_DATA_PATH + '/' + filename;
      fs = wx.getFileSystemManager();
      fs.writeFileSync(path, text, 'utf8');
      // User chooses the destination; no automatic external upload.
      await call((options) => wx.shareFileMessage(options), { filePath: path, fileName: filename });
      if (!this._parentClosed) wx.showToast({ title: '备份已分享', icon: 'success' });
    } catch (error) {
      if (!this._parentClosed) this.showError(error);
    } finally {
      if (path && fs) {
        try { fs.unlinkSync(path); } catch (error) { /* scratch file only */ }
      }
      if (!this._parentClosed) this.setData({ busy: false });
    }
  },

  onExport() { return this.shareBackup(() => backup.exportBackup()); },
  onExportPrevious() { return this.shareBackup(() => backup.exportPreviousBackup()); },
  onExportCandidate(event) { return this.shareBackup(() => backup.exportCandidate(event.currentTarget.dataset.slot)); },
  onExportCloud() {
    if (!this.data.parentOpen || this.data.cloudPhase !== 'active') return;
    return this.shareBackup(() => backup.exportCloudBackup(false), 'QMyToDo-cloud-backup-' + Date.now() + '.json');
  },
  onShowCandidates() {
    if (this.data.busy) return;
    try { this.setData({ showCandidates: true, candidates: backup.listCandidates() }); } catch (error) { this.showError(error); }
  },

  async prepareAnnual(build, source = 'local') {
    if (!this.data.parentOpen || this.data.busy) return;
    this._annualFiles = [];
    this.setData({ busy: true, annualSource: '', annualFiles: [] });
    try {
      const bundle = await build();
      if (this._parentClosed) return;
      this._annualFiles = bundle.files;
      this.setData({ annualSource: source, annualFiles: bundle.files.map((file) => ({ id: file.id, name: file.name, size: (file.bytes / 1024).toFixed(1) + ' KB' })) });
    } catch (error) { if (!this._parentClosed) this.showError(error); }
    finally { if (!this._parentClosed) this.setData({ busy: false }); }
  },
  onPrepareAnnual() { return this.prepareAnnual(() => backup.exportAnnualBackup()); },
  onPrepareCloudAnnual() {
    if (!this.data.parentOpen || this.data.cloudPhase !== 'active') return;
    return this.prepareAnnual(() => backup.exportCloudBackup(true), 'cloud');
  },
  onPrepareAnnualPrevious() { this.prepareAnnual(() => backup.exportAnnualPreviousBackup()); wx.pageScrollTo({ scrollTop: 0, duration: 150 }); },
  onPrepareAnnualCandidate(event) { const slot = event.currentTarget.dataset.slot; this.prepareAnnual(() => backup.exportAnnualCandidate(slot)); wx.pageScrollTo({ scrollTop: 0, duration: 150 }); },
  onShareAnnual(event) {
    const file = (this._annualFiles || []).find((row) => row.id === String(event.currentTarget.dataset.id));
    if (file) return this.shareBackup(() => file.text, file.name);
  },
  onResetAnnualImport() { this._annualImportTexts = []; this.setData({ annualImportCount: 0 }); },
  async onImportAnnual() {
    if (this.data.busy) return;
    this.setData({ busy: true });
    try {
      if (!wx.chooseMessageFile || !wx.getFileSystemManager) throw new Error('FILE_API_UNAVAILABLE');
      const selected = await call((options) => wx.chooseMessageFile(options), { count: 10, type: 'file' });
      const files = selected.tempFiles || [];
      const texts = (this._annualImportTexts || []).slice();
      for (const file of files) {
        if (!file.path || file.size > backup.MAX_BYTES) throw new Error('BACKUP_TOO_LARGE');
        const text = wx.getFileSystemManager().readFileSync(file.path, 'utf8');
        if (!texts.includes(text)) texts.push(text);
      }
      this._annualImportTexts = texts;
      this.setData({ annualImportCount: texts.length });
      let info;
      try { info = backup.inspectAnnualBackup(texts); }
      catch (error) {
        if (error.message === 'ANNUAL_BACKUP_INCOMPLETE') {
          wx.showToast({ title: '尚缺索引或年度文件，请继续选择', icon: 'none' }); return;
        }
        throw error;
      }
      const answer = await call((options) => wx.showModal(options), {
        title: '确认分年备份恢复？',
        content: '孩子：' + info.children.join('、') + '\n打卡 ' + info.completionCount + ' 条，抽奖 ' + info.drawCount
          + ' 条。全部文件对账通过后整库替换，先保留原数据。',
        confirmText: '确认恢复', confirmColor: '#b45309'
      });
      if (!answer.confirm) return;
      backup.restoreAnnualBackup(texts);
      this.onResetAnnualImport();
      wx.showToast({ title: '恢复成功', icon: 'success' });
      setTimeout(() => wx.navigateBack(), 350);
    } catch (error) { this.showError(error); }
    finally { this.setData({ busy: false }); }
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

  onOpenPinSettings() {
    if (!this.data.busy) wx.navigateTo({ url: '/pages/parent-pin/index' });
  },

  onSaveCloudEnvironment(event) {
    if (!this.data.parentOpen || this.data.busy || this.data.cloudPhase) return;
    try {
      setCloudEnvironment(event.detail.value.envId);
      this.refreshCloudPhase();
      this.setData({ cloudError: '' });
    } catch (error) {
      this.setData({ cloudError: error.message === 'INVALID_CLOUD_ENV'
        ? '请输入有效的 CloudBase 环境 ID。' : '保存环境 ID 失败，请稍后重试。' });
    }
  },

  async runCloudOperation(operation, confirmation) {
    if (!this.data.parentOpen || !this.data.cloudEnvId || this.data.busy) return;
    this.setData({ busy: true, cloudError: '' });
    try {
      if (confirmation) {
        const answer = await call((options) => wx.showModal(options), confirmation);
        if (!answer.confirm) return;
      }
      await operation(getCloudCutover());
    } catch (error) {
      const messages = {
        CLOUD_FAMILY_REQUIRED: '当前微信账号还没有云端家庭。',
        CLOUD_FAMILY_EXISTS: '当前微信账号已有云端家庭，可以使用「连接已有云端家庭」。',
        CLOUD_UNAVAILABLE: '云端暂时无法连接，可以稍后重试。',
        CLOUD_ENV_MISMATCH: '当前配置和迁移记录的云环境不一致。',
        CLOUD_IMPORT_SOURCE_MISMATCH: '本机资料与已校验的迁移快照不一致，请检查备份。',
        CLOUD_DRAW_CHANCE_IMPORT_MISMATCH: '云端未核对抽奖机会，请更新云函数后重试迁移。',
        CLOUD_EXPORT_CHANGED: '下载时云端资料有更新，请重试以取得同一版本的数据。',
        CLOUD_RETURN_ALREADY_SAVED: '云端资料已保存到本机，请继续切换。',
        LOCAL_STORAGE_FULL: '本机空间不足，资料未切换，请释放空间后重试。',
        CLOUD_PUBLISH_PENDING: '云端发布结果待确认，请点击继续切换。',
        CLOUD_APP_NOT_CONFIGURED: '云函数 AppID 尚未配置。'
      };
      this.setData({ cloudError: messages[error && error.message] || '云端操作未完成，请检查环境配置或重试。' });
    } finally {
      this.refreshCloudPhase();
      this.setData({ busy: false });
    }
  },

  onStageCloud() {
    const confirmation = this.data.cloudPhase ? null : {
      title: '上传家庭资料到云端？',
      content: '请先导出备份。继续后，本机资料会暂时只读，并上传到 CloudBase 环境 ' + this.data.cloudEnvId + ' 供你核对。',
      confirmText: '已备份'
    };
    return this.runCloudOperation(async (cutover) => {
      const summary = await cutover.stage('migration-' + Date.now() + '-' + Math.floor(Math.random() * 1000000000));
      this.setData({ cloudSummary: summary });
    }, confirmation);
  },

  onPublishCloud() {
    if (!this.data.cloudSummary && this.data.cloudPhase !== 'publishing') return;
    return this.runCloudOperation(async (cutover) => {
      await cutover.publish();
      this.discardBackupSelection();
      this.setData({ cloudSummary: null });
      wx.reLaunch({ url: '/pages/home/index' });
    }, this.data.cloudPhase === 'publishing' ? null : {
      title: '切换到云端家庭？',
      content: '切换后，打卡、积分和抽奖会使用云端资料。旧本机资料可导出查阅。',
      confirmText: '确认切换'
    });
  },

  onCancelCloud() {
    return this.runCloudOperation(async (cutover) => {
      await cutover.cancel();
      this.setData({ cloudSummary: null });
    });
  },

  onConnectCloud() {
    return this.runCloudOperation(async (cutover) => {
      await cutover.connectExisting();
      this.discardBackupSelection();
      wx.reLaunch({ url: '/pages/home/index' });
    }, {
      title: '连接已有云端家庭？',
      content: '使用当前微信账号已保存的云端家庭。此设备的旧资料会保留为只读副本，两份资料不会合并。',
      confirmText: '连接云端'
    });
  },

  onReturnOffline() {
    const continuation = this.data.cloudPhase === 'returning';
    return this.runCloudOperation(async (cutover) => {
      await cutover.returnOffline();
      this.discardBackupSelection();
      wx.reLaunch({ url: '/pages/home/index' });
    }, continuation ? null : {
      title: '切换到离线模式？',
      content: '需要联网下载并核对云端家庭资料。切换后，这台手机的新记录会保存在本机。',
      confirmText: '切换离线'
    });
  },

  onCancelReturn() {
    return this.runCloudOperation((cutover) => cutover.cancelReturn());
  },

  onStartClear() {
    if (this.data.parentOpen && this.data.pinEnabled && !this.data.cloudPhase && !this.data.busy) {
      this.setData({ confirmingClear: true, clearError: '' });
    }
  },

  onCancelClear() {
    if (!this.data.busy) this.setData({ confirmingClear: false, clearError: '' });
  },

  async onClearFamilyData(event) {
    if (!this.data.parentOpen || !this.data.pinEnabled || !this.data.confirmingClear || this.data.busy) return;
    const pin = event.detail.value.currentPin;
    this.setData({ busy: true, clearError: '' });
    try {
      const answer = await call((options) => wx.showModal(options), {
        title: '确定清除两位孩子的全部资料？',
        content: '这会删除本机家庭资料和恢复副本，并恢复默认示例。此操作无法撤销。',
        confirmText: '清除资料', confirmColor: '#A33737'
      });
      if (!answer.confirm) {
        this.setData({ confirmingClear: false });
        return;
      }
      await backup.clearFamilyData(pin);
      this.finishClear();
    } catch (error) {
      const code = error && error.message || '';
      if (code === 'LOCAL_CLEAR_INCOMPLETE') {
        this.discardBackupSelection();
        if (this.refreshHealth().status === 'healthy') this.finishClear();
        else this.setData({ clearError: '清除尚未完成，请重试完成本机清理' });
      } else {
        this.setData({ clearError: code === 'PARENT_PIN_REQUIRED' ? '请先设置家长 PIN'
          : code.startsWith('PARENT_PIN_') ? pinError(error) : '未能清除资料，原资料仍保留。请重试。' });
      }
    } finally { this.setData({ busy: false }); }
  },

  discardBackupSelection() {
    this._annualFiles = [];
    this._annualImportTexts = [];
    this.setData({ annualSource: '', annualFiles: [], annualImportCount: 0, showCandidates: false, candidates: [] });
  },

  finishClear() {
    this.discardBackupSelection();
    this.setData({ confirmingClear: false });
    wx.reLaunch({ url: '/pages/home/index', success: () => wx.showToast({ title: '全部资料已清除', icon: 'success' }),
      fail: () => { this.refreshHealth(); this.setData({ clearError: '资料已清除，请返回首页' }); } });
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
      BACKUP_TOO_LARGE: '单个备份超过 32 MB，请使用分年备份；请勿删除原始数据',
      ANNUAL_BACKUP_MIXED_BATCH: '不能混用不同备份批次，请清空选择并重新选取',
      INVALID_ANNUAL_BACKUP: '年度文件、索引或校验不匹配，未恢复任何数据',
      ANNUAL_BACKUP_INCOMPLETE: '需要同一批次索引和全部年度文件',
      LOCAL_ACTIVE_PARTITION_INVALID: '年度历史文件损坏，请从有效备份恢复',
      LOCAL_CLEAR_INCOMPLETE: '请先完成上次的本机资料清除',
      UNSUPPORTED_DATA_VERSION: '备份数据版本不受支持',
      UNSUPPORTED_BACKUP_VERSION: '备份格式版本不受支持，请升级小程序',
      NO_PRE_RESTORE_BACKUP: '尚无恢复前副本',
      CLOUD_UNAVAILABLE: '云端暂时无法连接，请检查网络后重试',
      CLOUD_EXPORT_CHANGED: '下载期间云端资料有更新，请重试以取得同一版本的备份',
      CLOUD_CUTOVER_NOT_ACTIVE: '请先连接云端家庭，再导出云端备份',
      CLOUD_CUTOVER_BUSY: '另一项存储操作正在进行，请稍后重试',
      INVALID_CLOUD_RESPONSE: '云端资料校验失败，无法生成备份。请稍后重试',
      FILE_API_UNAVAILABLE: '当前微信版本不支持文件备份，请升级微信'
    };
    wx.showModal({
      title: '操作未完成',
      content: messages[code] || '文件或存储操作失败，请检查微信版本及剩余存储空间后重试。',
      showCancel: false
    });
  }
}));
