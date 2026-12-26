const { execSync } = require('child_process');
// Try checking just the three files that import from shared.tsx
try {
  const result = execSync('npx tsc --noEmit --incremental false 2>&1', { cwd: 'C:\\klasify', timeout: 60000, stdio: 'pipe' });
  console.log('TSC SUCCESS');
  process.exit(0);
} catch (e) {
  const output = (e.stderr || e.stdout || String(e)).toString();
  // Filter for errors in the three importing files + shared.tsx
  const relevantLines = output.split('\n').filter(l => 
    l.includes('shared.tsx') || 
    l.includes('flow-editor-shell') || 
    l.includes('flow-editor-state') ||
    l.includes('interactive-builder')
  );
  console.log('Relevant errors:');
  relevantLines.slice(0, 30).forEach(l => console.log(l));
  console.log('\n--- Full output begins ---');
  console.log(output.substring(0, 2000));
  console.log('--- Full output ends ---');
  process.exit(1);
}