const { execSync } = require('child_process');
try {
  const result = execSync('npx next build', { cwd: 'C:\\klasify', timeout: 120000, stdio: 'pipe' });
  console.log('SUCCESS');
  process.exit(0);
} catch (e) {
  console.log('FAILED');
  const output = (e.stderr || e.stdout || String(e)).toString();
  console.log(output.substring(0, 3000));
  process.exit(1);
}