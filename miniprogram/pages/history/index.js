const api = require('../../services/api');
const { parentPage } = require('../../services/parent-page');
const { isValidDrawRequestId } = require('../../domain/draw');

const errorText = {
  INVALID_CORRECTION_REASON: '请输入 1–120 字的纠错原因',
  INVALID_POINT_ADJUSTMENT: '调整分值必须为 -100 至 100 的非零整数',
  INSUFFICIENT_POINTS: '当前累计余额不足，不能扣成负数',
  COMPLETION_NOT_FOUND: '没有找到对应的打卡记录',
  INVALID_CORRECTION_DATE: '不能撤销未来日期的记录',
  INVALID_CORRECTION_REQUEST: '纠错请求已失效，请重新提交',
  INVALID_CORRECTION_TYPE: '无效的纠错类型',
  INVALID_HISTORY_DATE: '起始日期不能晚于结束日期',
  CORRECTION_REQUEST_CONFLICT: '当前请求与之前不同，请刷新历史记录',
  CORRECTION_NOT_SAVED: '无法在本机保存待确认的纠错请求，请稍后重试'
};
const rejectedCorrections = new Set(['INVALID_CORRECTION_REQUEST', 'INVALID_CORRECTION_TYPE', 'INVALID_CORRECTION_REASON',
  'INVALID_POINT_ADJUSTMENT', 'INSUFFICIENT_POINTS', 'COMPLETION_NOT_FOUND', 'INVALID_CORRECTION_DATE',
  'CORRECTION_REQUEST_CONFLICT', 'CHILD_NOT_FOUND']);
function requestId() { return 'fix-' + Date.now() + '-' + Math.floor(Math.random() * 1000000000); }

