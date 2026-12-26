const fs = require('fs');

const examsPath = 'C:\\klasify\\src\\app\\api\\exams\\[id]\\route.ts';
const flowsPath = 'C:\\klasify\\src\\app\\api\\flows\\[id]\\route.ts';

// Fix exams/[id]/route.ts - drop params from GET and POST
let examsContent = fs.readFileSync(examsPath, 'utf8');
examsContent = examsContent.replace(
  /export async function GET\(\) \([\s\S]*?\) \{/m,
  'export async function GET(\n  request: Request,\n) {\n'
);
// Actually need to be more careful. Let me rewrite the whole file.

// Better: just remove the params destructuring from function signatures
examsContent = examsContent
  .replace(/export async function GET\(\n  request: Request,\n  \{ params \}: \{ params: \{ id: string \} \}\) \n\) \{/g,
    'export async function GET(\n  request: Request\n) {\n'
);
examsContent = examsContent
  .replace(/export async function POST\(\n  request: Request,\n  \{ params \}: \{ params: \{ id: string \} \}\) \n\) \{/g,
    'export async function POST(\n  request: Request\n) {\n';

fs.writeFileSync(examsPath, examsContent);
console.log('Fixed exams/[id]/route.ts');

// Fix flows/[id]/route.ts - drop params from GET and POST
let flowsContent = fs.readFileSync(flowsPath, 'utf8');
flowsContent = flowsContent
  .replace(/export async function GET\(\n  request: Request,\n  \{ params \}: \{ params: \{ id: string \} \}\) \n\) \{/g,
    'export async function GET(\n  request: Request\n) {\n'
);
flowsContent = flowsContent
  .replace(/export async function POST\(\n  request: Request,\n  \{ params \}: \{ params: \{ id: string \} \}\) \n\) \{/g,
    'export async function POST(\n  request: Request\n) {\n';

fs.writeFileSync(flowsPath, flowsContent);
console.log('Fixed flows/[id]/route.ts');