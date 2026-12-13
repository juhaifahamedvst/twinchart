// AC3: src/core has zero DOM / timer / clock references and imports nothing outside the core.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const CORE = fileURLToPath(new URL('../src/core/', import.meta.url));
const FORBIDDEN =
  /\b(window|document|HTMLElement|HTMLCanvasElement|navigator|requestAnimationFrame|cancelAnimationFrame|performance|setTimeout|setInterval|clearTimeout|clearInterval|ResizeObserver|Date\.now)\b/g;
const OUTSIDE_IMPORT = /from\s+['"][^'"]*\/(render|platform|feed)\//g;

function stripComments(src: string): string {
  return src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
}

function violations(src: string): string[] {
  const code = stripComments(src);
  return [...code.matchAll(FORBIDDEN), ...code.matchAll(OUTSIDE_IMPORT)].map((m) => m[0]);
}

test('the purity check itself catches a violation', () => {
  assert.deepEqual(violations('const id = setTimeout(() => window.x, 0);'), ['setTimeout', 'window']);
  assert.deepEqual(violations("import { draw } from '../render/canvas.ts';"), ["from '../render/"]);
  assert.deepEqual(violations('// the document says setTimeout\nconst a = 1;'), []);
});

test('src/core has no DOM, timer or clock references', () => {
  const files = readdirSync(CORE, { recursive: true })
    .map(String)
    .filter((f) => f.endsWith('.ts'));
  assert.ok(files.length >= 3, `found ${files.length} core files`);
  for (const f of files) {
    assert.deepEqual(violations(readFileSync(join(CORE, f), 'utf8')), [], f);
  }
});