Page(parentPage({
  data: { loading: true, busy: false, children: [], childId: '', child: null, kind: 'completions',
    rows: [], total: 0, hasMore: false, from: '', to: '', correctionId: '', reason: '', delta: '',
    pendingCorrectionLabel: '' },
  async onLoad(options = {}) {
    try {
      const data = await api.bootstrap();
      const children = data.children || [];
      const child = children.find((item) => item.childId === options.childId) || children[0];
      if (!child) throw new Error('CHILD_NOT_FOUND');
      if (this._parentClosed) return;
      this.setData({ children, childId: child.childId, child, kind: ['completions', 'ledger', 'draws', 'corrections'].includes(options.kind) ? options.kind : 'completions' });
      const mode = api.storageMode();
      const generation = data.storageGeneration || (mode.phase === 'active' ? data.familyId : '');
      const key = ['qmytodo.pendingCorrection', mode.phase === 'active' ? 'cloud.' + mode.envId : 'local',
        data.familyId, generation].join('.');
      const pending = wx.getStorageSync(key);
      this._correctionKey = key;
      if (pending && isValidDrawRequestId(pending.requestId) && children.some((item) => item.childId === pending.childId)
        && ['adjustment', 'reversal'].includes(pending.kind)) this.showPendingCorrection(pending);
      await this.load(false);
    } catch (error) { if (!this._parentClosed) { this.showError(error); this.setData({ loading: false }); } }
  },
  async load(append = false) {
    if (this._parentClosed) return;
    const token = (this._loadToken || 0) + 1; this._loadToken = token;
    const offset = append ? this.data.rows.length : 0;
    this.setData({ loading: true });
    try {
      let result = await api.getHistory({ childId: this.data.childId, kind: this.data.kind, from: this.data.from, to: this.data.to, offset, limit: 30 });
      if (this._parentClosed || token !== this._loadToken) return;
      // Avoid pagination drift after another write/restore.
      let rows = append ? this.data.rows.concat(result.rows) : result.rows;
      if (append && this._revision !== result.revision) {
        result = await api.getHistory({ childId: this.data.childId, kind: this.data.kind, from: this.data.from, to: this.data.to, offset: 0, limit: 30 });
        if (this._parentClosed || token !== this._loadToken) return;
        rows = result.rows;
      }
      this._revision = result.revision;
      this.setData({ child: result.child, rows, total: result.total, hasMore: result.hasMore });
    } catch (error) { if (!this._parentClosed && token === this._loadToken) this.showError(error); }
    finally { if (!this._parentClosed && token === this._loadToken) this.setData({ loading: false }); }
  },
  onChangeChild(event) {
    if (this.data.busy) return;
    this.setData({ childId: event.currentTarget.dataset.childId, child: null, rows: [], total: 0, hasMore: false, correctionId: '', reason: '', delta: '' });
    this.load(false);
  },
  onTab(event) {
    if (this.data.busy) return;
    this.setData({ kind: event.currentTarget.dataset.kind, rows: [], total: 0, hasMore: false, correctionId: '', reason: '', delta: '' });
    this.load(false);
  },
  onDate(event) {
    if (this.data.busy) return;
    this.setData({ [event.currentTarget.dataset.field]: event.detail.value, rows: [], total: 0, hasMore: false, correctionId: '', reason: '' });
    this.load(false);
  },
  onClearDate() { if (!this.data.busy) { this.setData({ from: '', to: '', rows: [] }); this.load(false); } },
  onMore() { if (!this.data.loading && !this.data.busy && this.data.hasMore) this.load(true); },
  onInput(event) { this.setData({ [event.currentTarget.dataset.field]: event.detail.value }); },
  onSelectCorrection(event) { if (!this.data.busy && !this._pending) this.setData({ correctionId: event.currentTarget.dataset.completionId, reason: '' }); },
  onCancelCorrection() { if (!this.data.busy) this.setData({ correctionId: '', reason: '' }); },
  onReverse() { this.confirm({ kind: 'reversal', completionId: this.data.correctionId }, '撤销这次打卡并冲减 1 分？'); },
  onAdjust() { this.confirm({ kind: 'adjustment', delta: Number(this.data.delta) }, '确认调整当前孩子的积分？'); },
  confirm(fields, title) {
    if (!this.data.parentOpen || !this._correctionKey || this.data.busy || this.data.loading || this._pending) return;
    const payload = Object.assign({ childId: this.data.childId, reason: String(this.data.reason || '').trim() }, fields);
    if (!payload.reason || payload.reason.length > 120) return this.showError(new Error('INVALID_CORRECTION_REASON'));
    if (payload.kind === 'adjustment' && (!Number.isSafeInteger(payload.delta) || payload.delta === 0 || Math.abs(payload.delta) > 100)) {
      return this.showError(new Error('INVALID_POINT_ADJUSTMENT'));
    }
    if (payload.kind === 'reversal' && !payload.completionId) return this.showError(new Error('COMPLETION_NOT_FOUND'));
    this.setData({ busy: true });
    wx.showModal({ title, content: '只追加审计记录，不删除原记录；已获得的奖品不会收回。',
      confirmText: '确认', confirmColor: '#b45309',
      success: (res) => {
        if (this._parentClosed) return;
        if (!res.confirm) { this.setData({ busy: false }); return; }
        const pending = { ...payload, requestId: requestId() };
        try {
          wx.setStorageSync(this._correctionKey, pending);
        } catch (error) {
          this.setData({ busy: false });
          return this.showError(new Error('CORRECTION_NOT_SAVED'));
        }
        this.showPendingCorrection(pending);
        return this.submitCorrection(pending);
      },
      fail: () => this.setData({ busy: false })
    });
  },
  showPendingCorrection(pending) {
    this._pending = pending;
    const child = this.data.children.find((item) => item.childId === pending.childId);
    const action = pending.kind === 'reversal' ? '撤销打卡' : '调整 ' + pending.delta + ' 分';
    this.setData({ pendingCorrectionLabel: child.nickname + ' · ' + action });
  },
  onRetryCorrection() {
    if (!this.data.parentOpen || this.data.busy || this.data.loading || !this._pending) return;
    this.setData({ busy: true });
    return this.submitCorrection(this._pending);
  },
  clearPendingCorrection(pending) {
    // A response from a page that has gone away must not clear a newer request.
    const stored = wx.getStorageSync(this._correctionKey);
    if (stored && stored.requestId === pending.requestId) wx.removeStorageSync(this._correctionKey);
    if (this._parentClosed) return;
    this._pending = null;
    this.setData({ pendingCorrectionLabel: '' });
  },
  async submitCorrection(pending) {
    try {
      let record;
      try {
        ({ record } = await api.correction(pending));
      } catch (error) {
        if (!rejectedCorrections.has(error.message)) throw error;
        this.clearPendingCorrection(pending);
        if (!this._parentClosed) this.showError(error);
        return;
      }
      const matches = record && record.childId === pending.childId && record.kind === pending.kind
        && (pending.kind === 'reversal' ? record.completionId === pending.completionId
          : record.requestId === pending.requestId && record.delta === pending.delta && record.reason === pending.reason);
      if (!matches) throw new Error('INVALID_CORRECTION_RESPONSE');
      this.clearPendingCorrection(pending);
      if (this._parentClosed) return;
      this.setData({ correctionId: '', reason: '', delta: '' });
      await this.load(false);
      if (!this._parentClosed) wx.showToast({ title: '纠错已保存', icon: 'success' });
    } catch (error) {
      if (!this._parentClosed) wx.showToast({ title: '纠错结果待确认，请重试本次纠错', icon: 'none' });
    } finally { if (!this._parentClosed) this.setData({ busy: false }); }
  },
  showError(error) { wx.showToast({ title: errorText[error && error.message] || '操作失败，请检查记录或备份后重试', icon: 'none' }); }
}));
