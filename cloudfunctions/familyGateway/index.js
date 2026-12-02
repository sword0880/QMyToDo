const cloud = require('wx-server-sdk');
const { createFamilyGateway } = require('./gateway');
const { createCloudFamilyStore } = require('./store');
const operations = require('./runtime/services/repositories/local-operations');
const { createInitialState } = require('./runtime/services/repositories/initial-state');
const { validateState } = require('./runtime/services/repositories/local-state');
const { fingerprint } = require('./runtime/services/repositories/year-partition');
const { MAX_IMPORT_BYTES, PART_BYTES, MAX_PARTS } = require('./runtime/services/repositories/cloudbase-import');

cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV });
const db = cloud.database({ throwOnNotFound: false });
const gateway = createFamilyGateway({ store: createCloudFamilyStore(db), operations, createInitialState, validateState, fingerprint,
  limits: { MAX_IMPORT_BYTES, PART_BYTES, MAX_PARTS }, expectedAppId: process.env.QMYTODO_CLOUD_APP_ID });

exports.main = async (event) => gateway(event, cloud.getWXContext());
