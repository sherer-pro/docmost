import {
  Injectable,
  Logger,
  ServiceUnavailableException,
} from '@nestjs/common';
import { existsSync } from 'node:fs';
import type { Browser, HTTPRequest, Page } from 'puppeteer-core';
import { EnvironmentService } from '../environment/environment.service';
import { sanitizeUrlForLogging } from '../../common/logger/log-sanitizer.util';
import { MERMAID_SANITIZATION_POLICY } from '@docmost/api-contract';
import {
  preparePdfRenderJob,
  submitPdfRenderJob,
  type PdfRenderJob,
  type RenderPdfOptions,
} from './pdf-render-job';

const FALLBACK_CHROMIUM_PATHS = [
  '/usr/bin/chromium',
  '/usr/bin/chromium-browser',
  '/usr/bin/google-chrome-stable',
  '/usr/bin/google-chrome',
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
];

const allowedPdfAttachmentPathPrefixes = [
  '/api/attachments/files/public/',
  '/api/files/public/',
];

const allowedPdfDataUrlPattern =
  /^data:image\/(?:png|jpe?g|gif|webp);base64,[a-z0-9+/=\s]*$/i;

export function isAllowedPdfResourceUrl(
  rawUrl: string,
  appUrl: string,
): boolean {
  const normalizedUrl = rawUrl?.trim();
  if (!normalizedUrl) {
    return false;
  }

  if (normalizedUrl === 'about:blank') {
    return true;
  }

  if (normalizedUrl.toLowerCase().startsWith('data:')) {
    return allowedPdfDataUrlPattern.test(normalizedUrl);
  }

  let parsedUrl: URL;
  let parsedAppUrl: URL;
  try {
    parsedUrl = new URL(normalizedUrl);
    parsedAppUrl = new URL(appUrl);
  } catch {
    return false;
  }

  if (parsedUrl.origin !== parsedAppUrl.origin) {
    return false;
  }

  return allowedPdfAttachmentPathPrefixes.some((prefix) =>
    parsedUrl.pathname.startsWith(prefix),
  );
}

@Injectable()
export class HtmlPdfRendererService {
  private readonly logger = new Logger(HtmlPdfRendererService.name);

  constructor(private readonly environmentService: EnvironmentService) {}

  async render(
    htmlDocument: string,
    opts: RenderPdfOptions = {},
  ): Promise<Buffer> {
    const deadline = AbortSignal.timeout(
      this.environmentService.getPdfRenderTimeoutMs(),
    );
    const socket = this.environmentService.getPdfRendererSocket();
    if (socket) {
      const job = await preparePdfRenderJob(
        htmlDocument,
        this.environmentService.getAppUrl(),
        opts,
        deadline,
      );
      return submitPdfRenderJob(socket, job, deadline);
    }
    return this.renderLocally(htmlDocument, opts, deadline);
  }

  async renderLocally(
    htmlDocument: string,
    opts: RenderPdfOptions,
    signal: AbortSignal,
    assets?: PdfRenderJob['assets'],
  ): Promise<Buffer> {
    const browser = await this.launchBrowser(signal).catch(() => {
      throw new ServiceUnavailableException(
        'Protected PDF renderer is unavailable',
      );
    });
    let page: Awaited<ReturnType<Browser['newPage']>> | null = null;

    try {
      const timeout = this.environmentService.getPdfRenderTimeoutMs();
      page = await browser.newPage();
      page.setDefaultNavigationTimeout(timeout);
      page.setDefaultTimeout(timeout);
      await this.configureRequestInterception(
        page,
        opts.attachmentTokens,
        assets,
      );
      const attachmentToken = opts.attachmentToken?.trim();
      if (attachmentToken) {
        await page.setExtraHTTPHeaders({
          'x-attachment-token': attachmentToken,
        });
      }

      await page.setContent(htmlDocument, {
        waitUntil: 'domcontentloaded',
        timeout,
      });
      await page.waitForNetworkIdle({ idleTime: 500, timeout });
      await this.renderMermaidDiagrams(page);
      await this.assertAttachmentImagesLoaded(page);

      const pdfBuffer = await page.pdf({
        format: 'A4',
        printBackground: true,
        preferCSSPageSize: true,
        margin: {
          top: '16mm',
          right: '12mm',
          bottom: '16mm',
          left: '12mm',
        },
      });

      return Buffer.from(pdfBuffer);
    } finally {
      await browser.close();
    }
  }

