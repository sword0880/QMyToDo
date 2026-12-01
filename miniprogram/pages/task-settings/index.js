const api = require('../../services/api');

Page({
  data: {
    loading: true,
    saving: false,
    tasks: []
  },

  onShow() {
    this.loadTasks();
  },

  async loadTasks() {
    this.setData({ loading: true });
    try {
      const data = await api.bootstrap();
      const tasks = (data.tasks || []).slice().sort((a, b) => a.sort - b.sort);
      this.setData({ tasks, loading: false });
    } catch (error) {
      this.setData({ loading: false });
      wx.showToast({ title: '读取任务失败', icon: 'none' });
    }
  },

  onAddTask() {
    wx.showModal({
      title: '添加任务',
      content: '请输入任务名称',
      editable: true,
      placeholderText: '例如：整理书包',
      confirmText: '添加',
      success: async (result) => {
        if (!result.confirm) return;
        try {
          await api.createTask({ title: result.content });
          wx.showToast({ title: '任务已添加', icon: 'success' });
          this.loadTasks();
        } catch (error) {
          wx.showToast({ title: this.messageForError(error), icon: 'none' });
        }
      }
    });
  },

  onEditTask(event) {
    const taskId = event.currentTarget.dataset.taskId;
    const task = this.data.tasks.find((item) => item.taskId === taskId);
    if (!task) return;
    wx.showModal({
      title: '修改任务名称',
      content: '请输入新的任务名称',
      editable: true,
      inputValue: task.title,
      confirmText: '保存',
      success: async (result) => {
        if (!result.confirm) return;
        try {
          await api.updateTask({ taskId, title: result.content });
          wx.showToast({ title: '任务已更新', icon: 'success' });
          this.loadTasks();
        } catch (error) {
          wx.showToast({ title: this.messageForError(error), icon: 'none' });
        }
      }
    });
  },

  async onToggleTask(event) {
    const taskId = event.currentTarget.dataset.taskId;
    const enabled = event.currentTarget.dataset.enabled === 'true';
    try {
      await api.updateTask({ taskId, enabled });
      this.loadTasks();
    } catch (error) {
      wx.showToast({ title: this.messageForError(error), icon: 'none' });
    }
  },

  async onMoveTask(event) {
    const taskId = event.currentTarget.dataset.taskId;
    const direction = Number(event.currentTarget.dataset.direction);
    const ordered = this.data.tasks.slice().sort((a, b) => a.sort - b.sort);
    const index = ordered.findIndex((item) => item.taskId === taskId);
    const targetIndex = index + direction;
    if (index < 0 || targetIndex < 0 || targetIndex >= ordered.length) return;
    const current = ordered[index];
    ordered[index] = ordered[targetIndex];
    ordered[targetIndex] = current;
    this.setData({ saving: true });
    try {
      await api.reorderTasks(ordered.map((item) => item.taskId));
      await this.loadTasks();
    } catch (error) {
      wx.showToast({ title: this.messageForError(error), icon: 'none' });
    } finally {
      this.setData({ saving: false });
    }
  },

  messageForError(error) {
    const code = error && error.message ? error.message : String(error || '');
    const messages = {
      INVALID_TASK_TITLE: '任务名称需填写 1 到 24 个字符',
      TASK_NOT_FOUND: '任务不存在'
    };
    return messages[code] || '操作失败，请重试';
  }
});
