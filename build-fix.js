const { execSync } = require('child_process');
try {
  const result = execSync('npm run build', { cwd: 'C:\\klasify', timeout: 120000, stdio: 'inherit' });
  process.exit(0);
} catch (e) {
  process.exit(1);
}