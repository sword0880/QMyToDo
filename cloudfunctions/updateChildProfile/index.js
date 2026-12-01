const cloud = require('wx-server-sdk');
const crypto = require('crypto');

cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV });
const db = cloud.database({ throwOnNotFound: false });
const AVATAR_IDS = ['bear', 'rabbit', 'cat', 'fox', 'panda', 'frog', 'lion', 'unicorn'];
const CHECK_IN_MODES = ['parent_only', 'child_only', 'both'];

function hash(value) {
  return crypto.createHash('sha256').update(value).digest('hex').slice(0, 24);
}

exports.main = async (event) => {
  const { OPENID } = cloud.getWXContext();
  const childId = event && event.childId;
  if (!OPENID) return { error: 'UNAUTHENTICATED' };
  if (!childId) return { error: 'CHILD_ID_REQUIRED' };

  try {
    const childResult = await db.collection('children').doc(childId).get();
    const child = childResult.data;
    if (!child) return { error: 'CHILD_NOT_FOUND' };

    const familyResult = await db.collection('families').doc(child.familyId).get();
    const family = familyResult.data;
    if (!family || family.ownerOpenId !== OPENID) return { error: 'PARENT_ONLY' };

    const update = { updatedAt: new Date() };

    if (typeof event.nickname === 'string') {
      const nickname = event.nickname.trim();
      if (!nickname || nickname.length > 12) return { error: 'INVALID_NICKNAME' };
      update.nickname = nickname;
    }

    if (event.avatarId) {
      if (AVATAR_IDS.indexOf(event.avatarId) < 0) return { error: 'INVALID_AVATAR' };
      update.avatarId = event.avatarId;
    }

    if (event.checkInMode) {
      if (CHECK_IN_MODES.indexOf(event.checkInMode) < 0) return { error: 'INVALID_CHECK_IN_MODE' };

      if (event.checkInMode === 'child_only') {
        const bindings = await db.collection('child_bindings')
          .where({ childId, status: 'active' })
          .limit(1)
          .get();
        if (!bindings.data || bindings.data.length === 0) {
          return { error: 'CHILD_BINDING_REQUIRED' };
        }
      }
      update.checkInMode = event.checkInMode;
    }

    await db.collection('children').doc(childId).update({ data: update });
    const refreshed = await db.collection('children').doc(childId).get();
    return refreshed.data;
  } catch (error) {
    console.error('updateChildProfile failed', error);
    return { error: 'PROFILE_UPDATE_FAILED' };
  }
};
