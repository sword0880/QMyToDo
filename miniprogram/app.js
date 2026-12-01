App({
  globalData: {
    children: [],
    familySettings: null,
    activeChildId: ''
  },

  onLaunch() {
    // V1 is local-only. Storage initialization is performed lazily by LocalRepository.
  }
});
