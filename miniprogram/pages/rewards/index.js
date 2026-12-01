const api = require('../../services/api');

function wait(milliseconds) {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

function makeRequestId() {
  return 'draw-' + Date.now() + '-' + Math.floor(Math.random() * 1000000000);
}

Page({
  data: {
    loading: true,
    child: null,
    childId: '',
    points: { points: 0, threshold: 10, remaining: 10, canDraw: false },
    drawEligibility: { canDraw: false, pointCost: 10, remainingPoints: 10 },
    prizes: [],
    drawRecords: [],
    canManagePrizes: true,
    drawStyle: 'chest',
    drawStyleLabel: '神秘宝箱',
    drawButtonLabel: '开启宝箱',
    drawHint: '正在读取抽奖资格…',
    canDraw: false,
    isDrawing: false,
    chestOpening: false,
    wheelRotation: 0,
    drawResult: null,
    errorMessage: ''
  },

  onLoad(options) {
    this.childId = options && options.childId ? options.childId : '';
  },

  onShow() {
    this.loadRewards();
  },

  async loadRewards() {
    this.setData({ loading: true, errorMessage: '' });
    try {
      const bootstrap = await api.bootstrap();
      const children = bootstrap.children || [];
      const savedChildId = this.childId || wx.getStorageSync('qmytodo.activeChildId');
      const child = children.find((item) => item.childId === savedChildId) || children[0];
      if (!child) throw new Error('CHILD_NOT_FOUND');
      this.childId = child.childId;

      const result = await api.getRewards(child.childId);
      const style = result.familySettings && result.familySettings.drawStyle === 'wheel' ? 'wheel' : 'chest';
      const eligibility = result.drawEligibility || { canDraw: false, pointCost: 10, remainingPoints: 10 };
      let drawHint = '再积累 ' + eligibility.remainingPoints + ' 分就可以抽奖啦';
      if (eligibility.reason === 'DAILY_DRAW_LIMIT_REACHED') drawHint = '今天的抽奖次数已经用完，明天再来吧';
      if (eligibility.reason === 'NO_AVAILABLE_PRIZES') drawHint = '暂时没有可抽取的奖品，请让家长添加奖品';
      if (eligibility.canDraw) drawHint = '已达到抽奖条件，准备好迎接惊喜了吗？';

      this.setData({
        loading: false,
        child,
        childId: child.childId,
        points: result.points,
        drawEligibility: eligibility,
        prizes: result.prizes || [],
        drawRecords: result.drawRecords || [],
        canManagePrizes: result.actorType === 'parent',
        drawStyle: style,
        drawStyleLabel: style === 'wheel' ? '幸运大转盘' : '神秘宝箱',
        drawButtonLabel: style === 'wheel' ? '开始转盘' : '开启宝箱',
        drawHint,
        canDraw: !!eligibility.canDraw,
        errorMessage: ''
      });
    } catch (error) {
      this.setData({
        loading: false,
        errorMessage: this.messageForError(error)
      });
    }
  },

  async onDraw() {
    if (this.data.isDrawing || !this.data.canDraw || !this.data.childId) return;
    const storageKey = 'qmytodo.pendingDraw.' + this.data.childId;
    let requestId = wx.getStorageSync(storageKey);
    if (!requestId) {
      requestId = makeRequestId();
      wx.setStorageSync(storageKey, requestId);
    }

    this.setData({
      isDrawing: true,
      chestOpening: this.data.drawStyle === 'chest',
      drawResult: null,
      wheelRotation: this.data.drawStyle === 'wheel'
        ? this.data.wheelRotation + 1440 + Math.floor(Math.random() * 360)
        : this.data.wheelRotation
    });

    try {
      const result = await api.drawPrize({
        childId: this.data.childId,
        requestId
      });
      await wait(1800);
      wx.removeStorageSync(storageKey);
      this.setData({
        isDrawing: false,
        chestOpening: false,
        drawResult: result.record || null
      });
      await this.loadRewards();
    } catch (error) {
      const code = error && error.message ? error.message : String(error || '');
      if ([
        'INSUFFICIENT_POINTS',
        'DAILY_DRAW_LIMIT_REACHED',
        'NO_AVAILABLE_PRIZES',
        'CHILD_NOT_FOUND',
        'CHILD_ACCESS_DENIED',
        'INVALID_DRAW_REQUEST'
      ].indexOf(code) >= 0) {
        wx.removeStorageSync(storageKey);
      }
      this.setData({
        isDrawing: false,
        chestOpening: false,
        errorMessage: this.messageForError(error)
      });
    }
  },

  onPullDownRefresh() {
    this.loadRewards().finally(() => wx.stopPullDownRefresh());
  },

  onOpenPrizeManagement() {
    if (!this.data.canManagePrizes) return;
    wx.navigateTo({
      url: '/pages/prize-management/index?childId=' + this.data.childId
    });
  },

  messageForError(error) {
    const code = error && error.message ? error.message : String(error || '');
    const messages = {
      CHILD_NOT_FOUND: '没有找到这个孩子档案',
      CHILD_ACCESS_DENIED: '当前微信身份没有这个孩子的访问权限',
      INSUFFICIENT_POINTS: '积分还不够哦，继续完成任务吧',
      DAILY_DRAW_LIMIT_REACHED: '今天的抽奖次数已经用完啦',
      NO_AVAILABLE_PRIZES: '暂时没有可抽取的奖品，请让家长添加奖品',
      INVALID_DRAW_REQUEST: '抽奖请求无效，请重新操作',
      CLOUD_NOT_READY: '云端尚未配置，请先使用本地演示模式',
      DRAW_FAILED: '抽奖暂时失败，请使用同一次抽奖请求重试'
    };
    return messages[code] || '抽奖中心暂时无法使用，请稍后重试';
  }
});
