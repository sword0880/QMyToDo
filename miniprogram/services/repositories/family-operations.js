const { validDate, taskAvailable, taskSnapshot, effectiveSettings, nextDate, applyPointMovement } = require('../../domain/family');
const { getLocalBusinessDate } = require('../../utils/date');
const { isValidDrawRequestId } = require('../../domain/draw');

const parent = { actorId: 'local-parent', actorType: 'parent' };
function findChild(state, childId) {
  const child = state.children.find((row) => row.childId === childId);
  if (!child) throw new Error('CHILD_NOT_FOUND');
  return child;
}
function orderedTasks(state) {
  return state.tasks.filter((task) => !task.deletedAt).sort((a, b) => a.sort - b.sort || a.taskId.localeCompare(b.taskId));
}
function manageTasks(state, options) {
  if (options.action === 'list') return { tasks: orderedTasks(state), children: state.children };
  const task = options.taskId && state.tasks.find((item) => item.taskId === options.taskId && !item.deletedAt);
  if (options.taskId && !task) throw new Error('TASK_NOT_FOUND');
  const now = new Date().toISOString();
  if (options.action === 'delete' || options.action === 'toggle') {
    if (!task) throw new Error('TASK_NOT_FOUND');
    task.enabled = options.action === 'toggle' ? !task.enabled : false;
    task.updatedAt = now;
    if (options.action === 'delete') task.deletedAt = now;
    return { task };
  }
  if (options.action === 'move') {
    if (!task || ![-1, 1].includes(options.direction)) throw new Error('INVALID_TASK_ORDER');
    const tasks = orderedTasks(state);
    const index = tasks.indexOf(task), target = index + options.direction;
    if (target >= 0 && target < tasks.length) {
      [tasks[index], tasks[target]] = [tasks[target], tasks[index]];
      tasks.forEach((row, index) => { row.sort = index + 1; });
    }
    return { tasks };
  }
  if (options.action !== 'save') throw new Error('UNKNOWN_TASK_ACTION');
  const title = String(options.title || '').trim();
  const icon = String(options.icon || '⭐').trim();
  const childIds = options.applicableChildIds;
  const effectiveFrom = String(options.effectiveFrom || '');
  const repeat = options.repeat;
  const weekdays = repeat === 'weekly' ? options.weekdays : [];
  if (!title || title.length > 40 || !icon || icon.length > 12) throw new Error('INVALID_TASK_TITLE');
  if (!Array.isArray(childIds) || childIds.length === 0 || new Set(childIds).size !== childIds.length
    || !childIds.every((id) => state.children.some((child) => child.childId === id))) throw new Error('INVALID_TASK_CHILDREN');
  if (!validDate(effectiveFrom)) throw new Error('INVALID_TASK_DATE');
  if (!['daily', 'weekly'].includes(repeat) || !Array.isArray(weekdays)
    || (repeat === 'weekly' && !weekdays.length)
    || new Set(weekdays).size !== weekdays.length
    || weekdays.some((day) => !Number.isInteger(day) || day < 1 || day > 7)) throw new Error('INVALID_TASK_REPEAT');
  const active = orderedTasks(state);
  if (!task && active.length >= 100) throw new Error('TASK_LIMIT_REACHED');
  const next = task || {
    familyId: state.familyId, taskId: 'task_' + Date.now() + '_' + state.revision + '_' + Math.floor(Math.random() * 100000),
    sort: active.length ? Math.max(...active.map((item) => item.sort)) + 1 : 1, createdAt: now
  };
  Object.assign(next, { title, icon, applicableChildIds: childIds.slice(), effectiveFrom, repeat, weekdays: weekdays.slice().sort(),
    enabled: options.enabled !== false, updatedAt: now });
  if (!task) state.tasks.push(next);
  return { task: next };
}

function setPointMode(state, options) {
  if (!['daily', 'cumulative'].includes(options.pointMode)) throw new Error('INVALID_POINT_MODE');
  const date = getLocalBusinessDate(state.familySettings.timezone);
  const next = effectiveSettings(state.familySettings, date);
  if (options.pointMode === next.pointMode) delete next.pendingPointMode;
  else next.pendingPointMode = { pointMode: options.pointMode, effectiveDate: nextDate(date) };
  state.familySettings = next;
  return { familySettings: next };
}

