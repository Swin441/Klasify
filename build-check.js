const { execSync } = require('child_process');
try {
  const output = execSync('cd C:\\klasify && npx next build 2>&1', { timeout: 120000, shell: 'cmd.exe' });
  console.log(output.toString());
} catch (e) {
  console.log(e.stdout?.toString() || e.message);
}