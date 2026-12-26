const { execSync } = require('child_process');
try {
  execSync('rmdir /s /q .next', { cwd: 'C:\\klasify', timeout: 30000, stdio: 'pipe' });
  const result = execSync('npm run build 2>&1', { cwd: 'C:\\klasify', timeout: 180000, stdio: 'pipe' });
  const output = result.stdout.toString() + result.stderr.toString();
  console.log(output);
  process.exit(0);
} catch (e) {
  const output = (e.stdout || e.stderr || String(e)).toString();
  console.log('=== FULL OUTPUT ===');
  console.log(output);
  process.exit(1);
}