  private async renderMermaidDiagrams(
    page: Awaited<ReturnType<Browser['newPage']>>,
  ): Promise<void> {
    const hasMermaidBlocks = await page.evaluate(() => {
      return Boolean(
        document.querySelector(
          'pre code.language-mermaid, pre code[class*="language-mermaid"], pre code[data-language="mermaid"]',
        ),
      );
    });

    if (!hasMermaidBlocks) {
      return;
    }

    const mermaidScriptPath = this.resolveMermaidScriptPath();
    if (!mermaidScriptPath) {
      return;
    }

    try {
      await page.addScriptTag({ path: mermaidScriptPath });
      await page.evaluate(async (sanitizationPolicy) => {
        const mermaid = (window as any).mermaid;
        if (!mermaid) {
          return;
        }

        mermaid.initialize({
          startOnLoad: false,
          securityLevel: 'strict',
          theme: 'default',
        });

        const allowedProtocols = new Set<string>(
          sanitizationPolicy.allowedProtocols,
        );
        const allowedDataImageMimeTypes = new Set<string>(
          sanitizationPolicy.allowedDataImageMimeTypes,
        );

        const isSafeSvgUrl = (value: string): boolean => {
          const normalizedValue = value.trim();
          if (!normalizedValue) {
            return true;
          }

          const lowerValue = normalizedValue.toLowerCase();
          let compactLowerValue = lowerValue;
          if (sanitizationPolicy.stripControlWhitespaceBeforeProtocolCheck) {
            compactLowerValue = '';
            for (const char of lowerValue) {
              const code = char.charCodeAt(0);
              if (code <= 0x1f || code === 0x7f || char.trim() === '') {
                continue;
              }
              compactLowerValue += char;
            }
          }
          if (
            lowerValue.startsWith('#') ||
            (lowerValue.startsWith('/') && !lowerValue.startsWith('//')) ||
            lowerValue.startsWith('./') ||
            lowerValue.startsWith('../')
          ) {
            return true;
          }

          const dataImageMatch = compactLowerValue.match(
            /^data:image\/([a-z0-9.+-]+);base64,/,
          );
          if (dataImageMatch) {
            return allowedDataImageMimeTypes.has(dataImageMatch[1]);
          }

          if (
            sanitizationPolicy.rejectProtocolRelative &&
            compactLowerValue.startsWith('//')
          ) {
            return false;
          }

          try {
            const parsedUrl = new URL(normalizedValue, window.location.href);
            return allowedProtocols.has(parsedUrl.protocol);
          } catch {
            return false;
          }
        };

        const parseSafeSvg = (svg: string): SVGElement | null => {
          const parser = new DOMParser();
          const svgDoc = parser.parseFromString(svg, 'image/svg+xml');
          const parserError = svgDoc.querySelector('parsererror');
          let svgRoot: Element | null = svgDoc.documentElement;
          if (parserError || svgRoot?.tagName.toLowerCase() !== 'svg') {
            const htmlDoc = parser.parseFromString(svg, 'text/html');
            svgRoot = htmlDoc.querySelector('svg');
          }
          if (!svgRoot) {
            return null;
          }

          const forbiddenTags = new Set<string>(
            sanitizationPolicy.forbiddenTags,
          );
          const uriAttrs = new Set<string>(sanitizationPolicy.uriAttributes);
          const elements = [
            svgRoot,
            ...Array.from(svgRoot.querySelectorAll('*')),
          ];

          for (const element of elements) {
            const tagName = element.tagName.toLowerCase();
            if (forbiddenTags.has(tagName)) {
              element.remove();
              continue;
            }

            for (const attribute of Array.from(element.attributes)) {
              const attrName = attribute.name.toLowerCase();
              const attrValue = attribute.value;

              if (attrName.startsWith('on')) {
                element.removeAttribute(attribute.name);
                continue;
              }

              if (attrName === 'style') {
                const hasUnsafeCss =
                  /expression\s*\(/i.test(attrValue) ||
                  /url\s*\(/i.test(attrValue) ||
                  /javascript\s*:/i.test(attrValue);
                if (hasUnsafeCss) {
                  element.removeAttribute(attribute.name);
                }
                continue;
              }

              if (uriAttrs.has(attrName) && !isSafeSvgUrl(attrValue)) {
                element.removeAttribute(attribute.name);
              }
            }
          }

          return document.importNode(svgRoot, true) as unknown as SVGElement;
        };

        const codeNodes = Array.from(
          document.querySelectorAll(
            'pre code.language-mermaid, pre code[class*="language-mermaid"], pre code[data-language="mermaid"]',
          ),
        );

        let renderedCount = 0;
        for (const codeNode of codeNodes) {
          const preNode = codeNode.closest('pre');
          if (!preNode) {
            continue;
          }

          const source = codeNode.textContent || '';
          if (!source.trim()) {
            continue;
          }

          try {
            const renderId = `docmost-mermaid-${renderedCount++}`;
            const renderResult = await mermaid.render(renderId, source);
            const svgRoot = parseSafeSvg(renderResult.svg);
            if (!svgRoot) {
              continue;
            }

            const figure = document.createElement('figure');
            figure.className = 'docmost-mermaid-figure';
            figure.replaceChildren(svgRoot);
            preNode.replaceWith(figure);
          } catch (err) {
            // Keep the original Mermaid source block if rendering fails.
          }
        }
      }, MERMAID_SANITIZATION_POLICY);
    } catch (err) {
      this.logger.warn('Failed to render Mermaid diagrams for PDF export', err);
    }
  }

  private async assertAttachmentImagesLoaded(
    page: Awaited<ReturnType<Browser['newPage']>>,
  ): Promise<void> {
    const failedAttachmentImages = await page.evaluate((pathPrefixes) => {
      return Array.from(document.images).filter((image) => {
        if (!image.complete || image.naturalWidth > 0) {
          return false;
        }

        try {
          const pathname = new URL(image.currentSrc || image.src).pathname;
          return pathPrefixes.some((prefix) => pathname.startsWith(prefix));
        } catch {
          return false;
        }
      }).length;
    }, allowedPdfAttachmentPathPrefixes);

    if (failedAttachmentImages > 0) {
      throw new Error(
        `PDF export failed to load ${failedAttachmentImages} attachment image resource(s)`,
      );
    }
  }

  private resolveMermaidScriptPath(): string | null {
    try {
      return require.resolve('mermaid/dist/mermaid.min.js');
    } catch (err) {
      this.logger.warn(
        'Mermaid package is unavailable. Mermaid code blocks will be exported as text.',
      );
      return null;
    }
  }

  private async configureRequestInterception(
    page: Page,
    attachmentTokens?: Record<string, string>,
    assets?: PdfRenderJob['assets'],
  ): Promise<void> {
    const appUrl = this.environmentService.getAppUrl();
    await page.setRequestInterception(true);
    page.on('request', (request: HTTPRequest) => {
      if (assets && /^https?:/.test(request.url())) {
        const asset =
          Object.prototype.hasOwnProperty.call(assets, request.url()) &&
          assets[request.url()];
        const action =
          asset && request.resourceType() === 'image'
            ? request.respond({
                contentType: asset.type,
                body: Buffer.from(asset.data, 'base64'),
              })
            : request.abort();
        void action.catch(() =>
          this.logger.debug('PDF request already closed'),
        );
        return;
      }
      const allowed = isAllowedPdfResourceUrl(request.url(), appUrl);
      const attachmentId = allowed
        ? this.getAttachmentIdFromResourceUrl(request.url(), appUrl)
        : null;
      const token = attachmentId ? attachmentTokens?.[attachmentId] : null;
      const action = !allowed
        ? request.abort()
        : attachmentId && attachmentTokens
          ? token
            ? request.continue({
                headers: {
                  ...request.headers(),
                  'x-attachment-token': token,
                },
              })
            : request.abort()
          : request.continue();

      action.catch((err) => {
        this.logger.warn(
          `Failed to handle PDF resource request ${sanitizeUrlForLogging(request.url())}`,
          err,
        );
      });
    });
  }

  private getAttachmentIdFromResourceUrl(
    rawUrl: string,
    appUrl: string,
  ): string | null {
    let url: URL;
    try {
      url = new URL(rawUrl, appUrl);
    } catch {
      return null;
    }
    for (const prefix of allowedPdfAttachmentPathPrefixes) {
      if (!url.pathname.startsWith(prefix)) continue;
      return url.pathname.slice(prefix.length).split('/')[0] || null;
    }
    return null;
  }

  private async launchBrowser(signal: AbortSignal): Promise<Browser> {
    const executablePath = this.resolveChromiumExecutablePath();
    const puppeteer = (await import('puppeteer-core')).default;
    const env: Record<string, string> = {};
    for (const key of [
      'PATH',
      'HOME',
      'TMPDIR',
      'TMP',
      'TEMP',
      'USERPROFILE',
      'LOCALAPPDATA',
      'SystemRoot',
      'XDG_CACHE_HOME',
      'XDG_CONFIG_HOME',
      'LANG',
    ]) {
      if (process.env[key]) env[key] = process.env[key];
    }

    return puppeteer.launch({
      executablePath,
      headless: true,
      env,
      pipe: true,
      signal,
      handleSIGINT: false,
      handleSIGHUP: false,
      handleSIGTERM: false,
      timeout: this.environmentService.getPdfRenderTimeoutMs(),
      args: ['--disable-dev-shm-usage', '--font-render-hinting=medium'],
    });
  }

  private resolveChromiumExecutablePath(): string {
    const configuredPath =
      this.environmentService.getPdfChromiumExecutablePath();
    if (configuredPath) {
      return configuredPath;
    }

    const detectedPath = FALLBACK_CHROMIUM_PATHS.find((path) =>
      existsSync(path),
    );
    if (detectedPath) {
      this.logger.debug(
        `Using detected Chromium executable path for PDF export: ${detectedPath}`,
      );
      return detectedPath;
    }

    throw new Error(
      'Unable to resolve Chromium executable path for PDF export. Set PDF_CHROMIUM_EXECUTABLE_PATH.',
    );
  }
}
