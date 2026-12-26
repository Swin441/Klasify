const { execSync } = require('child_process');
try {
  const result = execSync('git checkout main -- src/components/flows/shared.tsx', { cwd: 'C:\\klasify', encoding: 'utf8' });
  process.stdout.write(result);
  process.exit(0);
} catch (e) {
  process.stderr.write((e.stderr || e.message || String(e)));
  process.exit(1);
}