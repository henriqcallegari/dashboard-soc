// Verificação de sintaxe de todos os .js do projeto (node --check).
// Uso: npm run check
import { spawnSync } from 'node:child_process';
import { readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';

const roots = ['functions', 'public/js', 'tests', 'scripts'];
const files = [];

function walk(dir) {
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) walk(full);
    else if (full.endsWith('.js') || full.endsWith('.mjs')) files.push(full);
  }
}

for (const root of roots) walk(root);

let failures = 0;
for (const file of files) {
  const result = spawnSync(process.execPath, ['--check', file], {
    encoding: 'utf8',
  });
  if (result.status !== 0) {
    failures += 1;
    console.error(`FALHA ${file}\n${result.stderr || result.stdout}`);
  }
}

if (failures > 0) {
  console.error(`check: ${failures} arquivo(s) com erro de sintaxe.`);
  process.exit(1);
}
console.log(`check: ${files.length} arquivos OK.`);