function correction(state, options, actor = parent) {
  const child = findChild(state, options.childId);
  const requestId = String(options.requestId || '').trim();
  const reason = String(options.reason || '').trim();
  if (!isValidDrawRequestId(requestId)) throw new Error('INVALID_CORRECTION_REQUEST');
  if (!reason || reason.length > 120) throw new Error('INVALID_CORRECTION_REASON');
  const kind = options.kind;
  if (!['reversal', 'adjustment'].includes(kind)) throw new Error('INVALID_CORRECTION_TYPE');
  const existing = state.corrections.find((row) => row.childId === child.childId && row.requestId === requestId);
  const delta = kind === 'reversal' ? -1 : Number(options.delta);
  if (existing) {
    if (existing.kind !== kind || existing.delta !== delta || existing.reason !== reason
      || (kind === 'reversal' && existing.completionId !== options.completionId)) throw new Error('CORRECTION_REQUEST_CONFLICT');
    return { alreadyApplied: true, record: existing };
  }
  const date = getLocalBusinessDate(state.familySettings.timezone);
  let original;
  if (kind === 'reversal') {
    original = state.completions.find((row) => row.completionId === options.completionId && row.childId === child.childId);
    if (!original) throw new Error('COMPLETION_NOT_FOUND');
    if (original.businessDate > date) throw new Error('INVALID_CORRECTION_DATE');
    const reversed = state.corrections.find((row) => row.kind === 'reversal' && row.completionId === original.completionId);
    if (reversed) return { alreadyApplied: true, record: reversed };
  } else if (!Number.isSafeInteger(delta) || delta === 0 || Math.abs(delta) > 100) {
    throw new Error('INVALID_POINT_ADJUSTMENT');
  }
  const now = new Date().toISOString();
  const correctionId = 'correction_' + child.childId + '_' + requestId;
  const record = Object.assign({
    correctionId, familyId: state.familyId, childId: child.childId, requestId, kind, delta, reason, businessDate: date, createdAt: now
  }, { actorId: actor.actorId, actorType: actor.actorType });
  if (original) {
    record.completionId = original.completionId;
    record.originalBusinessDate = original.businessDate;
  }
  Object.assign(child, applyPointMovement(child, delta, date, original ? original.businessDate : date));
  state.corrections.push(record);
  state.pointLedger.push(Object.assign({
    ledgerId: 'ledger_' + correctionId, familyId: state.familyId, childId: child.childId,
    delta, sourceType: kind === 'reversal' ? 'task_reversal' : 'manual_adjustment', sourceId: correctionId, businessDate: date, createdAt: now
  }, { actorId: actor.actorId, actorType: actor.actorType }));
  return { alreadyApplied: false, record };
}

function getHistory(state, options) {
  const child = findChild(state, options.childId);
  const kind = options.kind || 'completions';
  const offset = options.offset === undefined ? 0 : Number(options.offset);
  const limit = options.limit === undefined ? 30 : Number(options.limit);
  if (!Number.isSafeInteger(offset) || offset < 0 || !Number.isSafeInteger(limit) || limit < 1 || limit > 100) throw new Error('INVALID_HISTORY_PAGE');
  const from = options.from || '', to = options.to || '';
  if ((from && !validDate(from)) || (to && !validDate(to)) || (from && to && from > to)) throw new Error('INVALID_HISTORY_DATE');
  const corrections = new Map(state.corrections.filter((item) => item.kind === 'reversal').map((item) => [item.completionId, item]));
  let rows;
  if (kind === 'completions') rows = state.completions.map((row) => Object.assign({}, row, { reversal: corrections.get(row.completionId) || null }));
  else if (kind === 'ledger') {
    const completionMap = new Map(state.completions.map((row) => [row.completionId, row]));
    const drawMap = new Map(state.drawRecords.map((row) => [row.drawId, row]));
    const correctionMap = new Map(state.corrections.map((row) => [row.correctionId, row]));
    rows = state.pointLedger.map((row) => Object.assign({}, row, {
      label: row.sourceType === 'task_completion' ? '打卡：' + completionMap.get(row.sourceId).taskSnapshot.title
        : row.sourceType === 'prize_draw' ? '抽奖：' + drawMap.get(row.sourceId).prizeName
          : (row.sourceType === 'task_reversal' ? '撤销打卡：' : '积分调整：') + correctionMap.get(row.sourceId).reason
    }));
  } else if (kind === 'draws') rows = state.drawRecords;
  else if (kind === 'corrections') rows = state.corrections;
  else throw new Error('INVALID_HISTORY_KIND');
  rows = rows.filter((row) => row.childId === child.childId && (!from || row.businessDate >= from) && (!to || row.businessDate <= to));
  rows = rows.slice().reverse().sort((a, b) => b.businessDate.localeCompare(a.businessDate));
  return { child, rows: rows.slice(offset, offset + limit), total: rows.length, hasMore: offset + limit < rows.length,
    revision: state.revision };
}

module.exports = { manageTasks, setPointMode, correction, getHistory, taskAvailable, taskSnapshot, effectiveSettings };
