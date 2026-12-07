const api = require('../../services/api');
const config = require('../../config/index');
const { createEncouragement, VOICE_PREFERENCE } = require('../../services/encouragement');

const VERSION_CHANNELS = new Map([['develop', '开发版'], ['trial', '体验版'], ['release', '正式版']]);

function avatarImageFor(avatarId) {
  const avatar = config.avatarOptions.find((item) => item.id === avatarId);
  return avatar ? avatar.image : config.avatarOptions[0].image;
}

function avatarFor(avatarId) {
  const avatar = config.avatarOptions.find((item) => item.id === avatarId);
  return avatar ? avatar.emoji : '🐻';
}

Page({
  data: {
    loading: true,
    appVersion: config.buildVersion,
    versionLabel: '构建版本',
    versionChannel: '',
    savingTaskId: '',
    children: [],
    activeChildId: '',
    child: null,
    childAvatar: '🐑', childAvatarImage: avatarImageFor('sheep'),
    encouragementEnabled: true,
    tasks: [],
    points: {
      points: 0,
      threshold: 10,
      remaining: 10,
      progress: 0,
      canDraw: false
    },
    pointModeLabel: '累计积分',
    checkInModeLabel: '家长代打卡',
    errorMessage: ''
  },

  onLoad() {
    let account;
    try {
      if (typeof wx.getAccountInfoSync !== 'function') return;
      account = wx.getAccountInfoSync();
    } catch (error) { return; }
    const miniProgram = account && account.miniProgram;
    if (!miniProgram) return;

    const reportedVersion = typeof miniProgram.version === 'string' ? miniProgram.version.trim() : '';
    this.setData({
      appVersion: reportedVersion || config.buildVersion,
      versionLabel: reportedVersion ? '小程序版本' : '构建版本',
      versionChannel: VERSION_CHANNELS.get(miniProgram.envVersion) || ''
    });
  },

  onShow() {
    this._homeHidden = false;
    try { this.setData({ encouragementEnabled: wx.getStorageSync(VOICE_PREFERENCE) !== false }); }
    catch (error) { /* A voice preference failure should not affect check-ins. */ }
    this.loadHome();
  },

  onHide() {
    this._homeHidden = true;
    if (this._encouragement) this._encouragement.stop();
  },

  onUnload() { this.onHide(); },

  onToggleEncouragement() {
    const enabled = !this.data.encouragementEnabled;
    try {
      wx.setStorageSync(VOICE_PREFERENCE, enabled);
      this.setData({ encouragementEnabled: enabled });
      if (!enabled && this._encouragement) this._encouragement.stop();
    } catch (error) { wx.showToast({ title: '无法保存语音设置', icon: 'none' }); }
  },

  async loadHome() {
    const token = (this._loadToken || 0) + 1; this._loadToken = token;
    this.setData({ loading: true, errorMessage: '' });
    try {
      const bootstrap = await api.bootstrap();
      if (token !== this._loadToken) return;
      const app = getApp();
      app.globalData.children = bootstrap.children || [];
      app.globalData.familySettings = bootstrap.familySettings || {};
      const savedChildId = wx.getStorageSync('qmytodo.activeChildId');
      const activeChild = (bootstrap.children || []).find((item) => item.childId === savedChildId)
        || (bootstrap.children || [])[0];

      if (!activeChild) throw new Error('家庭中还没有孩子档案');

      this.setData({
        children: (bootstrap.children || []).map((item) => Object.assign({}, item, { avatarEmoji: avatarFor(item.avatarId), avatarImage: avatarImageFor(item.avatarId) })),
        activeChildId: activeChild.childId
      });
      app.globalData.activeChildId = activeChild.childId;
      wx.setStorageSync('qmytodo.activeChildId', activeChild.childId);
      await this.loadDashboard(activeChild.childId);
    } catch (error) {
      if (token !== this._loadToken) return;
      this.setData({
        loading: false,
        errorMessage: this.messageForError(error)
      });
    }
  },

  async loadDashboard(childId) {
    const token = (this._loadToken || 0) + 1; this._loadToken = token;
    try {
      const dashboard = await api.getDashboard(childId);
      if (token !== this._loadToken || childId !== this.data.activeChildId) return;
      const settings = dashboard.familySettings || {};
      const child = dashboard.child;
      const modeLabel = settings.pointMode === 'daily' ? '今日积分' : '累计积分';
      const checkInModeLabel = {
        parent_only: '家长代打卡',
        child_only: '孩子自主打卡',
        both: '双方均可打卡'
      }[child.checkInMode] || '家长代打卡';

      this.setData({
        loading: false,
        activeChildId: childId,
        child,
        childAvatar: avatarFor(child.avatarId),
        childAvatarImage: avatarImageFor(child.avatarId),
        tasks: dashboard.tasks || [],
        completedCount: (dashboard.tasks || []).filter((item) => item.completed).length,
        taskCount: (dashboard.tasks || []).length,
        taskProgress: (dashboard.tasks || []).length ? Math.round(((dashboard.tasks || []).filter((item) => item.completed).length / (dashboard.tasks || []).length) * 100) : 0,
        points: dashboard.points,
        drawChances: dashboard.drawChances || 0,
        pointModeLabel: modeLabel,
        pendingPointMode: settings.pendingPointMode || null,
        checkInModeLabel,
        errorMessage: ''
      });
      const app = getApp();
      app.globalData.activeChildId = childId;
    } catch (error) {
      if (token !== this._loadToken) return;
      this.setData({
        loading: false,
        errorMessage: this.messageForError(error)
      });
    }
  },

  onSwitchChild(event) {
    const childId = event.currentTarget.dataset.childId;
    if (!childId || childId === this.data.activeChildId || this.data.savingTaskId) return;
    this.setData({ activeChildId: childId, loading: true, child: null, tasks: [] });
    wx.setStorageSync('qmytodo.activeChildId', childId);
    this.loadDashboard(childId);
  },

  async onCheckTask(event) {
    const taskId = event.currentTarget.dataset.taskId;
    if (!taskId || this.data.savingTaskId || this.data.loading) return;
    const childId = this.data.activeChildId;

    this.setData({ savingTaskId: taskId });
    try {
      const requestId = 'req-' + Date.now() + '-' + Math.floor(Math.random() * 100000);
      const result = await api.checkInTask({
        childId,
        taskId,
        requestId
      });

      if (!this._homeHidden) {
        let title = '这项已经完成啦';
        if (result.reversed) title = '这次记录已被家长冲正';
        else if (!result.alreadyCompleted) {
          if (!this._encouragement) this._encouragement = createEncouragement(() => wx);
          const clip = this._encouragement.next();
          title = clip.text + ' +1 分';
          if (this.data.encouragementEnabled) this._encouragement.play(clip);
        }
        wx.showToast({ title, icon: 'none' });
      }
      if (this.data.activeChildId === childId) await this.loadDashboard(childId);
    } catch (error) {
      wx.showToast({ title: this.messageForError(error), icon: 'none' });
    } finally {
      this.setData({ savingTaskId: '' });
    }
  },

  onOpenChildSettings() {
    if (!this.data.activeChildId) return;
    wx.navigateTo({
      url: '/pages/child-settings/index?childId=' + this.data.activeChildId
    });
  },

  onOpenRewards() {
    if (!this.data.activeChildId) return;
    wx.navigateTo({
      url: '/pages/rewards/index?childId=' + this.data.activeChildId
    });
  },

  onOpenTaskManagement() {
    wx.navigateTo({ url: '/pages/task-management/index' });
  },

  onOpenHistory() {
    if (this.data.activeChildId && !this.data.savingTaskId) wx.navigateTo({ url: '/pages/history/index?childId=' + this.data.activeChildId });
  },

  onOpenFamilySettings() {
    if (this.data.activeChildId && !this.data.savingTaskId) wx.navigateTo({ url: '/pages/prize-management/index?childId=' + this.data.activeChildId });
  },

  onOpenDataBackup() {
    wx.navigateTo({ url: '/pages/data-backup/index' });
  },

  onOpenParentPin() {
    wx.navigateTo({ url: '/pages/parent-pin/index' });
  },

  onPullDownRefresh() {
    const childId = this.data.activeChildId;
    if (childId) {
      this.loadDashboard(childId).finally(() => wx.stopPullDownRefresh());
    } else {
      this.loadHome().finally(() => wx.stopPullDownRefresh());
    }
  },

  messageForError(error) {
    const code = error && error.message ? error.message : String(error || '');
    const messages = {
      CHILD_NOT_FOUND: '没有找到这个孩子档案',
      TASK_NOT_FOUND: '任务不存在或已停用',
      CHILD_BINDING_REQUIRED: '孩子自主打卡需要先完成家长授权绑定',
      CHILD_ACCESS_DENIED: '当前微信身份没有这个孩子的访问权限',
      CHECK_IN_FORBIDDEN: '当前打卡模式不允许此身份操作',
      TASK_NOT_AVAILABLE: '任务不存在或已停用',
      TASK_NOT_ASSIGNED_TO_CHILD: '这项任务不属于当前孩子',
      INVALID_LOCAL_DATA: '本地数据异常，请使用数据备份页恢复有效备份',
      INVALID_LOCAL_MANIFEST: '本地数据提交指针异常，请进入备份恢复页选择有效备份',
      LOCAL_ACTIVE_FILE_MISSING: '活动数据文件缺失，请进入备份恢复页',
      LOCAL_ACTIVE_PARTITION_INVALID: '年度历史文件异常，请进入备份恢复页',
      LOCAL_CLEAR_INCOMPLETE: '上次清除尚未完成，请进入数据备份与恢复页重试',
      LOCAL_MIGRATION_READ_ONLY: '云端迁移期间，本机资料暂时只读',
      CLOUD_UNAVAILABLE: '暂时无法连接云端家庭，请检查网络后重试',
      CLOUD_FAMILY_MISMATCH: '当前微信账号与已切换的家庭不一致',
      CLOUD_ENV_MISMATCH: '当前版本的云环境与已切换的家庭不一致',
      CLOUD_RETURN_IN_PROGRESS: '正在切换到离线模式，请进入数据备份与恢复继续操作',
      LOCAL_STORAGE_FULL: '本地空间不足，已保存数据不受影响，请及时备份',
      FILE_API_UNAVAILABLE: '当前微信版本不支持本地文件，请升级微信',
      UNSUPPORTED_DATA_VERSION: '数据来自更高版本，请升级小程序',
      INVALID_NICKNAME: '昵称请填写 1 到 12 个字符',
      INVALID_AVATAR: '请选择有效头像'
    };
    return messages[code] || '暂时无法加载，请稍后重试';
  }
});
