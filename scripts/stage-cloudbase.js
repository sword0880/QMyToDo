const fs = require('node:fs');
const path = require('node:path');

const SOURCE = path.resolve(__dirname, '../miniprogram');
const DESTINATION = path.resolve(__dirname, '../cloudfunctions/familyGateway/runtime');
const SHARED_FILES = [
  'config/index.js', 'utils/date.js', 'domain/check-in.js', 'domain/draw.js', 'domain/family.js', 'domain/points.js',
  'services/repositories/contract.js', 'services/repositories/family-operations.js', 'services/repositories/initial-state.js',
  'services/repositories/local-operations.js', 'services/repositories/local-state.js',
  'services/repositories/wx-file-driver.js', 'services/repositories/year-partition.js',
  'services/repositories/cloudbase-import.js'
];

function stageCloudBase(destination = DESTINATION) {
  for (const file of SHARED_FILES) {
    const target = path.join(destination, file);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.copyFileSync(path.join(SOURCE, file), target);
  }
}

if (require.main === module) {
  stageCloudBase();
  console.log('CloudBase familyGateway runtime staged.');
}

module.exports = { stageCloudBase };
