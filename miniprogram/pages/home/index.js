const api = require('../../services/api');
const config = require('../../config/index');

function avatarFor(avatarId) {
  const avatar = config.avatarOptions.find((item) => item.id === avatarId);
  return avatar ? avatar.emoji : '🐻';
}

Page({
  data: {
    loading: true,
    savingTaskId: '',
    children: [],
    activeChildId: '',
    child: null,
    childAvatar: '🐻',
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

  onShow() {
    this.loadHome();
  },

  async loadHome() {
    this.setData({ loading: true, errorMessage: '' });
    try {
      const bootstrap = await api.bootstrap();
      const app = getApp();
      app.globalData.children = bootstrap.children || [];
      app.globalData.familySettings = bootstrap.familySettings || {};
      const savedChildId = wx.getStorageSync('qmytodo.activeChildId');
      const activeChild = (bootstrap.children || []).find((item) => item.childId === savedChildId)
        || (bootstrap.children || [])[0];

      if (!activeChild) throw new Error('家庭中还没有孩子档案');

      this.setData({
        children: (bootstrap.children || []).map((item) => Object.assign({}, item, { avatarEmoji: avatarFor(item.avatarId) })),
        activeChildId: activeChild.childId
      });
      app.globalData.activeChildId = activeChild.childId;
      wx.setStorageSync('qmytodo.activeChildId', activeChild.childId);
      await this.loadDashboard(activeChild.childId);
    } catch (error) {
      this.setData({
        loading: false,
        errorMessage: this.messageForError(error)
      });
    }
  },

  async loadDashboard(childId) {
    try {
      const dashboard = await api.getDashboard(childId);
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
        tasks: dashboard.tasks || [],
        completedCount: (dashboard.tasks || []).filter((item) => item.completed).length,
        taskCount: (dashboard.tasks || []).length,
        taskProgress: (dashboard.tasks || []).length ? Math.round(((dashboard.tasks || []).filter((item) => item.completed).length / (dashboard.tasks || []).length) * 100) : 0,
        points: dashboard.points,
        pointModeLabel: modeLabel,
        checkInModeLabel,
        errorMessage: ''
      });
      const app = getApp();
      app.globalData.activeChildId = childId;
    } catch (error) {
      this.setData({
        loading: false,
        errorMessage: this.messageForError(error)
      });
    }
  },

  onSwitchChild(event) {
    const childId = event.currentTarget.dataset.childId;
    if (!childId || childId === this.data.activeChildId) return;
    this.setData({ activeChildId: childId, loading: true, child: null, tasks: [] });
    wx.setStorageSync('qmytodo.activeChildId', childId);
    this.loadDashboard(childId);
  },

  async onCheckTask(event) {
    const taskId = event.currentTarget.dataset.taskId;
    if (!taskId || this.data.savingTaskId) return;

    this.setData({ savingTaskId: taskId });
    try {
      const requestId = 'req-' + Date.now() + '-' + Math.floor(Math.random() * 100000);
      const result = await api.checkInTask({
        childId: this.data.activeChildId,
        taskId,
        requestId
      });

      wx.showToast({
        title: result.alreadyCompleted ? '这项已经完成啦' : '太棒啦！+1 分',
        icon: 'none'
      });
      await this.loadDashboard(this.data.activeChildId);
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

  onOpenDataBackup() {
    wx.navigateTo({ url: '/pages/data-backup/index' });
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
      INVALID_LOCAL_MANIFEST: '本地数据提交指针异常，请勿清理微信数据',
      FILE_API_UNAVAILABLE: '当前微信版本不支持本地文件，请升级微信',
      UNSUPPORTED_DATA_VERSION: '数据来自更高版本，请升级小程序',
      INVALID_NICKNAME: '昵称请填写 1 到 12 个字符',
      INVALID_AVATAR: '请选择有效头像'
    };
    return messages[code] || '暂时无法加载，请稍后重试';
  }
});
