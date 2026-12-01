const { parentPage } = require('../../services/parent-page');
const { parentPin, pinError } = require('../../services/parent-pin');

Page(parentPage({
  data: { enabled: false, recovering: false, saving: false, error: '', recoveryCode: '' },

  onLoad() { this.setData({ enabled: parentPin.isEnabled() }); },

  onParentRecovery() { this.setData({ recovering: true, parentInput: '', parentError: '', error: '' }); },

  onCancelRecovery() {
    if (this.data.saving) return;
    this._parentOptions = {};
    this.setData({ recovering: false, error: '' });
  },

  async onSave(event) {
    if (this.data.saving || (!this.data.parentOpen && !this.data.recovering)) return;
    const { currentPin, newPin, confirmPin, recoveryCode } = event.detail.value;
    await this.save(async () => {
      if (newPin !== confirmPin) throw new Error('PARENT_PIN_MISMATCH');
      return this.data.recovering
        ? parentPin.recover(recoveryCode, newPin)
        : parentPin.setPin({ currentPin, newPin });
    });
  },

  async onDisable(event) {
    if (this.data.saving || !this.data.parentOpen || !this.data.enabled) return;
    const { currentPin } = event.detail.value;
    await this.save(async () => {
      await parentPin.disable(currentPin);
      return '';
    });
  },

  async save(operation) {
    this.setData({ saving: true, error: '' });
    try {
      const recoveryCode = await operation();
      if (this._parentClosed) return;
      await this.openParentPage();
      this.setData({ enabled: !!recoveryCode, recovering: false, recoveryCode });
      if (!recoveryCode) wx.showToast({ title: '家长 PIN 已关闭', icon: 'success' });
    } catch (error) {
      if (!this._parentClosed) this.setData({ error: pinError(error) });
    } finally {
      if (!this._parentClosed) this.setData({ saving: false });
    }
  },

  onCopyRecovery() {
    if (this.data.recoveryCode) wx.setClipboardData({ data: this.data.recoveryCode });
  },

  onFinishRecovery() { this.setData({ recoveryCode: '' }); }
}));
