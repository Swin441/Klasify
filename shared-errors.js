const { execSync } = require('child_process');
try {
  // Just type-check to see shared.tsx related errors
  const result = execSync('npx tsc --noEmit 2>&1', { cwd: 'C:\\klasify', timeout: 60000, stdio: 'pipe' });
  console.log('TSC SUCCESS');
  process.exit(0);
} catch (e) {
  const output = (e.stderr || e.stdout || String(e)).toString();
  // Look for shared.tsx related errors
  const lines = output.split('\n').filter(l => l.includes('shared') || l.includes('NODE_META') || l.includes('nodeColors') || l.includes('slugify') || l.includes('NodeType') || l.includes('BuilderNode'));
  console.log('shared-related errors:');
  lines.slice(0, 20).forEach(l => console.log(l));
  console.log('\nFull output excerpt:');
  console.log(output.substring(0, 2000));
  process.exit(1);
}