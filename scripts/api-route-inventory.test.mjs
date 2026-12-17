import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { extractRoutes } from './api-route-inventory.mjs';

test('associates decorated methods with their class and expands literal paths', () => {
  const source = `
    @Controller(['v1', '/v2/'])
    @UseGuards(Auth)
    export class Example {
      // @Delete('unused')
      @Get(['a', '/b']) list() {}
      label = "@Get('unused')";
    }
    @Controller('mcp')
    @SetMetadata('name', 'mcp')
    class Protocol { @All() handle() {} }
  `;
  assert.deepEqual(
    extractRoutes('fixture.ts', source).map(({ method, path }) => [
      method,
      path,
    ]),
    [
      ['GET', '/v1/a'],
      ['GET', '/v1/b'],
      ['GET', '/v2/a'],
      ['GET', '/v2/b'],
      ['ALL', '/mcp'],
    ],
  );
  assert.throws(
    () => extractRoutes('fixture.ts', '@Controller(dynamic) class C {}'),
    /fixture.ts/,
  );
});

test('records page attachments, diagram versions and the MCP protocol handler', () => {
  for (const [file, expected] of [
    [
      'attachment/page-attachments',
      [
        'GET /pages/:pageId/attachments',
        'POST /pages/:pageId/attachments/:attachmentId/actions/remove',
      ],
    ],
    [
      'attachment/diagram-history',
      [
        'GET /pages/:pageId/diagrams/:nodeId/versions',
        'POST /pages/:pageId/diagrams/:nodeId/versions/save',
        'POST /pages/:pageId/diagrams/:nodeId/versions/restore',
      ],
    ],
    ['mcp/mcp', ['ALL /mcp']],
  ]) {
    const path = `apps/server/src/core/${file}.controller.ts`;
    const routes = extractRoutes(path, readFileSync(path, 'utf8'));
    assert.deepEqual(
      routes.map((item) => `${item.method} ${item.path}`),
      expected,
    );
  }
});
