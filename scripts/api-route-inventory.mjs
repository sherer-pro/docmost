import { createRequire } from 'node:module';
import { relative } from 'node:path';

const ts = createRequire(
  new URL('../apps/server/package.json', import.meta.url),
)('typescript');
const methods = new Set([
  'Get',
  'Post',
  'Put',
  'Patch',
  'Delete',
  'Options',
  'Head',
  'All',
]);

function decoratorCalls(node) {
  return (ts.getDecorators(node) ?? [])
    .map((decorator) => decorator.expression)
    .filter(
      (call) => ts.isCallExpression(call) && ts.isIdentifier(call.expression),
    );
}

function paths(call, file) {
  const argument = call.arguments[0];
  if (!argument) return [''];
  const values = ts.isArrayLiteralExpression(argument)
    ? argument.elements
    : [argument];
  if (!values.length || !values.every(ts.isStringLiteralLike)) {
    throw new Error(`Unsupported route path in ${file}: ${argument.getText()}`);
  }
  return values.map((value) => value.text);
}

function normalizeSegment(segment) {
  return segment.replace(/^\/+/, '').replace(/\/+$/, '');
}

function joinRoute(basePath, methodPath) {
  const base = normalizeSegment(basePath);
  const method = normalizeSegment(methodPath);

  if (!base && !method) {
    return '/';
  }

  if (!base) {
    return `/${method}`;
  }

  if (!method) {
    return `/${base}`;
  }

  return `/${base}/${method}`;
}

export function extractRoutes(filePath, content) {
  const file = relative('.', filePath).replaceAll('\\', '/');
  const source = ts.createSourceFile(
    file,
    content,
    ts.ScriptTarget.Latest,
    true,
  );
  if (source.parseDiagnostics.length) {
    throw new Error(`Cannot parse controller file ${file}`);
  }
  const routes = [];
  for (const statement of source.statements) {
    if (!ts.isClassDeclaration(statement)) continue;
    const controller = decoratorCalls(statement).find(
      (call) => call.expression.text === 'Controller',
    );
    if (!controller) continue;
    const bases = paths(controller, file);
    for (const member of statement.members) {
      if (!ts.isMethodDeclaration(member)) continue;
      for (const call of decoratorCalls(member)) {
        const name = call.expression.text;
        if (!methods.has(name)) continue;
        const segments = paths(call, file);
        for (const base of bases) {
          for (const segment of segments) {
            routes.push({
              method: name.toUpperCase(),
              path: joinRoute(base, segment),
              file,
            });
          }
        }
      }
    }
  }
  return routes;
}
