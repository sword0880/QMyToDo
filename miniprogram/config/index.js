module.exports = {
  // 第一阶段只允许本地存储；CloudBase 为第二阶段。
  storageProvider: 'local',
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
