const { parentPin, pinError } = require('./parent-pin');

function parentPage(page) {
  return Object.assign({}, page, {
    data: Object.assign({ parentOpen: false, parentPrompt: false, parentBusy: false, parentInput: '', parentError: '' }, page.data),

    onLoad(options) { this._parentOptions = options; },

    onShow() {
      try {
        if (this.data.parentOpen || !parentPin.isEnabled()) return this.openParentPage();
        if (this._parentOptions && this._parentOptions.recover === '1' && page.onParentRecovery) {
          page.onParentRecovery.call(this);
        }
        this.setData({ parentPrompt: true });
      } catch (error) { this.setData({ parentPrompt: true, parentError: pinError(error) }); }
    },

    onUnload() {
      this._parentClosed = true;
      if (page.onUnload) page.onUnload.call(this);
    },

    async openParentPage() {
      if (this._parentClosed) return;
      this.setData({ parentOpen: true, parentPrompt: false, parentInput: '', parentError: '' });
      if (!this._parentStarted) {
        this._parentStarted = true;
        if (page.onLoad) await page.onLoad.call(this, this._parentOptions);
      }
      if (!this._parentClosed && page.onShow) return page.onShow.call(this);
    },

    onParentInput(event) { this.setData({ parentInput: event.detail.value, parentError: '' }); },

    async onParentUnlock() {
      if (this.data.parentBusy) return;
      const pin = this.data.parentInput;
      this.setData({ parentBusy: true, parentInput: '', parentError: '' });
      try {
        await parentPin.unlock(pin);
        await this.openParentPage();
      } catch (error) {
        if (!this._parentClosed) this.setData({ parentError: pinError(error) });
      } finally {
        if (!this._parentClosed) this.setData({ parentBusy: false });
      }
    },

    onParentRecovery() {
      if (this.data.parentBusy) return;
      if (page.onParentRecovery) page.onParentRecovery.call(this);
      else wx.redirectTo({ url: '/pages/parent-pin/index?recover=1' });
    }
  });
}

module.exports = { parentPage };
