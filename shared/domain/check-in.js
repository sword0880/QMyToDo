const MODES = {
  PARENT_ONLY: 'parent_only',
  CHILD_ONLY: 'child_only',
  BOTH: 'both'
};

function canActorCheckIn(mode, actorType) {
  if (actorType !== 'parent' && actorType !== 'child') {
    return false;
  }

  if (mode === MODES.PARENT_ONLY) {
    return actorType === 'parent';
  }

  if (mode === MODES.CHILD_ONLY) {
    return actorType === 'child';
  }

  if (mode === MODES.BOTH) {
    return true;
  }

  return false;
}

module.exports = {
  MODES,
  canActorCheckIn
};
