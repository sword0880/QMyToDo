const api = require('../../services/api');
const { parentPage } = require('../../services/parent-page');

Page(parentPage({
  data: {
    loading: true,
    saving: false,
    childId: '',
    prizes: [],
    drawStyle: 'chest',
    pointMode: 'cumulative', pendingPointMode: null, selectedPointMode: 'cumulative',
    cumulativeDrawCost: '10',
    dailyDrawCost: '7',
    dailyDrawLimit: '1',
    editingPrizeId: '',
    name: '',
    icon: '🎁',
    description: '',
    weight: '1',
    stock: '-1',
    unlimitedStock: true,
    enabled: true,
    errorMessage: ''
  },

  onLoad(options) {
    this.childId = options && options.childId
      ? options.childId
      : wx.getStorageSync('qmytodo.activeChildId');
  },

  onShow() {
    this.loadPrizes();
  },

  async loadPrizes() {
    this.setData({ loading: true, errorMessage: '' });
    try {
      const result = await api.managePrizes({ action: 'list', childId: this.childId });
      const settings = result.familySettings || {};
      this.setData({
        loading: false,
        prizes: result.prizes || [],
        drawStyle: settings.drawStyle === 'wheel' ? 'wheel' : 'chest',
        pointMode: settings.pointMode, pendingPointMode: settings.pendingPointMode || null,
        selectedPointMode: settings.pendingPointMode ? settings.pendingPointMode.pointMode : settings.pointMode,
        cumulativeDrawCost: String(settings.cumulativeDrawCost || 10),
        dailyDrawCost: String(settings.dailyDrawCost || 7),
        dailyDrawLimit: String(settings.dailyDrawLimit || 1)
      });
    } catch (error) {
      this.setData({ loading: false, errorMessage: this.messageForError(error) });
    }
  },

  onFieldInput(event) {
    const field = event.currentTarget.dataset.field;
    if (!field) return;
    this.setData({ [field]: event.detail.value });
  },

  onSettingInput(event) {
    const field = event.currentTarget.dataset.field;
    if (!field) return;
    this.setData({ [field]: event.detail.value });
  },

  onToggleUnlimited(event) {
    const unlimitedStock = !!event.detail.value;
    this.setData({
      unlimitedStock,
      stock: unlimitedStock ? '-1' : (this.data.stock === '-1' ? '10' : this.data.stock)
    });
  },

  onEnabledChange(event) {
    this.setData({ enabled: !!event.detail.value });
  },

  onSelectStyle(event) {
    const drawStyle = event.currentTarget.dataset.style;
    if (drawStyle === 'chest' || drawStyle === 'wheel') {
      this.setData({ drawStyle });
    }
  },

  onSelectPointMode(event) {
    if (!this.data.saving) this.setData({ selectedPointMode: event.currentTarget.dataset.mode });
  },

  async onSavePointMode() {
    if (this.data.saving || this.data.loading) return;
    this.setData({ saving: true });
    try {
      await api.setPointMode({ pointMode: this.data.selectedPointMode });
      await this.loadPrizes();
      wx.showToast({ title: '积分模式已设置', icon: 'success' });
    } catch (error) { wx.showToast({ title: this.messageForError(error), icon: 'none' }); }
    finally { this.setData({ saving: false }); }
  },

  async onMovePrize(event) {
    if (this.data.saving) return;
    this.setData({ saving: true });
    try {
      await api.managePrizes({ action: 'move', childId: this.childId, prizeId: event.currentTarget.dataset.prizeId, direction: Number(event.currentTarget.dataset.direction) });
      await this.loadPrizes();
    } catch (error) { wx.showToast({ title: this.messageForError(error), icon: 'none' }); }
    finally { this.setData({ saving: false }); }
  },

  async onSaveSettings() {
    if (this.data.saving || this.data.loading) return;
    this.setData({ saving: true });
    try {
      await api.managePrizes({
        action: 'settings',
        childId: this.childId,
        drawStyle: this.data.drawStyle,
        cumulativeDrawCost: this.data.cumulativeDrawCost,
        dailyDrawCost: this.data.dailyDrawCost,
        dailyDrawLimit: this.data.dailyDrawLimit
      });
      wx.showToast({ title: '抽奖设置已保存', icon: 'success' });
      await this.loadPrizes();
    } catch (error) {
      wx.showToast({ title: this.messageForError(error), icon: 'none' });
    } finally {
      this.setData({ saving: false });
    }
  },

  async onSavePrize() {
    if (this.data.saving) return;
    this.setData({ saving: true });
    try {
      await api.managePrizes({
        action: 'save',
        childId: this.childId,
        prizeId: this.data.editingPrizeId || undefined,
        name: this.data.name,
        icon: this.data.icon,
        description: this.data.description,
        weight: this.data.weight,
        stock: this.data.unlimitedStock ? -1 : this.data.stock,
        unlimitedStock: this.data.unlimitedStock,
        enabled: this.data.enabled
      });
      wx.showToast({ title: '奖品已保存', icon: 'success' });
      this.resetForm();
      await this.loadPrizes();
    } catch (error) {
      wx.showToast({ title: this.messageForError(error), icon: 'none' });
    } finally {
      this.setData({ saving: false });
    }
  },

  onEditPrize(event) {
    const prizeId = event.currentTarget.dataset.prizeId;
    const prize = this.data.prizes.find((item) => item.prizeId === prizeId);
    if (!prize) return;
    this.setData({
      editingPrizeId: prize.prizeId,
      name: prize.name,
      icon: prize.icon || '🎁',
      description: prize.description || '',
      weight: String(prize.weight || 1),
      stock: String(prize.stock),
      unlimitedStock: Number(prize.stock) === -1,
      enabled: prize.enabled !== false
    });
  },

  async onTogglePrize(event) {
    const prizeId = event.currentTarget.dataset.prizeId;
    const prize = this.data.prizes.find((item) => item.prizeId === prizeId);
    if (!prize) return;
    try {
      await api.managePrizes({
        action: 'save',
        childId: this.childId,
        prizeId,
        name: prize.name,
        icon: prize.icon,
        description: prize.description || '',
        weight: prize.weight,
        stock: prize.stock,
        enabled: prize.enabled === false
      });
      await this.loadPrizes();
    } catch (error) {
      wx.showToast({ title: this.messageForError(error), icon: 'none' });
    }
  },

  onDeletePrize(event) {
    const prizeId = event.currentTarget.dataset.prizeId;
    wx.showModal({
      title: '停用这项奖品？',
      content: '历史抽奖记录会保留，这项奖品将不再进入抽奖池。',
      confirmText: '停用',
      success: async (result) => {
        if (!result.confirm) return;
        try {
          await api.managePrizes({ action: 'delete', childId: this.childId, prizeId });
          wx.showToast({ title: '奖品已停用', icon: 'success' });
          await this.loadPrizes();
        } catch (error) {
          wx.showToast({ title: this.messageForError(error), icon: 'none' });
        }
      }
    });
  },

  resetForm() {
    this.setData({
      editingPrizeId: '',
      name: '',
      icon: '🎁',
      description: '',
      weight: '1',
      stock: '-1',
      unlimitedStock: true,
      enabled: true
    });
  },

  onResetForm() {
    this.resetForm();
  },

  messageForError(error) {
    const code = error && error.message ? error.message : String(error || '');
    const messages = {
      CHILD_NOT_FOUND: '没有找到孩子档案',
      PARENT_ACCESS_REQUIRED: '只有家长可以管理奖品',
      INVALID_PRIZE_NAME: '奖品名称需为 1 到 30 个字符',
      INVALID_PRIZE_ICON: '请填写有效的奖品图标',
      INVALID_PRIZE_DESCRIPTION: '奖品说明不能超过 80 个字符',
      INVALID_PRIZE_RULE: '权重需为 1–100000，库存需为 -1 或 0–1000000',
      INVALID_DRAW_STYLE: '抽奖形式无效',
      INVALID_DRAW_COST: '每次抽奖消耗需为 1–10000 分',
      INVALID_DAILY_DRAW_LIMIT: '每日抽奖次数需为 1–10 次',
      PRIZE_LIMIT_REACHED: '奖品数量已达到 100 项上限',
      PRIZE_NOT_FOUND: '没有找到这项奖品',
      INVALID_LOCAL_DATA: '本地数据异常，请检查备份'
    };
    return messages[code] || '操作失败，请稍后重试';
  }
}));
