const test = require('node:test');
const assert = require('node:assert/strict');
const { createLocalRepository } = require('../miniprogram/repositories/local-repository');
const { createService } = require('../miniprogram/services/api');

function createMemoryStorage() {
  const values = new Map();
  return {
    get(key) {
      return values.has(key) ? JSON.parse(JSON.stringify(values.get(key))) : undefined;
    },
    set(key, value) {
      values.set(key, JSON.parse(JSON.stringify(value)));
    },
    remove(key) {
      values.delete(key);
    }
  };
}

test('service check-in adds one point and is idempotent for the same day', async () => {
  const service = createService(createLocalRepository(createMemoryStorage()));
  const initial = await service.bootstrap();
  const childId = initial.children[0].childId;
  const taskId = initial.tasks[0].taskId;

  const first = await service.checkInTask({ childId, taskId, requestId: 'request-1' });
  const duplicate = await service.checkInTask({ childId, taskId, requestId: 'request-2' });
  const dashboard = await service.getDashboard(childId);

  assert.equal(first.alreadyCompleted, false);
  assert.equal(duplicate.alreadyCompleted, true);
  assert.equal(dashboard.points.points, 1);
  assert.equal(dashboard.tasks.filter((task) => task.completed).length, 1);
});

test('service updates child profile and family point mode', async () => {
  const service = createService(createLocalRepository(createMemoryStorage()));
  const initial = await service.bootstrap();
  const childId = initial.children[0].childId;

  const child = await service.updateChildProfile({ childId, nickname: '小星星', avatarId: 'unicorn' });
  const settings = await service.updateFamilySettings({ pointMode: 'daily' });
  const dashboard = await service.getDashboard(childId);

  assert.equal(child.nickname, '小星星');
  assert.equal(child.avatarId, 'unicorn');
  assert.equal(settings.pointMode, 'daily');
  assert.equal(dashboard.points.threshold, 7);
});

test('service rejects invalid child, task and settings values', async () => {
  const service = createService(createLocalRepository(createMemoryStorage()));
  const initial = await service.bootstrap();

  await assert.rejects(
    service.checkInTask({ childId: 'missing', taskId: initial.tasks[0].taskId }),
    /CHILD_NOT_FOUND/
  );
  await assert.rejects(
    service.checkInTask({ childId: initial.children[0].childId, taskId: 'missing' }),
    /TASK_NOT_FOUND/
  );
  await assert.rejects(
    service.updateFamilySettings({ pointMode: 'unknown' }),
    /INVALID_POINT_MODE/
  );
});
