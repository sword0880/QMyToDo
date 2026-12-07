const api = require('../../services/api');
const {
  buildWheelSegments,
  getWheelTargetRotation,
  isValidDrawRequestId
} = require('../../domain/draw');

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
    wheelBackground: '',
    wheelSegments: [],
    drawResult: null,
    errorMessage: ''
  },

  onLoad(options) {
    this.childId = options && options.childId ? options.childId : '';
    this._drawInFlight = false;
  },

  onShow() {
    this.loadRewards();
  },

  async loadRewards() {
    const token = (this._loadToken || 0) + 1; this._loadToken = token;
    this.setData({ loading: true, errorMessage: '' });
    try {
      const bootstrap = await api.bootstrap();
      const children = bootstrap.children || [];
      const savedChildId = this.childId || wx.getStorageSync('qmytodo.activeChildId');
      const child = children.find((item) => item.childId === savedChildId) || children[0];
      if (!child) throw new Error('CHILD_NOT_FOUND');
      this.childId = child.childId;

      const result = await api.getRewards(child.childId);
      if (this._destroyed || token !== this._loadToken) return;
      const style = result.familySettings && result.familySettings.drawStyle === 'wheel' ? 'wheel' : 'chest';
      const eligibility = result.drawEligibility || { canDraw: false, pointCost: 10, remainingPoints: 10 };
      const prizes = result.prizes || [];
      const wheel = buildWheelSegments(prizes);
      const records = result.drawRecords || [];
      const generation = result.storageGeneration;
      const pendingStorageKey = 'qmytodo.pendingDraw.' + child.childId + (generation ? '.' + generation : '');
      this._pendingStorageKey = pendingStorageKey;
      const pendingRequestId = wx.getStorageSync(pendingStorageKey);
      const recoveredRecord = isValidDrawRequestId(pendingRequestId)
        ? records.find((record) => record.requestId === pendingRequestId)
        : null;

      if (recoveredRecord || (pendingRequestId && !isValidDrawRequestId(pendingRequestId))) {
        wx.removeStorageSync(pendingStorageKey);
      }

      let drawHint = '再积累 ' + eligibility.remainingPoints + ' 分就可以抽奖啦';
      if (eligibility.reason === 'DAILY_DRAW_LIMIT_REACHED') drawHint = '今天的抽奖次数已经用完，明天再来吧';
      if (eligibility.reason === 'NO_AVAILABLE_PRIZES') drawHint = '暂时没有可抽取的奖品，请让家长添加奖品';
      if (eligibility.canDraw) drawHint = '已达到抽奖条件，准备好迎接惊喜了吗？';
      if (eligibility.canDraw && eligibility.drawChances) drawHint = '可以直接抽奖，先用家长赠送的机会';

      this.setData({
        loading: false,
        child,
        childId: child.childId,
        points: result.points,
        drawEligibility: eligibility,
        prizes,
        drawRecords: records,
        canManagePrizes: result.actorType === 'parent',
        drawStyle: style,
        drawStyleLabel: style === 'wheel' ? '幸运大转盘' : '神秘宝箱',
        drawButtonLabel: style === 'wheel' ? '开始转盘' : '开启宝箱',
        drawHint,
        canDraw: !!eligibility.canDraw,
        wheelBackground: wheel.background,
        wheelSegments: wheel.segments,
        drawResult: recoveredRecord || (this.data.drawResult && this.data.drawResult.childId === child.childId ? this.data.drawResult : null),
        errorMessage: ''
      });
    } catch (error) {
      this.setData({
        loading: false,
        errorMessage: this.messageForError(error)
      });
    }
  },

  waitAnimation(duration) {
    return new Promise((resolve) => {
      const finish = () => { clearTimeout(timer); this._finishAnimation = null; resolve(); };
      const timer = setTimeout(finish, duration);
      this._finishAnimation = finish;
    });
  },

  onSkipAnimation() { if (this._finishAnimation) this._finishAnimation(); },
  onUnload() { this._destroyed = true; if (this._finishAnimation) this._finishAnimation(); },

  onOpenHistory() {
    if (!this._drawInFlight && this.data.childId) wx.navigateTo({ url: '/pages/history/index?kind=draws&childId=' + this.data.childId });
  },

  async onDraw() {
    if (this._drawInFlight || this.data.loading || this.data.isDrawing || !this.data.canDraw || !this.data.childId) return;
    this._drawInFlight = true;

    const storageKey = this._pendingStorageKey || 'qmytodo.pendingDraw.' + this.data.childId;

    this.setData({
      isDrawing: true,
      chestOpening: false,
      drawResult: null,
      errorMessage: ''
    });

    try {
      let requestId = wx.getStorageSync(storageKey);
      if (!isValidDrawRequestId(requestId)) {
        requestId = makeRequestId();
        wx.setStorageSync(storageKey, requestId);
      }
      const result = await api.drawPrize({
        childId: this.data.childId,
        requestId,
        payment: this.data.drawEligibility.drawChances ? 'gift' : 'points'
      });
      const record = result && result.record;
      if (!record) throw new Error('INVALID_DRAW_RESPONSE');

      if (this._destroyed) return;
      const style = record.drawStyle === 'wheel' ? 'wheel' : 'chest';
      if (style === 'wheel') {
        let targetRotation = getWheelTargetRotation(
          this.data.wheelRotation,
          record.prizeId,
          this.data.wheelSegments
        );
        // Only animate if the committed prize is mapped to a displayed segment.
        const canAnimate = targetRotation !== null;
        if (!canAnimate) targetRotation = this.data.wheelRotation;
        this.setData({
          drawStyle: style,
          drawStyleLabel: '幸运大转盘',
          drawButtonLabel: '开始转盘',
          wheelRotation: targetRotation,
          chestOpening: false
        });
        if (canAnimate) await this.waitAnimation(2300);
      } else {
        this.setData({
          drawStyle: style,
          drawStyleLabel: '神秘宝箱',
          drawButtonLabel: '开启宝箱',
          chestOpening: true
        });
        await this.waitAnimation(1800);
      }

      // Clear the pending key only after the server has returned a valid,
      // persisted record. If the response is lost, retrying reuses this key.
      if (this._destroyed) return;
      wx.removeStorageSync(storageKey);
      this.setData({
        isDrawing: false,
        chestOpening: false,
        drawResult: record
      });
      await this.loadRewards();
    } catch (error) {
      if (this._destroyed) return;
      const code = error && error.message ? error.message : String(error || '');
      if ([
        'INSUFFICIENT_POINTS',
        'DAILY_DRAW_LIMIT_REACHED',
        'NO_AVAILABLE_PRIZES',
        'CHILD_NOT_FOUND',
        'CHILD_ACCESS_DENIED',
        'DRAW_PAYMENT_CHANGED',
        'INVALID_DRAW_REQUEST'
      ].indexOf(code) >= 0) {
        wx.removeStorageSync(storageKey);
      }
      this.setData({
        isDrawing: false,
        chestOpening: false,
        errorMessage: this.messageForError(error)
      });
    } finally {
      this._drawInFlight = false;
    }
  },

  onPullDownRefresh() {
    if (this._drawInFlight) { wx.stopPullDownRefresh(); return; }
    this.loadRewards().finally(() => wx.stopPullDownRefresh());
  },

  onOpenPrizeManagement() {
    if (!this.data.canManagePrizes || this._drawInFlight) return;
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
      DRAW_PAYMENT_CHANGED: '抽奖机会已变化，重新加载后查看本次消耗',
      NO_AVAILABLE_PRIZES: '暂时没有可抽取的奖品，请让家长添加奖品',
      INVALID_DRAW_REQUEST: '抽奖请求无效，请重新操作',
      INVALID_DRAW_RESPONSE: '抽奖结果暂未确认，请重试以恢复本次结果',
      INVALID_LOCAL_DATA: '本地数据异常，请检查备份',
      DRAW_FAILED: '抽奖暂时失败，请使用同一次抽奖请求重试'
    };
    return messages[code] || '抽奖中心暂时无法使用，请稍后重试';
  }
});
