const { execSync } = require('child_process');
try {
  const result = execSync('npx tsc --noEmit', { cwd: 'C:\\klasify', timeout: 60000, stdio: 'pipe' });
  console.log('TSC SUCCESS');
  process.exit(0);
} catch (e) {
  console.log('TSC FAILED');
  const output = (e.stderr || e.stdout || String(e)).toString();
  console.log(output.substring(0, 3000));
  process.exit(1);
}