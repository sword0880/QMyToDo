const api = require('../../services/api');
const config = require('../../config/index');

Page({
  data: {
    loading: true,
    saving: false,
    childId: '',
    child: null,
    nickname: '',
    selectedAvatarId: 'bear',
    avatarOptions: config.avatarOptions
  },

  async onLoad(query) {
    const childId = query.childId || '';
    this.setData({ childId });
    try {
      const bootstrap = await api.bootstrap();
      const child = (bootstrap.children || []).find((item) => item.childId === childId);
      if (!child) throw new Error('CHILD_NOT_FOUND');
      this.setData({
        loading: false,
        child,
        nickname: child.nickname,
        selectedAvatarId: child.avatarId
      });
    } catch (error) {
      this.setData({ loading: false });
      wx.showToast({ title: this.messageForError(error), icon: 'none' });
    }
  },

  onNicknameInput(event) {
    this.setData({ nickname: event.detail.value });
  },

  onSelectAvatar(event) {
    this.setData({ selectedAvatarId: event.currentTarget.dataset.avatarId });
  },

  async onSave() {
    if (this.data.saving) return;
    this.setData({ saving: true });
    try {
      const child = await api.updateChildProfile({
        childId: this.data.childId,
        nickname: this.data.nickname,
        avatarId: this.data.selectedAvatarId
      });
      const app = getApp();
      app.globalData.children = (app.globalData.children || []).map((item) => (
        item.childId === child.childId ? child : item
      ));
      wx.showToast({ title: '保存成功', icon: 'success' });
      setTimeout(() => wx.navigateBack(), 350);
    } catch (error) {
      wx.showToast({ title: this.messageForError(error), icon: 'none' });
    } finally {
      this.setData({ saving: false });
    }
  },

  messageForError(error) {
    const code = error && error.message ? error.message : String(error || '');
    const messages = {
      CHILD_NOT_FOUND: '没有找到这个孩子档案',
      INVALID_NICKNAME: '昵称请填写 1 到 12 个字符',
      INVALID_AVATAR: '请选择有效头像'
    };
    return messages[code] || '保存失败，请稍后重试';
  }
});
