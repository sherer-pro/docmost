import { ConfigService } from '@nestjs/config';
import { lstat, unlink, chmod } from 'node:fs/promises';
import { createServer } from 'node:http';
import { EnvironmentService } from '../environment/environment.service';
import { HtmlPdfRendererService } from './html-pdf-renderer.service';
import {
  boundedBytes,
  MAX_PDF_JOB_BYTES,
  type PdfRenderJob,
} from './pdf-render-job';

// Standalone entry point. Do not bootstrap Nest, application workers or storage.
const env = new EnvironmentService(
  new ConfigService({ APP_URL: 'https://renderer.invalid' }),
);
const renderer = new HtmlPdfRendererService(env);
const timeout = env.getPdfRenderTimeoutMs();
const socket = '/run/docmost-pdf/renderer.sock';
const parallelJobs = 2;
let active = 0;

const server = createServer(async (req, res) => {
  if (
    req.method !== 'POST' ||
    req.url !== '/render' ||
    req.headers['content-type'] !== 'application/json'
  ) {
    res.writeHead(404).end();
    return;
  }
  if (active >= parallelJobs) {
    res.writeHead(503, { Connection: 'close' }).end();
    return;
  }
  active++;
  const cancellation = new AbortController();
  const timer = setTimeout(() => {
    cancellation.abort();
    req.destroy();
    res.destroy();
  }, timeout);
  res.once('close', () => cancellation.abort());
  try {
    const bytes = await boundedBytes(req, MAX_PDF_JOB_BYTES);
    const job: PdfRenderJob = JSON.parse(bytes.toString('utf8'));
    if (
      typeof job?.html !== 'string' ||
      !job.assets ||
      typeof job.assets !== 'object' ||
      Array.isArray(job.assets) ||
      Object.values(job.assets).some(
        (asset) =>
          !asset ||
          typeof asset.data !== 'string' ||
          !/^image\/[a-z\d.+-]+$/i.test(asset.type),
      )
    ) {
      res.writeHead(400).end();
      return;
    }
    const pdf = await renderer.renderLocally(
      job.html,
      {},
      cancellation.signal,
      job.assets,
    );
    if (pdf.length > MAX_PDF_JOB_BYTES)
      throw new Error('PDF exceeds output limit');
    res
      .writeHead(200, {
        'Content-Type': 'application/pdf',
        'Content-Length': pdf.length,
      })
      .end(pdf);
  } catch {
    if (!res.destroyed) res.writeHead(503).end();
  } finally {
    clearTimeout(timer);
    active--;
  }
});
server.headersTimeout = 5000;
server.requestTimeout = timeout;

async function main() {
  // The Compose volume belongs to exactly one worker per deployment.
  const previous = await lstat(socket).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== 'ENOENT') throw error;
    return undefined;
  });
  if (previous?.isSocket()) await unlink(socket);
  process.umask(0o077);
  server.listen(socket, () => {
    void chmod(socket, 0o600).catch(() => process.exit(1));
  });
}

void main().catch(() => process.exit(1));
