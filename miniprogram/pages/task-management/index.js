const api = require('../../services/api');
const { parentPage } = require('../../services/parent-page');
const { getLocalBusinessDate } = require('../../utils/date');

const DAYS = ['一', '二', '三', '四', '五', '六', '日'].map((label, index) => ({ label, value: index + 1 }));
const errorText = {
  INVALID_TASK_TITLE: '任务名称需为 1–40 字，图标需有效',
  INVALID_TASK_CHILDREN: '请至少选择一个孩子',
  INVALID_TASK_DATE: '请选择有效生效日期',
  INVALID_TASK_REPEAT: '每周重复至少选择一天',
  TASK_LIMIT_REACHED: '最多支持 100 个未删除事项',
  TASK_NOT_FOUND: '事项已删除或不存在',
  INVALID_TASK_ORDER: '排序参数错误'
};

Page(parentPage({
  data: { loading: true, busy: false, children: [], tasks: [], editingTaskId: '', title: '', icon: '⭐',
    applicableChildIds: [], effectiveFrom: '', repeat: 'daily', weekdays: [], dayOptions: DAYS, childOptions: [], enabled: true },
  onShow() { this.load(); },
  async load() {
    this.setData({ loading: true });
    try {
      const data = await api.manageTasks({ action: 'list' });
      const children = data.children || [];
      this.setData({ children, tasks: (data.tasks || []).map((row) => Object.assign({}, row, {
        childrenLabel: children.filter((child) => row.applicableChildIds.includes(child.childId)).map((child) => child.nickname).join('、'),
        repeatLabel: row.repeat === 'daily' ? '每天' : '周' + row.weekdays.map((day) => DAYS[day - 1].label).join('、'),
        dateLabel: row.effectiveFrom === '1970-01-01' ? '长期有效' : row.effectiveFrom
      })) });
      if (!this.data.editingTaskId) this.reset();
    } catch (error) { this.showError(error); }
    finally { this.setData({ loading: false }); }
  },
  setSelection(childIds, weekdays) {
    this.setData({
      applicableChildIds: childIds, weekdays,
      childOptions: this.data.children.map((child) => Object.assign({}, child, { selected: childIds.includes(child.childId) })),
      dayOptions: DAYS.map((day) => Object.assign({}, day, { selected: weekdays.includes(day.value) }))
    });
  },
  reset() {
    this.setData({ editingTaskId: '', title: '', icon: '⭐', effectiveFrom: getLocalBusinessDate(), repeat: 'daily', enabled: true });
    this.setSelection(this.data.children.map((child) => child.childId), [1, 2, 3, 4, 5]);
  },
  onInput(event) { this.setData({ [event.currentTarget.dataset.field]: event.detail.value }); },
  onDate(event) { this.setData({ effectiveFrom: event.detail.value }); },
  onRepeat(event) { this.setData({ repeat: event.currentTarget.dataset.repeat }); },
  onEnabled(event) { this.setData({ enabled: event.detail.value }); },
  onChild(event) {
    const id = event.currentTarget.dataset.childId;
    const selected = this.data.applicableChildIds;
    this.setSelection(selected.includes(id) ? selected.filter((value) => value !== id) : selected.concat(id), this.data.weekdays);
  },
  onWeekday(event) {
    const day = Number(event.currentTarget.dataset.day), days = this.data.weekdays;
    this.setSelection(this.data.applicableChildIds, days.includes(day) ? days.filter((value) => value !== day) : days.concat(day));
  },
  onEdit(event) {
    const row = this.data.tasks.find((task) => task.taskId === event.currentTarget.dataset.taskId);
    if (!row || this.data.busy) return;
    this.setData({ editingTaskId: row.taskId, title: row.title, icon: row.icon, effectiveFrom: row.effectiveFrom,
      repeat: row.repeat, enabled: row.enabled });
    this.setSelection(row.applicableChildIds.slice(), row.repeat === 'weekly' ? row.weekdays.slice() : [1, 2, 3, 4, 5]);
    wx.pageScrollTo({ scrollTop: 0, duration: 200 });
  },
  async run(options, reset = false) {
    if (this.data.busy || this.data.loading) return;
    this.setData({ busy: true });
    try {
      await api.manageTasks(options);
      if (reset) this.reset();
      await this.load();
      wx.showToast({ title: '已保存', icon: 'success' });
    } catch (error) { this.showError(error); }
    finally { this.setData({ busy: false }); }
  },
  onSave() {
    return this.run({
      action: 'save', taskId: this.data.editingTaskId || undefined, title: this.data.title, icon: this.data.icon,
      applicableChildIds: this.data.applicableChildIds, effectiveFrom: this.data.effectiveFrom, repeat: this.data.repeat,
      weekdays: this.data.weekdays, enabled: this.data.enabled
    }, true);
  },
  onToggle(event) { return this.run({ action: 'toggle', taskId: event.currentTarget.dataset.taskId }); },
  onMove(event) { return this.run({ action: 'move', taskId: event.currentTarget.dataset.taskId, direction: Number(event.currentTarget.dataset.direction) }); },
  onDelete(event) {
    if (this.data.busy) return;
    const taskId = event.currentTarget.dataset.taskId;
    wx.showModal({ title: '删除事项？', content: '以后不再显示，已经完成的记录与积分全部保留。',
      confirmText: '删除', confirmColor: '#c05b54', success: (res) => {
        if (res.confirm) this.run({ action: 'delete', taskId }, this.data.editingTaskId === taskId);
      } });
  },
  showError(error) { wx.showToast({ title: errorText[error && error.message] || '操作失败，原数据未更改，请重试', icon: 'none' }); }
}));
