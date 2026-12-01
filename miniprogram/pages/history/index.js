const api = require('../../services/api');
const { parentPage } = require('../../services/parent-page');

const errorText = {
  INVALID_CORRECTION_REASON: '请输入 1–120 字的纠错原因',
  INVALID_POINT_ADJUSTMENT: '调整分值必须为 -100 至 100 的非零整数',
  INSUFFICIENT_POINTS: '当前累计余额不足，不能扣成负数',
  COMPLETION_NOT_FOUND: '没有找到对应的打卡记录',
  INVALID_CORRECTION_DATE: '不能撤销未来日期的记录',
  INVALID_HISTORY_DATE: '起始日期不能晚于结束日期',
  CORRECTION_REQUEST_CONFLICT: '当前请求与之前不同，请刷新历史记录'
};
function requestId() { return 'fix-' + Date.now() + '-' + Math.floor(Math.random() * 1000000000); }

Page(parentPage({
  data: { loading: true, busy: false, children: [], childId: '', child: null, kind: 'completions',
    rows: [], total: 0, hasMore: false, from: '', to: '', correctionId: '', reason: '', delta: '' },
  async onLoad(options = {}) {
    try {
      const data = await api.bootstrap();
      const children = data.children || [];
      const child = children.find((item) => item.childId === options.childId) || children[0];
      if (!child) throw new Error('CHILD_NOT_FOUND');
      this.setData({ children, childId: child.childId, child, kind: ['completions', 'ledger', 'draws', 'corrections'].includes(options.kind) ? options.kind : 'completions' });
      await this.load(false);
    } catch (error) { this.showError(error); this.setData({ loading: false }); }
  },
  async load(append = false) {
    const token = (this._loadToken || 0) + 1; this._loadToken = token;
    const offset = append ? this.data.rows.length : 0;
    this.setData({ loading: true });
    try {
      let result = await api.getHistory({ childId: this.data.childId, kind: this.data.kind, from: this.data.from, to: this.data.to, offset, limit: 30 });
      if (token !== this._loadToken) return;
      // Avoid pagination drift after another write/restore.
      let rows = append ? this.data.rows.concat(result.rows) : result.rows;
      if (append && this._revision !== result.revision) {
        result = await api.getHistory({ childId: this.data.childId, kind: this.data.kind, from: this.data.from, to: this.data.to, offset: 0, limit: 30 });
        if (token !== this._loadToken) return;
        rows = result.rows;
      }
      this._revision = result.revision;
      this.setData({ child: result.child, rows, total: result.total, hasMore: result.hasMore });
    } catch (error) { if (token === this._loadToken) this.showError(error); }
    finally { if (token === this._loadToken) this.setData({ loading: false }); }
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
  onSelectCorrection(event) { if (!this.data.busy) this.setData({ correctionId: event.currentTarget.dataset.completionId, reason: '' }); },
  onCancelCorrection() { if (!this.data.busy) this.setData({ correctionId: '', reason: '' }); },
  onReverse() { this.confirm({ kind: 'reversal', completionId: this.data.correctionId }, '撤销这次打卡并冲减 1 分？'); },
  onAdjust() { this.confirm({ kind: 'adjustment', delta: Number(this.data.delta) }, '确认调整当前孩子的积分？'); },
  confirm(fields, title) {
    if (this.data.busy || this.data.loading) return;
    const payload = Object.assign({ childId: this.data.childId, reason: String(this.data.reason || '').trim() }, fields);
    if (!payload.reason) return this.showError(new Error('INVALID_CORRECTION_REASON'));
    this.setData({ busy: true });
    wx.showModal({ title, content: '只追加审计记录，不删除原记录；已获得的奖品不会收回。',
      confirmText: '确认', confirmColor: '#b45309',
      success: async (res) => {
        if (!res.confirm) { this.setData({ busy: false }); return; }
        const signature = JSON.stringify(payload);
        if (!this._pending || this._pending.signature !== signature) this._pending = { signature, requestId: requestId() };
        try {
          await api.correction(Object.assign({}, payload, { requestId: this._pending.requestId }));
          this._pending = null;
          this.setData({ correctionId: '', reason: '', delta: '' });
          await this.load(false);
          wx.showToast({ title: '纠错已保存', icon: 'success' });
        } catch (error) { this.showError(error); }
        finally { this.setData({ busy: false }); }
      },
      fail: () => this.setData({ busy: false })
    });
  },
  showError(error) { wx.showToast({ title: errorText[error && error.message] || '操作失败，请检查记录或备份后重试', icon: 'none' }); }
}));
