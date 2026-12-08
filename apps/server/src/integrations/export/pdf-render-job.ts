import { request } from 'node:http';
import { Readable } from 'node:stream';
import { load } from 'cheerio';
import { ServiceUnavailableException } from '@nestjs/common';

export const MAX_PDF_JOB_BYTES = 64 * 1024 * 1024;
const MAX_PDF_ASSET_BYTES = 16 * 1024 * 1024;

export interface PdfRenderJob {
  html: string;
  assets: Record<string, { type: string; data: string }>;
}

export interface RenderPdfOptions {
  attachmentToken?: string;
  attachmentTokens?: Record<string, string>;
}

export async function boundedBytes(
  stream: Readable,
  limit: number,
): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of stream) {
    const bytes = Buffer.from(chunk);
    total += bytes.length;
    if (total > limit) throw new Error('PDF size limit exceeded');
    chunks.push(bytes);
  }
  return Buffer.concat(chunks, total);
}

// Most images already arrive inlined by ExportService. Resolve remaining
// attachment images here so that the isolated worker needs no network or token.
export async function preparePdfRenderJob(
  html: string,
  origin: string,
  access: RenderPdfOptions,
  signal: AbortSignal,
): Promise<PdfRenderJob> {
  const assets: PdfRenderJob['assets'] = Object.create(null);
  let remaining = MAX_PDF_JOB_BYTES - Buffer.byteLength(html);
  if (remaining < 0) throw new Error('PDF document exceeds the render limit');
  const $ = load(html);
  const appOrigin = new URL(origin).origin;
  for (const img of $('img[src]').toArray()) {
    const raw = $(img).attr('src');
    if (!raw || raw.startsWith('data:')) continue;
    const url = URL.parse(raw, origin);
    if (!url || url.origin !== appOrigin) continue;
    const match =
      /^\/api\/(?:attachments\/files|files)\/public\/([\da-f-]{36})\/[^/]+$/i.exec(
        url.pathname,
      );
    if (!match || assets[url.href]) continue;
    const token = access.attachmentTokens
      ? access.attachmentTokens[match[1]]
      : access.attachmentToken?.trim();
    if (!token) throw new Error('PDF attachment is unavailable');
    // Reconstruct the canonical download path. Document URLs cannot select a
    // redirect target, credentials, query parameters, or a different API route.
    const download = new URL(
      '/api/attachments/files/public/' + match[1] + '/image',
      origin,
    );
    const response = await fetch(download, {
      headers: { 'x-attachment-token': token },
      redirect: 'error',
      signal,
    });
    const type = response.headers.get('content-type')?.split(';')[0].trim();
    if (
      !response.ok ||
      !response.body ||
      !type ||
      !/^image\/[a-z\d.+-]+$/i.test(type)
    ) {
      await response.body?.cancel();
      throw new Error('PDF attachment is unavailable');
    }
    const data = (
      await boundedBytes(
        Readable.fromWeb(response.body as any),
        Math.min(MAX_PDF_ASSET_BYTES, Math.floor((remaining * 3) / 4)),
      )
    ).toString('base64');
    remaining -= data.length;
    assets[url.href] = { type, data };
  }
  return { html, assets };
}

export async function submitPdfRenderJob(
  socketPath: string,
  job: PdfRenderJob,
  signal: AbortSignal,
) {
  const body = Buffer.from(JSON.stringify(job));
  if (body.length > MAX_PDF_JOB_BYTES)
    throw new Error('PDF render job exceeds the limit');
  try {
    return await new Promise<Buffer>((resolve, reject) => {
      const req = request(
        {
          socketPath,
          path: '/render',
          method: 'POST',
          signal,
          agent: false,
          headers: {
            'Content-Type': 'application/json',
            'Content-Length': body.length,
          },
        },
        (res) => {
          if (
            res.statusCode !== 200 ||
            res.headers['content-type'] !== 'application/pdf'
          ) {
            res.destroy();
            reject(new Error('PDF renderer unavailable'));
            return;
          }
          boundedBytes(res, MAX_PDF_JOB_BYTES).then(resolve, reject);
        },
      );
      req.once('error', reject);
      req.end(body);
    });
  } catch {
    throw new ServiceUnavailableException(
      'Protected PDF renderer is unavailable',
    );
  }
}
