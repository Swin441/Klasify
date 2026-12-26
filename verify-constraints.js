const fs = require('fs');
const path = require('path');

const src = 'C:\\klasify\\src';

// 1. Check interactive-builder.tsx still exists
console.log('1. interactive-builder.tsx exists:', fs.existsSync(path.join(src, 'components', 'interactive', 'interactive-builder.tsx')));

// 2. Check automation-builder.tsx still exists
console.log('2. automation-builder.tsx exists:', fs.existsSync(path.join(src, 'components', 'automations', 'automation-builder.tsx')));

// 3. Check automations new page still exists
console.log('3. automations new page exists:', fs.existsSync(path.join(src, 'app', '(dashboard)', 'automations', 'new', 'page.tsx')));

// 4. Check flow-editor-shell.tsx still exists
console.log('4. flow-editor-shell.tsx exists:', fs.existsSync(path.join(src, 'components', 'flows', 'flow-editor-shell.tsx')));

// 5. Check flow-editor-state.tsx still exists
console.log('5. flow-editor-state.tsx exists:', fs.existsSync(path.join(src, 'components', 'flows', 'flow-editor-state.tsx')));

// 6. Check shared.tsx exports
const shared = fs.readFileSync(path.join(src, 'components', 'flows', 'shared.tsx'), 'utf8');
console.log('6. shared.tsx has NodeType:', shared.includes('export type NodeType'));
console.log('7. shared.tsx has BuilderNode:', shared.includes('export type BuilderNode'));
console.log('8. shared.tsx has NODE_META:', shared.includes('export const NODE_META'));
console.log('9. shared.tsx has nodeColors:', shared.includes('export const nodeColors'));
console.log('10. shared.tsx has slugify:', shared.includes('export function slugify'));

// 7. Nav should NOT have /courses or /pipelines (they're hidden)
const nav = fs.readFileSync(path.join(src, 'components', 'layout', 'nav.ts'), 'utf8');
console.log('11. Nav does NOT have /courses:', !nav.includes(\`"/courses"\` || `'/courses'`));
console.log('12. Nav does NOT have /pipelines:', !nav.includes(\`"/pipelines"\` || `'/pipelines'`));
