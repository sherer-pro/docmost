import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

// Use a locally built release candidate. The runner owns one empty socket
// volume and a pair of disposable containers with no network or application data.
const image = process.argv[2];
if (!image || image.startsWith('-') || process.argv.length !== 3)
  throw new Error('Usage: node apps/server/test/pdf-renderer-live.mjs IMAGE');
const root = fileURLToPath(new URL('../../../', import.meta.url));
const worker = 'docmost-pdf-test-' + randomUUID();
const volume = worker + '-socket';
const common = [
  '--init',
  '--network',
  'none',
  '--read-only',
  '--cap-drop',
  'ALL',
  '--security-opt',
  'no-new-privileges',
  '--tmpfs',
  '/tmp:rw,nosuid,nodev,size=256m',
  '--tmpfs',
  '/app/data/storage:ro,size=64k',
  '--memory',
  '1g',
  '--pids-limit',
  '256',
  '--workdir',
  '/app/apps/server',
  '-e',
  'HOME=/tmp',
  '-e',
  'XDG_CACHE_HOME=/tmp/cache',
  '-e',
  'XDG_CONFIG_HOME=/tmp/config',
  '--entrypoint',
  'node',
];

function docker(args) {
  const result = spawnSync('docker', args, {
    cwd: root,
    encoding: 'utf8',
    timeout: 120000,
  });
  if (result.error || result.status !== 0)
    throw new Error(result.error?.message || result.stderr || result.stdout);
  return result.stdout.trim();
}

const probe = async () => {
  const { default: p } = await import('puppeteer-core');
  const b = await p.launch({ executablePath: '/usr/bin/chromium', pipe: true });
  try {
    const page = await b.newPage();
    await page.goto('chrome://sandbox');
    const status = await page.evaluate(() => document.body.innerText);
    for (const check of [
      /PID namespaces\s+Yes/,
      /Network namespaces\s+Yes/,
      /Seccomp-BPF sandbox\s+Yes/,
    ]) {
      if (!check.test(status)) throw Error('Incomplete Linux sandbox');
    }
    console.log(status);
  } finally {
    await b.close();
  }
};

