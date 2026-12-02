const { METHODS, assertRepository } = require('./contract');

const CHILD_ARGUMENT_METHODS = new Set(['getDashboard', 'getRewards']);

function createCloudBaseTransport(getCloud, envId) {
  if (typeof envId !== 'string' || !/^[a-zA-Z0-9-]+$/.test(envId)) throw new Error('CLOUD_ENV_REQUIRED');
  let initializedCloud;
  return async (operation, args = {}, expectedFamilyId = '') => {
    const cloud = getCloud();
    if (!cloud || typeof cloud.init !== 'function' || typeof cloud.callFunction !== 'function') throw new Error('CLOUD_API_UNAVAILABLE');
    let response;
    try {
      if (initializedCloud !== cloud) {
        cloud.init({ env: envId });
        initializedCloud = cloud;
      }
      response = await cloud.callFunction({ name: 'familyGateway', config: { env: envId }, data: { version: 2, operation, args, expectedFamilyId } });
    } catch (error) { throw new Error('CLOUD_UNAVAILABLE'); }
    const result = response && response.result;
    if (result && result.ok === true && Object.prototype.hasOwnProperty.call(result, 'data')) return result.data;
    if (result && result.ok === false && typeof result.error === 'string' && /^[A-Z][A-Z0-9_]+$/.test(result.error)) {
      throw new Error(result.error);
    }
    throw new Error('INVALID_CLOUD_RESPONSE');
  };
}

function createCloudBaseRepository(invoke, expectedFamilyId = '') {
  const repository = {};
  for (const operation of METHODS) {
    repository[operation] = (input) => invoke(operation, CHILD_ARGUMENT_METHODS.has(operation) ? { childId: input } : input, expectedFamilyId);
  }
  return assertRepository(repository);
}

module.exports = { createCloudBaseTransport, createCloudBaseRepository };
