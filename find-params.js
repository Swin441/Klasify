const { execSync } = require('child_process');
try {
  const result = execSync('grep -rn "params: { id: string }" "C:\\klasify\\src\\app\\api\\" --include="route.ts"', { cwd: 'C:\\klasify', timeout: 30000, stdio: 'pipe' });
  console.log(result.stdout.toString());
  console.log(result.stderr.toString());
} catch (e) {
  console.log('STDERR:', (e.stderr || e.stdout || String(e)).toString());
}