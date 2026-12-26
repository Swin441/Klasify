const { execSync } = require('child_process');
try {
  // Remove .next cache
  execSync('rmdir /s /q .next', { cwd: 'C:\\klasify', timeout: 30000, stdio: 'pipe' });
  // Run npm build
  const result = execSync('npm run build', { cwd: 'C:\\klasify', timeout: 120000, stdio: 'pipe' });
  console.log('BUILD SUCCESS');
  process.exit(0);
} catch (e) {
  const output = (e.stderr || e.stdout || String(e)).toString();
  console.log(output);
  process.exit(1);
}