const fs = require('fs');
const path = require('path');

const apiDir = 'C:\\klasify\\src\\app\\api';

function findRouteFiles(dir) {
  const results = [];
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  for (const entry of entries) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...findRouteFiles(fullPath));
    } else if (entry.name.endsWith('route.ts')) {
      results.push(fullPath);
    }
  }
  return results;
}

const routeFiles = findRouteFiles(apiDir);
console.log('Found', routeFiles.length, 'route files:');
routeFiles.forEach(f => console.log('  -', f));

// Now search for old params pattern in each
const patterns = [
  'params: { id: string }',
  'params }: { params:',
  'params: { slug:'
];

for (const file of routeFiles) {
  const content = fs.readFileSync(file, 'utf8');
  for (const pattern of patterns) {
    const matches = content.split('\n').filter(l => l.includes(pattern));
    if (matches.length > 0) {
      console.log(`\n${file} matches "${pattern}":`);
      matches.slice(0, 5).forEach(m => console.log('  ' + m));
    }
  }
}