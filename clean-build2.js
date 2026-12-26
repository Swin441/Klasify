const { execSync } = require('child_process');
try {
  execSync('rmdir /s /q .next', { cwd: 'C:\\klasify', timeout: 30000, stdio: 'inherit' });
  const result = execSync('npm run build', { cwd: 'C:\\klasify', timeout: 120000, stdio: 'inherit' });
  console.log('EXIT CODE:', result.status);
} catch (e) {
  const output = (e.stderr || e.stdout || String(e)).toString();
  console.log('STDOUT/STDERR:');
  console.log(output);
}