const check = async () => {
  const assert = (await import('node:assert/strict')).default;
  const { createServer } = await import('node:http');
  const { once } = await import('node:events');
  const { access } = await import('node:fs/promises');
  const { createRequire } = await import('node:module');
  const { join } = await import('node:path');
  const appRoot = process.cwd();
  const load = createRequire(join(appRoot, 'package.json'));
  const integrations = join(appRoot, 'dist/apps/server/src/integrations');
  const { ConfigService } = load('@nestjs/config');
  const { EnvironmentService } = load(
    join(integrations, 'environment/environment.service.js'),
  );
  const { HtmlPdfRendererService } = load(
    join(integrations, 'export/html-pdf-renderer.service.js'),
  );
  const { getDocument, OPS } = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const socket = '/run/docmost-pdf-client/renderer.sock';
  for (let i = 0; i < 80; i++) {
    try {
      await access(socket);
      break;
    } catch {
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  }
  const id = '77777777-7777-4777-8777-777777777777';
  let downloaded = 0;
  const api = createServer((req, res) => {
    assert.equal(req.headers['x-attachment-token'], 'synthetic');
    assert.equal(req.url, '/api/attachments/files/public/' + id + '/image');
    downloaded++;
    res.setHeader('Content-Type', 'image/svg+xml');
    res.end(
      '<svg xmlns="http://www.w3.org/2000/svg" width="48" height="48"><rect width="48" height="48" fill="green"/></svg>',
    );
  });
  api.listen(0, '127.0.0.1');
  await once(api, 'listening');
  const origin = 'http://127.0.0.1:' + api.address().port;
  const service = (ms = '20000') =>
    new HtmlPdfRendererService(
      new EnvironmentService(
        new ConfigService({
          APP_URL: origin,
          PDF_RENDER_TIMEOUT_MS: ms,
        }),
      ),
    );
  const html =
    '<h1>Isolated PDF</h1><pre><code class="language-mermaid">graph LR\nAlpha --> Omega</code></pre>' +
    '<img src="' +
    origin +
    '/api/files/public/' +
    id +
    '/shape.svg">';
  try {
    const start = Date.now();
    const buffer = await service().render(html, {
      attachmentTokens: { [id]: 'synthetic' },
    });
    const elapsed = Date.now() - start;
    assert.equal(downloaded, 1);
    const doc = await getDocument({
      data: Uint8Array.from(buffer),
      useSystemFonts: true,
    }).promise;
    const page = await doc.getPage(1);
    const text = (await page.getTextContent()).items
      .map((item) => item.str || '')
      .join(' ');
    assert.match(text, /Isolated PDF/);
    assert.match(text, /Alpha/);
    assert.match(text, /Omega/);
    assert.doesNotMatch(text, /graph LR/);
    assert.ok(
      (await page.getOperatorList()).fnArray.includes(OPS.constructPath),
    );
    await doc.destroy();
    await assert.rejects(service().render(html), /attachment is unavailable/);
    assert.equal(downloaded, 1);
    const { submitPdfRenderJob } = load(
      join(integrations, 'export/pdf-render-job.js'),
    );
    await assert.rejects(
      submitPdfRenderJob(
        socket + '.missing',
        { html: 'Test', assets: {} },
        AbortSignal.timeout(100),
      ),
      /Protected PDF renderer/,
    );
    await assert.rejects(
      service('40').render('<p>Timeout</p>'),
      /Protected PDF renderer/,
    );
    console.log(
      JSON.stringify({
        pdfBytes: buffer.length,
        elapsedMs: elapsed,
        authorizedDownloads: downloaded,
      }),
    );
  } finally {
    api.closeAllConnections();
    api.close();
  }
};

docker(['volume', 'create', volume]);
let created = false;
try {
  docker([
    'run',
    '-d',
    '--name',
    worker,
    ...common,
    '--security-opt',
    'seccomp=./scripts/pdf-renderer/chromium-seccomp.json',
    '-v',
    volume + ':/run/docmost-pdf',
    image,
    'dist/apps/server/src/integrations/export/pdf-renderer-main.js',
  ]);
  created = true;
  console.log(
    docker([
      'exec',
      '-w',
      '/app/apps/server',
      worker,
      'node',
      '--input-type=module',
      '-e',
      'await (' + probe + ')()',
    ]),
  );
  console.log(
    docker([
      'run',
      '--rm',
      ...common,
      '-v',
      volume + ':/run/docmost-pdf-client:ro',
      image,
      '--input-type=module',
      '-e',
      'await (' + check + ')()',
    ]),
  );
  const cleanup = async () => {
    const fs = await import('node:fs/promises');
    const hasChromium = async () => {
      for (const pid of await fs.readdir('/proc')) {
        if (!/^\d+$/.test(pid)) continue;
        const name = await fs
          .readFile('/proc/' + pid + '/comm', 'utf8')
          .catch(() => '');
        if (/chromium|chrome_crashpad/.test(name)) return true;
      }
      return false;
    };
    for (let attempt = 0; attempt < 60 && (await hasChromium()); attempt++) {
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    if (await hasChromium()) throw Error('A Chromium process outlived its job');
    const profiles = (await fs.readdir('/tmp')).filter((name) =>
      name.startsWith('puppeteer_dev_'),
    );
    if (profiles.length) throw Error('A Chromium profile outlived its job');
    const peak = await fs
      .readFile('/sys/fs/cgroup/memory.peak', 'utf8')
      .catch(() => 'unavailable');
    console.log('Memory peak bytes:', peak.trim());
  };
  console.log(
    docker([
      'exec',
      worker,
      'node',
      '--input-type=module',
      '-e',
      'await (' + cleanup + ')()',
    ]),
  );
  assert.equal(
    docker([
      'inspect',
      '-f',
      '{{.HostConfig.NetworkMode}} {{.HostConfig.ReadonlyRootfs}} {{.Config.User}}',
      worker,
    ]),
    'none true node',
  );
} finally {
  try {
    if (created) docker(['rm', '-vf', worker]);
  } finally {
    docker(['volume', 'rm', volume]);
  }
}
