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
console.log('Total route files:', routeFiles.length);

// Search for the OLD Next 15 params pattern: { params }: { params: { id: string } }
const oldPattern = /\{ params \}: \{ params: \{ id: string \} \}/g;
const oldPattern2 = /params \$: \{ params: Promise<\{ id: string \} >\}/g;

let filesWithOldPattern = 0;
for (const file of routeFiles) {
  const content = fs.readFileSync(file, 'utf8');
  if (content.includes('{ params }: { params: { id: string } }') || 
      content.includes('params }: { params:') ||
      content.includes(': { params: Promise<{ id: string }> }')) {
    // But check if it's the new Promise pattern (which is OK) vs old non-Promise pattern
    const hasOldNonPromise = content.match(/\{ params \}: \{ params: \{ id: string \} \}/g);
    if (hasOldNonPromise) {
      filesWithOldPattern++;
      console.log('OLD PATTERN (needs fix):', file);
    } else {
      // Check for the Next 16 Promise pattern - this is OK
      console.log('NEXT 16 PATTERN (OK):', file);
    }
  }
}
console.log('\nFiles with old non-Promise params pattern:', filesWithOldPattern);