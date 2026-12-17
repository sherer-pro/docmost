import {
  existsSync,
  readdirSync,
  readFileSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { extractRoutes } from './api-route-inventory.mjs';
import { normalizeLineEndings } from './text-normalization.mjs';

const SERVER_SRC_DIR = 'apps/server/src';
const OUTPUT_PATH = 'apps/server/docs/api-route-inventory.generated.md';
const args = new Set(process.argv.slice(2));
const shouldCheck = args.has('--check');
const shouldPrint = args.has('--stdout');

function collectControllerFiles(dir) {
  const entries = readdirSync(dir);
  const files = [];

  for (const entry of entries) {
    const fullPath = join(dir, entry);
    const stat = statSync(fullPath);

    if (stat.isDirectory()) {
      files.push(...collectControllerFiles(fullPath));
      continue;
    }

    if (
      fullPath.endsWith('.controller.ts') &&
      !fullPath.endsWith('.spec.ts') &&
      !fullPath.endsWith('.quarantine.ts')
    ) {
      files.push(fullPath);
    }
  }

  return files;
}

const controllerFiles = collectControllerFiles(SERVER_SRC_DIR);
const routes = controllerFiles
  .flatMap((filePath) => extractRoutes(filePath, readFileSync(filePath, 'utf8')))
  .sort((a, b) => {
    if (a.path !== b.path) {
      return a.path.localeCompare(b.path);
    }
    if (a.method !== b.method) {
      return a.method.localeCompare(b.method);
    }
    return a.file.localeCompare(b.file);
  });

const lines = [
  '# API Route Inventory (Generated)',
  '',
  '> Source: backend controllers under `apps/server/src/**/*.controller.ts`.',
  '',
  '| Method | Path | Source |',
  '| --- | --- | --- |',
  ...routes.map((route) => `| ${route.method} | \`${route.path}\` | \`${route.file}\` |`),
  '',
];
const output = `${lines.join('\n')}`;

if (shouldCheck) {
  if (!existsSync(OUTPUT_PATH)) {
    console.error(`Missing generated route inventory: ${OUTPUT_PATH}`);
    process.exit(1);
  }

  const current = normalizeLineEndings(readFileSync(OUTPUT_PATH, 'utf8'));
  if (current !== output) {
    console.error(
      `Route inventory is out of date. Run: node scripts/generate-api-route-inventory.mjs`,
    );
    process.exit(1);
  }

  console.log(`Route inventory is up to date (${routes.length} routes).`);
  process.exit(0);
}

if (shouldPrint) {
  process.stdout.write(output);
  process.exit(0);
}

writeFileSync(OUTPUT_PATH, output);

console.log(`Generated ${routes.length} routes -> ${OUTPUT_PATH}`);
