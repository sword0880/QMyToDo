const api = require('../../services/api');
const { parentPage } = require('../../services/parent-page');
const config = require('../../config/index');

Page(parentPage({
  data: {
    loading: true,
    saving: false,
    childId: '',
    child: null,
    nickname: '',
    selectedAvatarId: 'bear',
    avatarOptions: config.avatarOptions,
    selectedMode: 'parent_only',
    modeOptions: [
      {
        value: 'parent_only',
        title: '家长代打卡',
        description: '孩子没有手机时使用，家长在自己的手机上为孩子打卡。',
        disabled: false
      },
      {
        value: 'both',
        title: '家长和孩子均可打卡',
        description: '家长可打卡；孩子完成身份授权后，也可以用自己的手机打卡。',
        disabled: false
      },
      {
        value: 'child_only',
        title: '孩子自主打卡',
        description: '需要先完成家长授权的微信身份绑定，后续版本开放。',
        disabled: true
      }
    ]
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
        selectedAvatarId: child.avatarId,
        selectedMode: child.checkInMode || 'parent_only'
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

  onSelectMode(event) {
    const mode = event.currentTarget.dataset.mode;
    const option = this.data.modeOptions.find((item) => item.value === mode);
    if (!option || option.disabled) {
      wx.showToast({ title: '孩子身份绑定将在后续版本开放', icon: 'none' });
      return;
    }
    this.setData({ selectedMode: mode });
  },

  async onSave() {
    if (this.data.saving) return;
    this.setData({ saving: true });
    try {
      const child = await api.updateChildProfile({
        childId: this.data.childId,
        nickname: this.data.nickname,
        avatarId: this.data.selectedAvatarId,
        checkInMode: this.data.selectedMode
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
      CHILD_BINDING_REQUIRED: '请先完成孩子微信身份授权绑定',
      INVALID_NICKNAME: '昵称请填写 1 到 12 个字符',
      INVALID_AVATAR: '请选择有效头像'
    };
    return messages[code] || '保存失败，请稍后重试';
  }
}));
