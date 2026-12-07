module.exports = {
  buildVersion: '0.1.0',
  // Configuration alone cannot switch an existing installation to CloudBase.
  storageProvider: 'local',
  cloudEnvironmentId: '',
  timezone: 'Asia/Shanghai',
  avatarOptions: [
    { id: 'bear', emoji: '🐻', label: '小熊' },
    { id: 'rabbit', emoji: '🐰', label: '兔兔' },
    { id: 'cat', emoji: '🐱', label: '小猫' },
    { id: 'fox', emoji: '🦊', label: '狐狸' },
    { id: 'panda', emoji: '🐼', label: '熊猫' },
    { id: 'frog', emoji: '🐸', label: '青蛙' },
    { id: 'lion', emoji: '🦁', label: '狮子' },
    { id: 'unicorn', emoji: '🦄', label: '独角兽' },
    { id: 'sheep', emoji: '🐑', label: '小羊' },
    { id: 'tiger', emoji: '🐯', label: '小老虎' }
  ].map((option) => Object.assign({}, option, { image: '/assets/avatars/' + option.id + '.png' }))
};
