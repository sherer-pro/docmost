import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

test('ignored reports are local, but new and tracked docs are checked', (t) => {
  const cwd = mkdtempSync(join(tmpdir(), 'docmost-comments-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const script = fileURLToPath(
    new URL('./check-english-comments.mjs', import.meta.url),
  );
  const check = () =>
    spawnSync(process.execPath, [script], { cwd, encoding: 'utf8' });
  execFileSync('git', ['init', '-q'], { cwd });
  for (const dir of [
    'apps/server/src',
    'apps/server/test',
    'apps/client/src',
    'apps/client/public',
    'packages/editor-ext/src',
    'packages/api-contract/src',
    'docs/audits',
    'apps/server/docs',
  ])
    mkdirSync(join(cwd, dir), { recursive: true });
  for (const file of [
    'Dockerfile',
    'README.md',
    'AGENTS.md',
    'CONTRIBUTING.md',
  ]) {
    writeFileSync(join(cwd, file), 'English');
  }
  writeFileSync(join(cwd, '.gitignore'), 'docs/audits/\n');
  writeFileSync(join(cwd, 'docs/audits/local.md'), '\u0410');
  assert.equal(check().status, 0);
  writeFileSync(join(cwd, 'apps/server/docs/new.md'), '\u0410');
  execFileSync('git', ['add', '-f', 'docs/audits/local.md'], { cwd });
  const result = check();
  assert.equal(result.status, 1);
  assert.match(result.stderr, /new\.md/);
  assert.match(result.stderr, /local\.md/);
});
