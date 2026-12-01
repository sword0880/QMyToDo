const repositoryFactory = require('../repositories');
const config = require('../config/index');
const { getLocalBusinessDate } = require('../utils/date');
const { getPointSummary } = require('../../shared/domain/points');
const { canActorCheckIn } = require('../../shared/domain/check-in');

function createService(repositoryProvider) {
  const getRepository = typeof repositoryProvider === 'function'
    ? repositoryProvider : () => repositoryProvider;

  async function bootstrap() {
    const state = await getRepository().load();
    return {
      schemaVersion: state.schemaVersion,
      familyId: state.familyId,
      children: state.children,
      familySettings: state.familySettings,
      tasks: state.tasks
    };
  }

  async function getDashboard(childId) {
    const state = await getRepository().load();
    const child = state.children.find((item) => item.childId === childId);
    if (!child) throw new Error('CHILD_NOT_FOUND');

    const businessDate = getLocalBusinessDate();
    const completedIds = state.completions
      .filter((item) => item.childId === childId && item.businessDate === businessDate)
      .map((item) => item.taskId);
    const dailyPoints = child.dailyPointDate === businessDate ? child.dailyPointBalance : 0;
    const points = getPointSummary({
      pointMode: state.familySettings.pointMode,
      cumulativePoints: child.pointBalance,
      dailyPoints
    });
    const tasks = state.tasks
      .filter((task) => task.enabled && (
        !Array.isArray(task.applicableChildIds) || task.applicableChildIds.indexOf(childId) >= 0
      ))
      .sort((a, b) => a.sort - b.sort)
      .map((task) => Object.assign({}, task, { completed: completedIds.indexOf(task.taskId) >= 0 }));

    return { child, familySettings: state.familySettings, businessDate, points, tasks };
  }

  async function checkInTask(options) {
    const input = options || {};
    const state = await getRepository().load();
    const child = state.children.find((item) => item.childId === input.childId);
    const task = state.tasks.find((item) => item.taskId === input.taskId && item.enabled);
    if (!child) throw new Error('CHILD_NOT_FOUND');
    if (!task) throw new Error('TASK_NOT_FOUND');
    if (Array.isArray(task.applicableChildIds) && task.applicableChildIds.indexOf(child.childId) < 0) {
      throw new Error('TASK_NOT_ASSIGNED_TO_CHILD');
    }
    if (!canActorCheckIn(child.checkInMode || 'parent_only', 'parent')) throw new Error('CHECK_IN_FORBIDDEN');

    const businessDate = getLocalBusinessDate();
    const completionId = [child.childId, task.taskId, businessDate].join(':');
    const existing = state.completions.find((item) => item.completionId === completionId);
    if (existing) return { alreadyCompleted: true, completion: existing };

    const completedAt = new Date().toISOString();
    const completion = {
      completionId, familyId: state.familyId, childId: child.childId,
      taskId: task.taskId, businessDate, actorId: 'local-parent',
      actorType: 'parent', source: 'mini_program_local',
      requestId: input.requestId || completionId, completedAt, createdAt: completedAt
    };
    const dailyBase = child.dailyPointDate === businessDate ? Number(child.dailyPointBalance || 0) : 0;
    child.pointBalance = Number(child.pointBalance || 0) + 1;
    child.dailyPointDate = businessDate;
    child.dailyPointBalance = dailyBase + 1;
    child.updatedAt = completedAt;

    state.completions.push(completion);
    state.pointLedger.push({
      ledgerId: 'ledger:' + completionId, familyId: state.familyId,
      childId: child.childId, delta: 1, sourceType: 'task_completion',
      sourceId: completionId, actorId: completion.actorId,
      actorType: completion.actorType, businessDate, createdAt: completedAt
    });
    await getRepository().save(state);
    return { alreadyCompleted: false, completion };
  }

  async function updateChildProfile(options) {
    const input = options || {};
    const state = await getRepository().load();
    const child = state.children.find((item) => item.childId === input.childId);
    if (!child) throw new Error('CHILD_NOT_FOUND');
    if (typeof input.nickname === 'string') {
      const nickname = input.nickname.trim();
      if (!nickname || nickname.length > 12) throw new Error('INVALID_NICKNAME');
      child.nickname = nickname;
    }
    if (input.avatarId) {
      if (!config.avatarOptions.some((item) => item.id === input.avatarId)) throw new Error('INVALID_AVATAR');
      child.avatarId = input.avatarId;
    }
    child.updatedAt = new Date().toISOString();
    await getRepository().save(state);
    return child;
  }

  async function updateFamilySettings(options) {
    const input = options || {};
    const state = await getRepository().load();
    const settings = state.familySettings;
    if (input.pointMode !== undefined) {
      if (input.pointMode !== 'cumulative' && input.pointMode !== 'daily') throw new Error('INVALID_POINT_MODE');
      settings.pointMode = input.pointMode;
    }
    if (input.drawStyle !== undefined) {
      if (input.drawStyle !== 'chest' && input.drawStyle !== 'wheel') throw new Error('INVALID_DRAW_STYLE');
      settings.drawStyle = input.drawStyle;
    }
    settings.updatedAt = new Date().toISOString();
    await getRepository().save(state);
    return settings;
  }

  async function exportBackup() { return getRepository().exportBackup(); }
  async function importBackup(payload) { return getRepository().importBackup(payload); }

  return { bootstrap, getDashboard, checkInTask, updateChildProfile, updateFamilySettings, exportBackup, importBackup };
}

const service = createService(() => repositoryFactory.getRepository());
service.createService = createService;
module.exports = service;
