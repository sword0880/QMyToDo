const cloud = require('wx-server-sdk');
const crypto = require('crypto');

cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV });
const db = cloud.database({ throwOnNotFound: false });

function getErrorCode(error) {
  return error && (error.code || error.message) ? String(error.code || error.message) : 'PRIZE_SAVE_FAILED';
}

function validatePositiveInteger(value, minimum, maximum) {
  const number = Number(value);
  return Number.isInteger(number) && number >= minimum && number <= maximum ? number : null;
}

async function getParentContext(childId, openId) {
  const childResult = await db.collection('children').doc(childId).get();
  const child = childResult.data;
  if (!child) throw new Error('CHILD_NOT_FOUND');

  const familyResult = await db.collection('families').doc(child.familyId).get();
  const family = familyResult.data;
  if (!family) throw new Error('FAMILY_NOT_FOUND');
  if (family.ownerOpenId !== openId) throw new Error('PARENT_ACCESS_REQUIRED');

  return { child, family };
}

async function getSettings(familyId, family) {
  const result = await db.collection('family_settings').doc(familyId).get();
  return result.data || {
    familyId,
    pointMode: 'cumulative',
    drawStyle: 'chest',
    timezone: family.timezone || 'Asia/Shanghai',
    cumulativeDrawCost: 10,
    dailyDrawCost: 7,
    dailyDrawLimit: 1
  };
}

exports.main = async (event) => {
  const { OPENID } = cloud.getWXContext();
  if (!OPENID) return { error: 'UNAUTHENTICATED' };

  const childId = event && event.childId;
  const action = event && event.action;
  if (!childId || !action) return { error: 'CHILD_AND_ACTION_REQUIRED' };

  try {
    const context = await getParentContext(childId, OPENID);
    const familyId = context.child.familyId;

    if (action === 'list') {
      const [prizeResult, settings] = await Promise.all([
        db.collection('prizes').where({ familyId }).limit(100).get(),
        getSettings(familyId, context.family)
      ]);
      const prizes = (prizeResult.data || [])
        .filter((item) => !item.deletedAt)
        .sort((a, b) => Number(a.sort || 0) - Number(b.sort || 0));
      return { prizes, familySettings: settings };
    }

    if (action === 'save') {
      const name = String(event.name || '').trim();
      const icon = String(event.icon || '🎁').trim();
      const description = String(event.description || '').trim();
      const weight = validatePositiveInteger(event.weight, 1, 100000);
      const stock = validatePositiveInteger(event.stock, 0, 1000000);
      const unlimitedStock = event.unlimitedStock === true || Number(event.stock) === -1;

      if (!name || name.length > 30) throw new Error('INVALID_PRIZE_NAME');
      if (!icon || icon.length > 8) throw new Error('INVALID_PRIZE_ICON');
      if (description.length > 80) throw new Error('INVALID_PRIZE_DESCRIPTION');
      if (!weight || (!unlimitedStock && stock === null)) throw new Error('INVALID_PRIZE_RULE');

      const now = new Date();
      const prizeId = event.prizeId || ('prize_' + crypto.randomBytes(12).toString('hex'));
      const prizeRef = db.collection('prizes').doc(prizeId);
      const existingResult = event.prizeId ? await prizeRef.get() : null;
      const existing = existingResult && existingResult.data;

      if (event.prizeId && (!existing || existing.familyId !== familyId || existing.deletedAt)) {
        throw new Error('PRIZE_NOT_FOUND');
      }

      if (!event.prizeId) {
        const countResult = await db.collection('prizes').where({ familyId }).limit(100).get();
        const count = (countResult.data || []).filter((item) => !item.deletedAt).length;
        if (count >= 100) throw new Error('PRIZE_LIMIT_REACHED');
      }

      const prize = {
        prizeId,
        familyId,
        name,
        icon,
        description,
        weight,
        stock: unlimitedStock ? -1 : stock,
        enabled: event.enabled !== false,
        sort: existing ? Number(existing.sort || 0) : Number(event.sort || Date.now()),
        createdAt: existing ? existing.createdAt : now,
        updatedAt: now
      };

      if (existing) await prizeRef.update({ data: prize });
      else await prizeRef.set({ data: prize });

      return { prize };
    }

    if (action === 'delete') {
      const prizeId = event.prizeId;
      if (!prizeId) throw new Error('PRIZE_ID_REQUIRED');
      const prizeRef = db.collection('prizes').doc(prizeId);
      const result = await prizeRef.get();
      if (!result.data || result.data.familyId !== familyId || result.data.deletedAt) {
        throw new Error('PRIZE_NOT_FOUND');
      }
      await prizeRef.update({
        data: { enabled: false, deletedAt: new Date(), updatedAt: new Date() }
      });
      return { deleted: true };
    }

    if (action === 'settings') {
      const current = await getSettings(familyId, context.family);
      const patch = {};
      if (event.drawStyle !== undefined) {
        if (event.drawStyle !== 'chest' && event.drawStyle !== 'wheel') {
          throw new Error('INVALID_DRAW_STYLE');
        }
        patch.drawStyle = event.drawStyle;
      }
      if (event.cumulativeDrawCost !== undefined) {
        const value = validatePositiveInteger(event.cumulativeDrawCost, 1, 10000);
        if (!value) throw new Error('INVALID_DRAW_COST');
        patch.cumulativeDrawCost = value;
      }
      if (event.dailyDrawCost !== undefined) {
        const value = validatePositiveInteger(event.dailyDrawCost, 1, 10000);
        if (!value) throw new Error('INVALID_DRAW_COST');
        patch.dailyDrawCost = value;
      }
      if (event.dailyDrawLimit !== undefined) {
        const value = validatePositiveInteger(event.dailyDrawLimit, 1, 10);
        if (!value) throw new Error('INVALID_DAILY_DRAW_LIMIT');
        patch.dailyDrawLimit = value;
      }
      const nextSettings = Object.assign({}, current, patch, { familyId, updatedAt: new Date() });
      await db.collection('family_settings').doc(familyId).set({ data: nextSettings });
      return { familySettings: nextSettings };
    }

    throw new Error('UNKNOWN_PRIZE_ACTION');
  } catch (error) {
    console.error('managePrizes failed', error);
    return { error: getErrorCode(error) };
  }
};
