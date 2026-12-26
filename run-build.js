#!/usr/bin/env node
const { execSync } = require('child_process');
try {
  const result = execSync('npm run build', { cwd: 'C:\\klasify', encoding: 'utf8', timeout: 120000 });
  process.stdout.write(result);
  process.exit(0);
} catch (e) {
  process.stderr.write((e.stderr || e.message || String(e)));
  process.exit(1);
}