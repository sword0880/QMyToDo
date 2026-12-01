const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

function checkDirectory(dir) {
  for (const item of fs.readdirSync(dir, { withFileTypes: true })) {
    const filename = path.join(dir, item.name);
    if (item.isDirectory() && item.name !== 'node_modules') checkDirectory(filename);
    if (item.isFile() && filename.endsWith('.js')) {
      const result = spawnSync(process.execPath, ['--check', filename], { stdio: 'inherit' });
      if (result.status !== 0) process.exit(result.status || 1);
    }
  }
}

for (const dir of ['miniprogram', 'shared', 'cloudfunctions', 'tests', 'scripts']) checkDirectory(dir);
console.log('JavaScript syntax checks passed.');
