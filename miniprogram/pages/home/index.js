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
    points: { points: 0, threshold: 10, remaining: 10, progress: 0, canDraw: false },
    pointModeLabel: '累计积分',
    checkInModeLabel: '家长代打卡',
    errorMessage: ''
  },

  onLoad() {
    this.loadHome();
  },

  onShow() {
    if (this.data.activeChildId) this.loadHome();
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
      this.setData({ loading: false, errorMessage: this.messageForError(error) });
    }
  },

  async loadDashboard(childId) {
    try {
      const dashboard = await api.getDashboard(childId);
      const child = dashboard.child;
      const tasks = dashboard.tasks || [];
      const completedCount = tasks.filter((item) => item.completed).length;
      this.setData({
        loading: false,
        activeChildId: childId,
        child,
        childAvatar: avatarFor(child.avatarId),
        tasks,
        completedCount,
        taskCount: tasks.length,
        taskProgress: tasks.length ? Math.round((completedCount / tasks.length) * 100) : 0,
        points: dashboard.points,
        pointModeLabel: dashboard.familySettings.pointMode === 'daily' ? '今日积分' : '累计积分',
        checkInModeLabel: '家长代打卡',
        errorMessage: ''
      });
      getApp().globalData.activeChildId = childId;
    } catch (error) {
      this.setData({ loading: false, errorMessage: this.messageForError(error) });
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
      const result = await api.checkInTask({ childId: this.data.activeChildId, taskId, requestId });
      wx.showToast({ title: result.alreadyCompleted ? '这项已经完成啦' : '太棒啦！+1 分', icon: 'none' });
      await this.loadDashboard(this.data.activeChildId);
    } catch (error) {
      wx.showToast({ title: this.messageForError(error), icon: 'none' });
    } finally {
      this.setData({ savingTaskId: '' });
    }
  },

  onOpenChildSettings() {
    if (!this.data.activeChildId) return;
    wx.navigateTo({ url: '/pages/child-settings/index?childId=' + this.data.activeChildId });
  },

  onOpenFamilySettings() {
    wx.navigateTo({ url: '/pages/family-settings/index' });
  },

  onPullDownRefresh() {
    const childId = this.data.activeChildId;
    const task = childId ? this.loadDashboard(childId) : this.loadHome();
    task.finally(() => wx.stopPullDownRefresh());
  },

  messageForError(error) {
    const code = error && error.message ? error.message : String(error || '');
    const messages = {
      CHILD_NOT_FOUND: '没有找到这个孩子档案',
      TASK_NOT_FOUND: '任务不存在或已停用',
      CHECK_IN_FORBIDDEN: '当前打卡方式不允许此操作',
      TASK_NOT_ASSIGNED_TO_CHILD: '这项任务不属于当前孩子',
      INVALID_NICKNAME: '昵称请填写 1 到 12 个字符',
      INVALID_AVATAR: '请选择有效头像',
      UNSUPPORTED_DATA_VERSION: '本机数据版本较新，请先更新小程序'
    };
    return messages[code] || '暂时无法加载，请稍后重试';
  }
});
