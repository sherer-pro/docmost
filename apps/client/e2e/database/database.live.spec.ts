import {
  expect,
  test as base,
  request as playwrightRequest,
  type Page,
  type APIRequestContext,
} from "@playwright/test";
import { randomUUID } from "node:crypto";
import { editorClipboard } from "./editor-clipboard";

const test = base.extend({
  serviceWorkers: async ({ browserName: _browserName }, provide, info) => {
    // Network interception cannot see requests controlled by a Service Worker.
    const injectsNetworkFault =
      /^live (database title|network failure|delayed response|TSV|empty database|sidebar pagination)/.test(
        info.title,
      );
    await provide(injectsNetworkFault ? "block" : "allow");
  },
});

async function editViewName(page: Page, name: string) {
  await page.getByRole("button", { name: /^View settings \(/ }).click();
  const settings = page.getByRole("dialog", {
    name: "View settings",
    exact: true,
  });
  await settings.getByRole("textbox", { name: "Name", exact: true }).fill(name);
  await settings.getByRole("button", { name: "Close", exact: true }).click();
}

for (const [index, theme, width] of [[0, 'light', 1440], [1, 'dark', 390]] as const)
  test(`live MCP OAuth consent and connected applications ${theme} ${width}`, async ({ page }, info) => {
    await page.addInitScript((value) => localStorage.setItem('mantine-color-scheme-value', value), theme);
    await page.setViewportSize({ width, height: 900 });
    await page.goto(fixture.mcpOAuth.consentRoutes[index]);
    await expect(page.getByRole('heading', { name: 'Authorize MCP application', exact: true })).toBeVisible();
    await expect(page.getByText(fixture.mcpOAuth.clientName, { exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Allow read access', exact: true })).toBeDisabled();
    await page.getByRole('textbox', { name: 'Select a space', exact: true }).click();
    await page.getByRole('option', { name: 'Database acceptance', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Allow read access', exact: true })).toBeEnabled();
    await page.screenshot({ path: info.outputPath(`mcp-oauth-consent-${theme}-${width}.png`) });
    let callbackReached = false;
    await page.route(`${fixture.mcpOAuth.callback}**`, async (route) => {
      callbackReached = true;
      const returnTo = new URL('/settings/account/connections', process.env.DATABASE_LIVE_URL).href;
      await route.fulfill({ status: 200, contentType: 'text/html', body: `<script>history.replaceState(null,"","/callback");location.replace(${JSON.stringify(returnTo)})</script>` });
    });
    await page.getByRole('button', { name: 'Allow read access', exact: true }).click();
    await expect(page).toHaveURL(/\/settings\/account\/connections$/);
    expect(callbackReached).toBe(true);
    await expect(page.getByRole('heading', { name: 'Connected applications', exact: true })).toBeVisible();
    const disconnect = page.getByRole('button', { name: 'Disconnect', exact: true }).first();
    await expect(disconnect).toBeVisible();
    await disconnect.click();
    await expect(disconnect).toBeHidden();
    await page.reload();
    await expect(page.getByRole('heading', { name: 'Connected applications', exact: true })).toBeVisible();
    await page.screenshot({ path: info.outputPath(`mcp-oauth-connections-${theme}-${width}.png`) });
  });

for (const [theme, width] of [
  ["light", 1440],
  ["dark", 390],
] as const)
  test(`live DOCX page export downloads native document ${theme} ${width}`, async ({
    page,
  }, info) => {
    await page.addInitScript(
      (value) => localStorage.setItem("mantine-color-scheme-value", value),
      theme,
    );
    await page.setViewportSize({ width, height: 900 });
    await page.goto(fixture.docx.route);
    await page.getByRole("button", { name: "Open menu", exact: true }).click();
    await page.getByRole("menuitem", { name: "Export", exact: true }).click();
    const modal = page.getByRole("dialog", {
      name: "Export page",
      exact: true,
    });
    await modal
      .getByRole("textbox", { name: "Select export format", exact: true })
      .click();
    await page
      .getByRole("option", { name: "Word (DOCX)", exact: true })
      .click();
    const downloading = page.waitForEvent("download");
    await modal.getByRole("button", { name: "Export", exact: true }).click();
    const download = await downloading;
    expect(download.suggestedFilename()).toMatch(/\.zip$/);
    const target = info.outputPath("page-docx.zip");
    await download.saveAs(target);
    const { readFile } = await import("node:fs/promises");
    const { createRequire } = await import("node:module");
    const { resolve } = await import("node:path");
    const require = createRequire(
      resolve(process.cwd(), "../server/package.json"),
    );
    const JSZip = require("jszip");
    const archive = await JSZip.loadAsync(await readFile(target));
    const document = Object.values(archive.files).find((entry: any) =>
      entry.name.endsWith(".docx"),
    ) as any;
    expect(document).toBeTruthy();
    const bytes = await document.async("nodebuffer");
    const content = await JSZip.loadAsync(bytes);
    expect(await content.file("word/document.xml").async("string")).toContain(
      "DOCX_BODY_EVIDENCE",
    );
    expect(
      Object.keys(content.files).some((name) =>
        /word\/media\/.*\.png$/.test(name),
      ),
    ).toBe(true);
    await expect(modal).toBeHidden();
    await page.screenshot({
      path: info.outputPath(`docx-export-${theme}-${width}.png`),
    });
  });
async function expectViewName(page: Page, name: string) {
  await page.getByRole("button", { name: /^View settings \(/ }).click();
  const settings = page.getByRole("dialog", {
    name: "View settings",
    exact: true,
  });
  await expect(
    settings.getByRole("textbox", { name: "Name", exact: true }),
  ).toHaveValue(name);
  await settings.getByRole("button", { name: "Close", exact: true }).click();
}

const fixture = JSON.parse(process.env.DATABASE_LIVE_FIXTURE!);
const sessions = JSON.parse(process.env.DATABASE_LIVE_SESSIONS!);

for (const [theme, width] of [['light', 1440], ['dark', 390]] as const)
  test(`live integration previews isolate viewer credentials ${theme} ${width}`, async ({ page, browser }, info) => {
    const admin = await browser.newContext({ storageState: sessions.admin, baseURL: process.env.DATABASE_LIVE_URL });
    const reader = await browser.newContext({ storageState: sessions.reader, baseURL: process.env.DATABASE_LIVE_URL });
    try {
      await api(admin.request, '/integration-previews/settings', 'PATCH', { enabled: true });
      await api(page.request, '/integration-previews/connections/github', 'PUT', { credential: 'synthetic-preview-browser' });
      await page.addInitScript((value) => localStorage.setItem('mantine-color-scheme-value', value), theme);
      await page.setViewportSize({ width, height: 900 });
      await page.goto(fixture.integrationPreviews.route);
      const card = page.locator('[data-type="integrationPreview"]');
      await expect(card.getByRole('link', { name: 'Private github metadata', exact: true })).toBeVisible();
      const other = await reader.newPage();
      await other.goto(fixture.integrationPreviews.route);
      await expect(other.locator('[data-type="integrationPreview"]')).toContainText('Public GitHub metadata');
      await expect(other.locator('[data-type="integrationPreview"]')).not.toContainText('Private github metadata');
      await page.reload();
      await expect(card).toContainText('Private github metadata');
      const saved = await api(page.request, `/pages/info?pageId=${fixture.integrationPreviews.pageId}`);
      expect(JSON.stringify(saved.content)).not.toContain('Private github metadata');
      await page.screenshot({ path: info.outputPath(`integration-preview-${theme}-${width}.png`) });
      await page.goto('/settings/account/connections?tab=previews');
      await expect(page.getByRole('heading', { name: 'Connected applications', exact: true })).toBeVisible();
      await expect(page.getByRole('tab', { name: 'MCP', exact: true })).toBeVisible();
      await expect(page.getByText('Configured', { exact: true })).toBeVisible();
      await page.getByRole('button', { name: 'Disconnect', exact: true }).click();
      await expect(page.getByText('Configured', { exact: true })).toHaveCount(0);
      await page.goto(fixture.integrationPreviews.route);
      await expect(card).toContainText('Public GitHub metadata');
    } finally {
      await api(page.request, '/integration-previews/connections/github', 'DELETE');
      await api(admin.request, '/integration-previews/settings', 'PATCH', { enabled: false });
      await reader.close();
      await admin.close();
    }
  });

const browserErrors = new WeakMap<Page, string[]>();
const browserErrorTasks = new WeakMap<Page, Promise<unknown>[]>();
test.beforeEach(async ({ page }) => {
  // The shared synthetic user can retain an AI drawer opened by an earlier case.
  await api(page.request, "/users/update", "POST", { aiPanelOpen: false });
  const errors: string[] = [];
  const tasks: Promise<unknown>[] = [];
  browserErrors.set(page, errors);
  browserErrorTasks.set(page, tasks);
  page.on("pageerror", (error) => errors.push(error.stack || error.message));
  page.on("console", (message) => {
    if (message.type() !== "error" || errors.length >= 100) return;
    errors.push(message.text().slice(0, 4000));
    tasks.push(
      Promise.allSettled(
        message.args().map((handle) =>
          handle.evaluate((value) => {
            if (!value || typeof value !== "object") return null;
            return {
              message:
                typeof value.message === "string"
                  ? value.message.slice(0, 500)
                  : undefined,
              stack:
                typeof value.stack === "string"
                  ? value.stack.slice(0, 1400)
                  : undefined,
              componentStack:
                typeof value.componentStack === "string"
                  ? value.componentStack.slice(0, 3000)
                  : undefined,
            };
          }),
        ),
      ).then((results) => {
        for (const result of results)
          if (result.status === "fulfilled" && result.value)
            errors.push(JSON.stringify(result.value));
      }),
    );
  });
});
test.afterEach(async ({ page, request }, info) => {
  const errors = browserErrors.get(page) ?? [];
  if (info.status !== info.expectedStatus) {
    if (!page.isClosed())
      await info.attach("navigation", {
        body: Buffer.from(page.url()),
        contentType: "text/plain",
      });
    if (!page.isClosed())
      await info.attach("page-readiness", {
        body: Buffer.from(
          JSON.stringify(
            await page.evaluate(() => ({
              loadingIndicators: document.querySelectorAll(
                '[aria-label="Loading..."]',
              ).length,
              dialogs: Array.from(
                document.querySelectorAll('[role="dialog"]'),
                (element) => ({
                  title: element.querySelector("h2")?.textContent,
                  labelledBy: element.getAttribute("aria-labelledby"),
                  labelledText: element
                    .getAttribute("aria-labelledby")
                    ?.split(/\s+/)
                    .map((id) => document.getElementById(id)?.textContent),
                  display: getComputedStyle(element).display,
                  visibility: getComputedStyle(element).visibility,
                  hidden: element.getAttribute("aria-hidden"),
                  ancestors: (() => {
                    const result = [];
                    let parent = element.parentElement;
                    while (parent && result.length < 5) {
                      result.push({
                        tag: parent.tagName,
                        hidden: parent.getAttribute("aria-hidden"),
                        inert: parent.hasAttribute("inert"),
                        display: getComputedStyle(parent).display,
                        visibility: getComputedStyle(parent).visibility,
                      });
                      parent = parent.parentElement;
                    }
                    return result;
                  })(),
                }),
              ),
              assets: performance
                .getEntriesByType("resource")
                .filter((entry) => /\/assets\/.*\.js$/.test(entry.name))
                .slice(-25)
                .map((entry) => ({
                  path: new URL(entry.name).pathname,
                  start: entry.startTime,
                  duration: entry.duration,
                })),
              api: performance
                .getEntriesByType("resource")
                .filter((entry) =>
                  new URL(entry.name).pathname.startsWith("/api/"),
                )
                .slice(-30)
                .map((entry) => ({
                  path: new URL(entry.name).pathname,
                  start: entry.startTime,
                  duration: entry.duration,
                })),
              navigation: performance
                .getEntriesByType("navigation")
                .map((entry) => ({
                  start: entry.startTime,
                  duration: entry.duration,
                })),
            })),
          ),
        ),
        contentType: "application/json",
      });
    await Promise.race([
      Promise.allSettled(browserErrorTasks.get(page) ?? []),
      new Promise((resolve) => setTimeout(resolve, 1000)),
    ]);
    if (errors.length)
      await info.attach("browser-errors", {
        body: Buffer.from(errors.join("\n\n")),
        contentType: "text/plain",
      });
  }
  if (info.title.startsWith("live record editor")) {
    if (!page.isClosed()) await page.close();
    await api(request, "/pages/actions/update", "POST", {
      pageId: fixture.ids[103],
      title: "Row 0103",
    });
  }
});
const notesId = fixture.properties[0].id;
const cell = (page: Page, index: number, property = 0) =>
  page.locator(
    `[data-database-cell-key="${fixture.ids[index]}:${fixture.properties[property].id}"]`,
  );
async function api(
  request: APIRequestContext,
  endpoint: string,
  method = "GET",
  data?: unknown,
) {
  const cookiesBefore = (await request.storageState()).cookies;
  const csrfCookiesBefore = cookiesBefore.filter(
    (cookie) => cookie.name === "csrfToken",
  );
  const csrf = csrfCookiesBefore[0]?.value;
  const response = await request.fetch(`/api${endpoint}`, {
    method,
    data,
    headers: {
      Origin: process.env.DATABASE_LIVE_URL!,
      Referer: `${process.env.DATABASE_LIVE_URL}/`,
      ...(csrf ? { "x-csrf-token": csrf } : {}),
    },
  });
  if (!response.ok()) {
    const knownCsrfReasons = {
      "CSRF origin validation failed": "csrf_origin_validation_failed",
      "CSRF token validation failed": "csrf_token_validation_failed",
    } as const;
    const envelope = await response.json().catch(() => null);
    const candidateMessage = envelope?.message;
    const serverMessage = typeof candidateMessage === "string" &&
      Object.hasOwn(knownCsrfReasons, candidateMessage)
      ? candidateMessage as keyof typeof knownCsrfReasons : null;
    const cookiesAfter = (await request.storageState()).cookies.filter(
      (cookie) => cookie.name === "csrfToken",
    );
    const target = new URL(`/api${endpoint}`, process.env.DATABASE_LIVE_URL!);
    const appliesToTarget = (cookie: (typeof csrfCookiesBefore)[number]) => {
      const domain = cookie.domain.replace(/^\./, "");
      const domainMatches = target.hostname === domain ||
        (cookie.domain.startsWith(".") && target.hostname.endsWith(`.${domain}`));
      const pathMatches = target.pathname === cookie.path ||
        target.pathname.startsWith(cookie.path.endsWith("/") ? cookie.path : `${cookie.path}/`);
      return domainMatches && pathMatches &&
        (!cookie.secure || target.protocol === "https:") &&
        (cookie.expires <= 0 || cookie.expires > Date.now() / 1000);
    };
    const applicable = csrfCookiesBefore.filter(appliesToTarget);
    await test.info().attach("api-error-csrf-diagnostic", {
      contentType: "application/json",
      body: Buffer.from(JSON.stringify({
        method, endpoint: endpoint.split("?")[0], status: response.status(),
        reasonCode: serverMessage ? knownCsrfReasons[serverMessage] : "unclassified_http_error",
        serverMessage,
        configuredOriginMatchesTarget: new URL(process.env.DATABASE_LIVE_URL!).origin === target.origin,
        totalCookieCountBefore: cookiesBefore.length,
        csrfCookieCountBefore: csrfCookiesBefore.length,
        csrfCookieCountAfter: cookiesAfter.length,
        csrfHeaderPresent: Boolean(csrf),
        applicableCsrfCookieCount: applicable.length,
        selectedHeaderMatchesEveryApplicableCookie: applicable.length > 0 &&
          applicable.every((cookie) => cookie.value === csrf),
        csrfCookieValuesUnchangedAfterResponse: csrfCookiesBefore.length === cookiesAfter.length &&
          csrfCookiesBefore.every((before) => cookiesAfter.some((after) =>
            before.domain === after.domain && before.path === after.path && before.value === after.value)),
        csrfCookies: csrfCookiesBefore.map((cookie, index) => ({
          domain: cookie.domain, path: cookie.path, secure: cookie.secure,
          httpOnly: cookie.httpOnly, sameSite: cookie.sameSite,
          selectedForHeader: index === 0, appliesToTarget: appliesToTarget(cookie),
        })),
      })),
    });
  }
  expect(
    response.ok(),
    `${method} ${endpoint.split("?")[0]}: ${response.status()}`,
  ).toBe(true);
  if (response.status() === 204) return;
  const value = await response.json();
  return value.data ?? value;
}
async function row(page: Page, index: number) {
  const result = await api(
    page.request,
    `/databases/${fixture.databaseId}/rows?limit=100`,
  );
  return result.items.find((item: any) => item.pageId === fixture.ids[index]);
}
async function open(page: Page, expectedRows = 900) {
  const initialPage = page.waitForResponse(
    (response) =>
      new URL(response.url()).pathname === "/api/pages/info" && response.ok(),
  );
  await page.goto(fixture.route);
  await initialPage;
  await expect(
    page.getByText(`Rows: ${expectedRows}`, { exact: true }),
  ).toBeVisible();
  await expect(cell(page, 101)).toBeVisible();
}
for (const failure of [false, true]) {
  test(`live database title ${failure ? "retries the unsaved draft" : "serializes delayed writes"}`, async ({
    page,
    request,
  }) => {
    const endpoint = `/databases/${fixture.databaseId}`;
    const original = (await api(request, endpoint)).name;
    const calls: string[] = [];
    let release!: () => void;
    const first = new Promise<void>((resolve) => (release = resolve));
    await page.route(`**/api${endpoint}`, async (route) => {
      if (route.request().method() !== "PATCH") return route.continue();
      calls.push(route.request().postDataJSON().name);
      if (calls.length === 1) {
        if (failure) return route.fulfill({ status: 503, json: {} });
        await first;
      }
      return route.continue();
    });

    try {
      await open(page);
      const title = page
        .locator("[contenteditable=true]")
        .filter({
          has: page.locator("h1"),
        })
        .first();
      await title.click();
      const rename = async (value: string) => {
        await page.keyboard.press("Control+a");
        await page.keyboard.insertText(value);
      };
      const last = "Final database title";
      await rename(failure ? last : "First edit");
      if (failure) {
        await page.keyboard.press("Tab");
        const retry = page.getByRole("button", {
          name: "Try again",
          exact: true,
        });
        await expect(retry).toBeVisible();
        await expect(title).toHaveText(last);
        expect((await api(request, endpoint)).name).toBe(original);
        await retry.click();
      } else {
        await expect.poll(() => calls.length).toBe(1);
        await rename("Intermediate edit");
        await page.keyboard.press("Control+s");
        await rename(last);
        await page.keyboard.press("Tab");
        // Hold the first request beyond the debounce window.
        await page.waitForTimeout(820);
        expect(calls).toEqual(["First edit"]);
        release();
      }
      await expect
        .poll(async () => (await api(request, endpoint)).name)
        .toBe(last);
      await expect(title).toHaveText(last);
      await expect(
        page.getByRole("treeitem", { name: last, exact: true }),
      ).toBeVisible();
      await expect(page).toHaveURL(/final-database-title-/);
      expect(calls).toEqual([failure ? last : "First edit", last]);
      await page.reload();
      await expect(title).toHaveText(last);
    } finally {
      release();
      await page.close();
      await api(request, endpoint, "PATCH", { name: original });
    }
  });
}

const gridViewport = (page: Page) =>
  page
    .locator("[data-database-grid]")
    .filter({ has: page.locator("[data-database-cell-key]") });
async function selectShared(page: Page) {
  await page.getByRole("textbox", { name: "View", exact: true }).click();
  await page.getByRole("option", { name: "Shared view", exact: true }).click();
  await expect(
    page.getByRole("textbox", { name: "View", exact: true }),
  ).toHaveValue("Shared view");
}

test("live AI cell preview, explicit approval and durable row receipt", async ({
  page,
}, info) => {
  await open(page);
  await api(
    page.request,
    `/ai/conversations/${fixture.aiApproval.conversationId}/actions/open`,
    "POST",
    {},
  );
  await page.getByRole("button", { name: /Open AI assistant/i }).click();
  const aside = page.locator("#docmost-context-aside");
  const preview = aside.getByRole("group", {
    name: "Proposed page change",
    exact: true,
  });
  await expect(preview).toBeVisible();
  await expect(preview.getByRole("row")).toHaveCount(3);
  await expect(preview.getByText("Alpha", { exact: true })).toHaveCount(2);
  await expect(preview.getByText("Beta", { exact: true })).toHaveCount(2);
  await preview.scrollIntoViewIfNeeded();
  await page.screenshot({ path: info.outputPath("ai-database-preview.png") });
  await aside.getByRole("button", { name: "Approve", exact: true }).click();
  await expect(
    aside.getByText("Applied rows: 2", { exact: true }),
  ).toBeVisible();
  const run = await api(page.request, `/ai/runs/${fixture.aiApproval.runId}`);
  expect(
    run.steps.find((step: any) => step.id === fixture.aiApproval.stepId).result
      .updatedRows,
  ).toEqual(fixture.ids.slice(154, 156));
  await aside.getByRole("button", { name: "Close panel", exact: true }).click();
  await expect(aside).toHaveAttribute("aria-hidden", "true");
  await expect
    .poll(
      async () =>
        (await api(page.request, "/users/me")).user?.settings?.preferences
          ?.aiPanelOpen,
    )
    .toBe(false);
});

for (const [width, theme] of [
  [1440, "light"],
  [390, "dark"],
] as const) {
  test(`live AI database results keep the frozen selection and private access ${theme} ${width}`, async ({
    page,
    browser,
  }, info) => {
    const results = fixture.aiApproval.results;
    await page.setViewportSize({ width, height: 1000 });
    await page.addInitScript(
      (scheme) => localStorage.setItem("mantine-color-scheme-value", scheme),
      theme,
    );
    if (width === 1440) {
      await open(page);
      await api(
        page.request,
        `/ai/conversations/${results.conversationId}/actions/open`,
        "POST",
        {},
      );
      await page.getByRole("button", { name: /Open AI assistant/i }).click();
      const card = page.locator(
        `[data-ai-database-result="${results.stepId}"]`,
      );
      await expect(
        card.getByText("Records included: 3", { exact: true }),
      ).toBeVisible();
      await card
        .getByRole("link", { name: "View matching records", exact: true })
        .click();
    } else {
      await page.goto(results.resultUrl);
    }
    await expect(page).toHaveURL(new RegExp(results.resultUrl));
    const resultPage = page.getByTestId("ai-database-results-page");
    await expect(
      resultPage.getByRole("heading", {
        name: "AI database results",
        exact: true,
      }),
    ).toBeVisible();
    await expect(
      resultPage.getByText("Selected records: 3", { exact: true }),
    ).toBeVisible();
    await expect(
      resultPage.getByText(results.displayTotal, { exact: true }),
    ).toBeVisible();
    await expect(resultPage.locator("tbody tr")).toHaveCount(3);
    for (const id of results.selectedPageIds)
      await expect(
        resultPage.locator(`[data-ai-database-result-row="${id}"]`),
      ).toBeAttached();
    await expect(resultPage.getByRole("textbox")).toHaveCount(0);
    await expect(
      resultPage.getByRole("button", { name: "Edit", exact: true }),
    ).toHaveCount(0);
    await resultPage.getByText("Selection conditions", { exact: true }).click();
    await expect(resultPage.getByText(/Sort:.*Descending/)).toBeVisible();
    await expect(
      resultPage.getByText(
        `Columns: Title, ${fixture.properties[1].name}, ${fixture.properties[0].name}`,
        { exact: true },
      ),
    ).toBeVisible();
    await page.screenshot({
      path: info.outputPath(`ai-database-results-${theme}-${width}.png`),
      fullPage: true,
    });
    await page.reload();
    await expect(resultPage.locator("tbody tr")).toHaveCount(3);
    const context = await browser.newContext({
      storageState: sessions.reader,
      viewport: { width, height: 1000 },
    });
    try {
      const other = await context.newPage();
      await other.goto(results.resultUrl);
      const denied = other.getByTestId("ai-database-results-page");
      await expect(
        denied.getByText("Database results are unavailable.", { exact: true }),
      ).toBeVisible();
      await expect(denied.locator("tbody tr")).toHaveCount(0);
    } finally {
      await context.close();
    }
  });
}

test("live result links highlight matches and navigate without enabling page writes", async ({
  page,
}) => {
  await page.goto(
    `${fixture.searchPage.route}?find=${encodeURIComponent(fixture.searchPage.query)}`,
  );
  await expect(page.getByPlaceholder("Find", { exact: true })).toHaveValue(
    fixture.searchPage.query,
  );
  await expect(page.locator(".tiptap .search-result")).toHaveCount(2);
  await expect(page.locator(".tiptap .search-result-current")).toHaveCount(1);
  await page
    .getByRole("button", { name: "Next match (Enter)", exact: true })
    .click();
  await expect(page.getByText("2/2", { exact: true })).toBeVisible();
});

test("live sidebar pagination preserves roots and waits for explicit retry", async ({
  page,
}) => {
  let attempts = 0;
  // Keep the pagination fault independent of the order of other live fixtures.
  const first = {
    id: fixture.databasePageId,
    databaseId: fixture.databaseId,
    nodeType: "database",
    spaceId: fixture.spaceId,
    slugId: fixture.route.split("/").at(-1),
    title: "First database",
    position: "a0",
    parentPageId: null,
    hasChildren: false,
  };
  const second = {
    ...first,
    id: randomUUID(),
    databaseId: fixture.otherDatabaseId,
    slugId: fixture.otherRoute.split("/").at(-1),
    title: "Second database",
    position: "a1",
  };
  await page.route("**/api/pages/sidebar-pages?**", async (route) => {
    const params = new URL(route.request().url()).searchParams;
    if (params.get("spaceId") !== fixture.spaceId || params.has("pageId")) {
      return route.continue();
    }
    const cursor = params.get("cursor");
    if (cursor === "next") {
      attempts += 1;
      if (attempts === 1) return route.fulfill({ status: 503, json: {} });
      return route.fulfill({
        json: { success: true, status: 200, data: { items: [second], meta: {} } },
      });
    }
    await route.fulfill({
      json: {
        success: true,
        status: 200,
        data: { items: [first], meta: { nextCursor: "next" } },
      },
    });
  });
  await page.goto(fixture.route.split("/db/")[0]);
  const loadMore = page.getByRole("button", { name: "Load more", exact: true });
  const firstRoot = page.getByRole("treeitem", { name: "First database", exact: true });
  await expect(firstRoot).toBeVisible();
  expect(attempts).toBe(0);
  await loadMore.click();
  const retry = page.getByRole("button", { name: /Failed to load subpages.*Retry/ });
  await expect(retry).toBeVisible();
  await expect(firstRoot).toBeVisible();
  // Give an unguarded query effect a chance to repeat a failed fetch.
  await page.waitForTimeout(500);
  expect(attempts).toBe(1);
  await retry.click();
  await expect(page.getByRole("treeitem", { name: "Second database", exact: true })).toBeVisible();
  await expect(retry).toBeHidden();
  expect(attempts).toBe(2);
});

test("live subpage order is saved without changing the page tree order", async ({
  page,
}) => {
  test.setTimeout(90000);
  await page.goto(fixture.searchPage.route);
  const block = page.getByRole("navigation", { name: "Subpages", exact: true });
  await expect(block.getByRole("link")).toHaveText([
    "Alpha child",
    "Zulu child",
  ]);
  await page
    .getByTestId("page-state-segmented-control")
    .locator("label")
    .filter({ hasText: /^Edit$/ })
    .click();
  await block.getByRole("textbox", { name: "Subpage order" }).click();
  await page.getByRole("option", { name: "Manual order", exact: true }).click();
  await expect(block.getByRole("link")).toHaveText([
    "Zulu child",
    "Alpha child",
  ]);
  await expect
    .poll(
      async () => {
        const pageData = await api(
          page.request,
          `/pages/info?pageId=${fixture.searchPage.id}`,
        );
        return pageData.content.content.find(
          (node: any) => node.type === "subpages",
        )?.attrs.sort;
      },
      { timeout: 55000 },
    )
    .toBe("manual");
  await page.reload();
  await expect(
    page
      .getByRole("navigation", { name: "Subpages", exact: true })
      .getByRole("link"),
  ).toHaveText(["Zulu child", "Alpha child"]);
});

for (const theme of ["light", "dark"])
  for (const width of [1440, 390])
    test(`live attachment gallery keeps its context ${theme} ${width}`, async ({
      page,
    }, info) => {
      await page.addInitScript(
        (value) => localStorage.setItem("mantine-color-scheme-value", value),
        theme,
      );
      await page.setViewportSize({ width, height: 1000 });
      await page.goto(fixture.gallery.route);
      if (width < 600) {
        await page
          .getByRole("button", { name: "Open menu", exact: true })
          .click();
        await page
          .getByRole("menuitem", { name: "Page details", exact: true })
          .click();
      } else {
        await page
          .getByRole("button", { name: "Page details", exact: true })
          .click();
      }
      const details = page.getByRole("dialog", {
        name: "Page details",
        exact: true,
      });
      await details
        .getByRole("tab", { name: "Attachments", exact: true })
        .click();
      await expect(
        details.getByRole("button", { name: "01-gallery.png", exact: true }),
      ).toBeVisible();
      await expect(
        details.getByText("private-filename-must-not-leak.txt", {
          exact: true,
        }),
      ).toHaveCount(0);
      await details
        .getByRole("button", { name: "01-gallery.png", exact: true })
        .click();
      const preview = page.getByRole("dialog", {
        name: "01-gallery.png",
        exact: true,
      });
      await expect(
        preview.getByRole("img", { name: "01-gallery.png", exact: true }),
      ).toBeVisible();
      await preview
        .getByRole("button", { name: "Zoom in", exact: true })
        .click();
      await expect(preview.locator("output")).toHaveText("125%");
      await preview.getByRole("button", { name: "Next", exact: true }).click();
      await expect(
        page.getByRole("dialog", { name: "02-historical.txt", exact: true }),
      ).toBeVisible();
      await page.keyboard.press("Escape");
      await expect(
        page.getByRole("dialog", { name: "02-historical.txt", exact: true }),
      ).toHaveCount(0);
      await expect(details).toBeVisible();
      await details
        .getByRole("textbox", { name: "Search", exact: true })
        .fill("gallery");
      await expect(
        details.getByRole("button", { name: "02-historical.txt", exact: true }),
      ).toHaveCount(0);
      await page.screenshot({
        path: info.outputPath("attachment-gallery.png"),
      });
      await details
        .getByRole("button", { name: "Go to usage", exact: true })
        .click();
      await expect(details).toHaveCount(0);
      await expect(page.locator(".tiptap img").first()).toBeInViewport();
    });

async function resetEditorBlocks(
  page: Page,
  content = fixture.editorBlocks.content,
) {
  await api(page.request, "/pages/actions/update", "POST", {
    pageId: fixture.editorBlocks.pageId,
    format: "json",
    operation: "replace",
    content,
  });
  await page.goto(fixture.editorBlocks.route);
}

test("live footnotes create, edit, search, conflict and survive reload", async ({
  page,
  browser,
}, info) => {
  test.setTimeout(120000);
  await resetEditorBlocks(page);
  const footer = page.locator('section[role="doc-endnotes"]');
  await expect(
    footer.getByText("First canonical note", { exact: true }),
  ).toBeVisible();
  await expect(page.locator('[role="doc-noteref"]')).toHaveText(["1", "2"]);
  await page
    .getByTestId("page-state-segmented-control")
    .locator("label")
    .filter({ hasText: /^Edit$/ })
    .click();
  await expect(
    footer.getByRole("button", { name: "Edit", exact: true }).first(),
  ).toBeVisible();
  const body = page.getByRole("textbox", { name: "Editor", exact: true });
  const note = footer.getByRole("textbox", { name: "Footnote 3", exact: true });
  const selectionTrace: unknown[] = [];
  const recordSelection = async (stage: string) => {
    selectionTrace.push(
      await body.evaluate((element, label) => {
        const editor = (element as any).editor;
        const selection = window.getSelection();
        return {
          stage: label,
          dom: {
            anchor: selection?.anchorNode?.textContent?.slice(0, 200),
            offset: selection?.anchorOffset,
          },
          model: editor?.state.selection.toJSON(),
          parent: editor?.state.selection.$from.parent.type.name,
          path: editor?.state.selection.$from.path
            .filter((value: any) => value?.type?.name)
            .map((value: any) => value.type.name),
          paragraphs: [...element.querySelectorAll(":scope > p")].map(
            (paragraph) => paragraph.textContent,
          ),
        };
      }, stage),
    );
  };
  try {
    await body.locator(":scope > p").last().click();
    await recordSelection("click");
    await page.keyboard.press("Control+End");
    await expect
      .poll(() =>
        body.evaluate((element) => {
          const selected = window.getSelection()?.anchorNode;
          const selectedParagraph = selected?.parentElement?.closest("p");
          return (
            selectedParagraph === element.querySelector(":scope > p:last-child")
          );
        }),
      )
      .toBe(true);
    await recordSelection("Control+End");
    await page.keyboard.press("Enter");
    await recordSelection("Enter");
    await page.keyboard.type("/Footnote");
    await recordSelection("slash");
    await page
      .locator("#slash-command")
      .getByRole("button", { name: /^Footnote/ })
      .click();
    await recordSelection("created");
    await expect(note).toBeVisible();
  } finally {
    await info.attach("footnote-selection", {
      body: Buffer.from(JSON.stringify(selectionTrace)),
      contentType: "application/json",
    });
  }
  await note.fill("Browser-created footnote");
  await footer.getByRole("button", { name: "Save", exact: true }).click();
  await body.click({ position: { x: 4, y: 4 } });
  await page.keyboard.press("Control+z");
  await expect(
    footer.getByText("Browser-created footnote", { exact: true }),
  ).toHaveCount(0);
  await page.keyboard.press("Control+Shift+z");
  await expect(
    footer.getByText("Browser-created footnote", { exact: true }),
  ).toBeVisible();
  await expect(page.locator('[role="doc-noteref"]')).toHaveText([
    "1",
    "2",
    "3",
  ]);
  await expect
    .poll(
      async () =>
        JSON.stringify(
          (
            await api(
              page.request,
              `/pages/info?pageId=${fixture.editorBlocks.pageId}`,
            )
          ).content,
        ),
      { timeout: 55000 },
    )
    .toContain("Browser-created footnote");
  await page.goto(
    `${fixture.editorBlocks.route}?find=${encodeURIComponent("Browser-created footnote")}`,
  );
  await expect(footer.locator(".search-result-current")).toHaveText(
    "Browser-created footnote",
  );
  await page.screenshot({ path: info.outputPath("footnotes-search.png") });
  await page
    .getByRole("button", { name: "Close (Escape)", exact: true })
    .click();
  const first = footer.locator("li").first();
  await first.getByRole("button", { name: "Edit", exact: true }).click();
  await first.getByRole("textbox").fill("Local unsaved draft");
  const context = await browser.newContext({ storageState: sessions.editor });
  try {
    const other = await context.newPage();
    await other.goto(fixture.editorBlocks.route);
    const remote = other.locator('section[role="doc-endnotes"] li').first();
    await remote.getByRole("button", { name: "Edit", exact: true }).click();
    await remote.getByRole("textbox").fill("Concurrent canonical note");
    await remote.getByRole("button", { name: "Save", exact: true }).click();
    await expect
      .poll(
        async () =>
          JSON.stringify(
            (
              await api(
                page.request,
                `/pages/info?pageId=${fixture.editorBlocks.pageId}`,
              )
            ).content,
          ),
        { timeout: 55000 },
      )
      .toContain("Concurrent canonical note");
    await first.getByRole("button", { name: "Save", exact: true }).click();
    await expect(first.getByRole("alert")).toBeVisible();
    await expect(first.getByRole("textbox")).toHaveValue("Local unsaved draft");
    await first.getByRole("button", { name: "Cancel", exact: true }).click();
    await expect(
      first.getByText("Concurrent canonical note", { exact: true }),
    ).toBeVisible();
  } finally {
    await context.close();
  }
  await page.reload();
  await expect(
    footer.getByText("Browser-created footnote", { exact: true }),
  ).toBeVisible();
});

test("live tabs persist edits, reveal hidden matches and present databases read-only", async ({
  page,
  browser,
}, info) => {
  test.setTimeout(120000);
  const content = structuredClone(fixture.editorBlocks.content);
  content.content[0].content[1].content.push({
    type: "databaseEmbed",
    attrs: { databaseId: fixture.databaseId },
  });
  const currentUser = (await api(page.request, "/users/me")).user;
  await info.attach("tabs-initial-mode", {
    contentType: "application/json",
    body: Buffer.from(
      JSON.stringify({
        previous:
          currentUser.settings?.preferences?.pageEditModeByPageId?.[
            fixture.editorBlocks.pageId
          ] ?? null,
        requested: "read",
      }),
    ),
  });
  await api(page.request, "/users/update", "POST", {
    pageEditModeByPageId: {
      ...currentUser.settings?.preferences?.pageEditModeByPageId,
      [fixture.editorBlocks.pageId]: "read",
    },
  });
  await resetEditorBlocks(page, content);
  await expect(
    page
      .getByTestId("page-state-segmented-control")
      .getByRole("radio", { name: "Read", exact: true }),
  ).toBeChecked();
  await expect(
    page.getByRole("textbox", { name: "Editor", exact: true }).first(),
  ).toHaveAttribute("contenteditable", "false");
  const tabs = page.locator("[data-docmost-tabs-scope]").first();
  await expect(
    tabs.getByText("Visible tab evidence", { exact: true }),
  ).toBeVisible();
  await tabs.getByRole("tab", { name: "Details", exact: true }).click();
  await expect(
    tabs.getByText("Hidden tab evidence", { exact: true }),
  ).toBeVisible();
  await page
    .getByTestId("page-state-segmented-control")
    .locator("label")
    .filter({ hasText: /^Edit$/ })
    .click();
  await expect(
    tabs.getByRole("button", { name: "Tab actions", exact: true }),
  ).toBeVisible();
  await expect(
    tabs.getByRole("tab", { name: "Details", exact: true }),
  ).toHaveAttribute("aria-selected", "true");
  await tabs.getByRole("button", { name: "Tab actions", exact: true }).click();
  await page.getByRole("menuitem", { name: "Rename", exact: true }).click();
  const rename = page.getByRole("dialog", { name: "Rename", exact: true });
  await rename
    .getByRole("textbox", { name: "Name", exact: true })
    .fill("Renamed live tab");
  await rename.getByRole("button", { name: "Save", exact: true }).click();
  await expect
    .poll(
      async () =>
        JSON.stringify(
          (
            await api(
              page.request,
              `/pages/info?pageId=${fixture.editorBlocks.pageId}`,
            )
          ).content,
        ),
      { timeout: 55000 },
    )
    .toContain("Renamed live tab");
  await page.goto(
    `${fixture.editorBlocks.route}?find=${encodeURIComponent("Hidden tab evidence")}`,
  );
  await expect(tabs.locator(".search-result-current")).toBeVisible();
  await expect(
    tabs.getByRole("tab", { name: "Renamed live tab", exact: true }),
  ).toHaveAttribute("aria-selected", "true");
  await page
    .getByRole("button", { name: "Close (Escape)", exact: true })
    .click();
  await page.getByRole("button", { name: "Open menu", exact: true }).click();
  await page
    .getByRole("menuitem", { name: "Present page", exact: true })
    .click();
  const presentation = page.getByRole("dialog", {
    name: "Present page",
    exact: true,
  });
  await expect(presentation).toBeVisible();
  await presentation
    .getByRole("tab", { name: "Renamed live tab", exact: true })
    .click();
  await expect(
    presentation.getByText("Rows: 900", { exact: true }),
  ).toBeVisible();
  await expect(
    presentation.getByRole("button", { name: "Add row", exact: true }),
  ).toHaveCount(0);
  await expect(presentation.locator('[contenteditable="true"]')).toHaveCount(0);
  await expect(
    presentation.getByRole("button", { name: "Tab actions", exact: true }),
  ).toHaveCount(0);
  await page.screenshot({
    path: info.outputPath("tabs-presentation-readonly.png"),
  });
  await presentation
    .getByRole("button", { name: "Close", exact: true })
    .click();
  const context = await browser.newContext({ storageState: sessions.reader });
  try {
    const reader = await context.newPage();
    await reader.goto(fixture.editorBlocks.route);
    await reader
      .getByRole("tab", { name: "Renamed live tab", exact: true })
      .click();
    await expect(
      reader.getByText("Hidden tab evidence", { exact: true }),
    ).toBeVisible();
    await expect(
      reader.getByRole("button", { name: "Tab actions", exact: true }),
    ).toHaveCount(0);
  } finally {
    await context.close();
  }
});

test("live template author returns to the source and previews a linked draft", async ({
  page,
}, info) => {
  const source = await api(page.request, "/pages", "POST", {
    spaceId: fixture.spaceId,
    parentPageId: fixture.emptyTemplates.parentId,
    title: "Design brief",
  });
  await api(page.request, "/pages/actions/update", "POST", {
    pageId: source.id,
    format: "json",
    operation: "replace",
    content: {
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [{ type: "text", text: "Template draft evidence" }],
        },
      ],
    },
  });
  await page.setViewportSize({ width: 360, height: 740 });
  await page.goto(`/s/${fixture.emptyTemplates.spaceSlug}/p/${source.slugId}`);
  const editor = page.getByRole("textbox", { name: "Editor", exact: true });
  await expect(editor).toContainText("Template draft evidence");
  const dialog = page.getByRole("dialog", { name: "Create template" });
  const openForm = async () => {
    await page.locator('[data-page-header-action="menu"]').click();
    await page
      .getByRole("menuitem", { name: "Create template from this page" })
      .click();
    await expect(
      dialog.getByRole("button", { name: "Change", exact: true }),
    ).toBeVisible();
    await expect(
      dialog.getByRole("textbox", { name: "Search pages" }),
    ).toHaveCount(0);
    expect(
      await dialog.evaluate((node) => node.scrollWidth - node.clientWidth),
    ).toBeLessThanOrEqual(1);
  };
  await openForm();
  await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(editor).toContainText("Template draft evidence");
  expect(page.url()).toContain(source.slugId);
  await openForm();
  await dialog
    .getByRole("textbox", { name: "Template name" })
    .fill("Shared brief");
  await dialog.getByRole("button", { name: /Linked page/ }).click();
  await page.screenshot({
    path: info.outputPath("template-author-360.png"),
    animations: "disabled",
  });
  await dialog
    .getByRole("button", { name: "Create template", exact: true })
    .click();
  await page
    .getByRole("button", { name: "Preview draft" })
    .click({ timeout: 15000 });
  await expect(page.getByRole("dialog", { name: "Preview" })).toContainText(
    "Template draft evidence",
  );
  await page.screenshot({
    path: info.outputPath("template-draft-360.png"),
    animations: "disabled",
  });
});

test.describe("live workspace settings", () => {
  test.use({
    storageState: sessions.admin,
    reducedMotion: "reduce",
    serviceWorkers: "block",
  });

  test("isolate mobile navigation and fit the member list", async ({
    page,
  }, info) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/settings/workspace");
    const name = page.getByRole("textbox", { name: "Workspace Name" });
    await expect(name).toBeVisible();
    const initial = await name.inputValue();
    const toggle = page.locator("[data-mobile-sidebar-toggle]:visible").first();
    const nav = page.locator("#docmost-primary-sidebar");
    await toggle.click();
    await expect(page.locator("main")).toHaveAttribute("inert", "");
    const lastLink = nav.locator('a[href="/settings/keys"]');
    await expect(lastLink).toBeVisible();
    await lastLink.focus();
    for (const key of ["Tab", "Tab", "Shift+Tab", "Shift+Tab"]) {
      await page.keyboard.press(key);
      expect(
        await nav.evaluate((node) => node.contains(document.activeElement)),
      ).toBe(true);
    }
    await page.keyboard.press("Escape");
    await expect(toggle).toHaveAttribute("aria-expanded", "false");
    await expect(toggle).toBeFocused();
    await expect(page.locator("main")).not.toHaveAttribute("inert");
    await expect(name).toHaveValue(initial);
    await page.route("**/api/version", (route) =>
      route.fulfill({ json: { data: {} } }),
    );
    const version = page.waitForResponse("**/api/version");
    await page.reload();
    await version;
    await expect(name).toHaveValue(initial);
    await toggle.click();
    const back = nav.getByRole("button", { name: "Back", exact: true });
    await expect(back).toBeFocused();
    await expect(nav.locator('a[href*="/releases"]')).toHaveCount(0);
    await lastLink.press("Tab");
    await expect(back).toBeFocused();
    await page.keyboard.press("Shift+Tab");
    await expect(lastLink).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(toggle).toBeFocused();
    await page.setViewportSize({ width: 767, height: 880 });
    await expect(nav).toHaveAttribute("aria-hidden", "true");
    await page.setViewportSize({ width: 768, height: 880 });
    await expect(nav).not.toHaveAttribute("aria-hidden", "true");
    await expect
      .poll(async () => {
        const menu = await nav.boundingBox();
        const field = await name.boundingBox();
        return field!.x - (menu!.x + menu!.width);
      })
      .toBeGreaterThanOrEqual(0);
    await nav.locator('a[href="/settings/members"]').press("Enter");
    await page.mouse.move(1, 100);

    const firstRow = page.locator("main tbody tr").first();
    const actions = firstRow.locator('[data-card-role="actions"]');
    for (const width of [768, 769, 1024, 1366, 320]) {
      await page.setViewportSize({ width, height: 880 });
      await expect(actions).toBeVisible();
      await expect(firstRow).toHaveCSS(
        "display",
        width === 1366 ? "table-row" : "grid",
      );
      await expect
        .poll(async () => {
          const box = await actions.boundingBox();
          return box!.x + box!.width;
        })
        .toBeLessThanOrEqual(width);
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth),
      ).toBeLessThanOrEqual(width);
      if (width === 320) {
        await expect
          .poll(() =>
            nav.evaluate((node) => node.getBoundingClientRect().right),
          )
          .toBeLessThanOrEqual(0);
      }
      await page.screenshot({
        path: info.outputPath("members-" + width + ".png"),
        animations: "disabled",
      });
    }
    const search = page.getByRole("textbox", { name: "Search", exact: true });
    await search.fill("no-such-member-" + randomUUID());
    await expect(page.getByText("No results found...")).toBeVisible();
    await page.getByRole("button", { name: "Clear search" }).click();
    await expect(search).toHaveValue("");
    await expect(actions).toBeVisible();
    const group = await api(page.request, "/groups/actions/create", "POST", {
      name: "Empty " + randomUUID().slice(0, 8),
    });
    await page.goto("/settings/groups/" + group.id);
    await expect(
      page.getByText("This group has no members yet."),
    ).toBeVisible();
    await expect(page.getByText("No results found...")).toHaveCount(0);
  });

  test("validate and save both defaults and label preferences", async ({
    page,
  }, info) => {
    await page.setViewportSize({ width: 320, height: 760 });
    await page.goto("/settings/workspace");
    const name = page.getByRole("textbox", { name: "Workspace Name" });
    const mode = page.getByRole("textbox", {
      name: "Initial editor mode for new users",
    });
    const form = page.locator("form").filter({ has: name });
    const original = await name.inputValue();
    const previous = await mode.inputValue();
    const next = previous === "Edit" ? "Read" : "Edit";
    const save = form.getByRole("button", { name: "Save", exact: true });
    await name.fill("   ");
    await save.click();
    await expect(name).toBeFocused();
    await expect(form.getByText("Enter a workspace name.")).toBeVisible();
    await page.screenshot({
      path: info.outputPath("workspace-validation-320.png"),
    });
    await form.getByRole("button", { name: "Cancel" }).click();
    await expect(name).toHaveValue(original);
    await name.fill("  Updated team  ");
    await mode.click();
    await page.getByRole("option", { name: next, exact: true }).click();
    const saved = page.waitForResponse("**/api/workspace/update");
    await save.click();
    const response = await saved;
    expect(response.ok()).toBe(true);
    expect(response.request().postDataJSON()).toEqual({
      name: "Updated team",
      defaultPageEditMode: next.toLowerCase(),
    });
    await expect(page.getByText("Workspace settings saved.")).toBeVisible();
    await expect(save).toBeDisabled();
    await page.reload();
    await expect(name).toHaveValue("Updated team");
    await expect(mode).toHaveValue(next);
    await api(page.request, "/workspace/update", "POST", {
      name: original,
      defaultPageEditMode: previous.toLowerCase(),
    });
    await page.goto("/settings/account/preferences");
    const pref = page.locator('input[aria-label="Fixed editor toolbar"]');
    const checked = await pref.isChecked();
    const update = page.waitForResponse("**/api/users/update");
    await page.getByText("Fixed editor toolbar", { exact: true }).click();
    expect((await update).ok()).toBe(true);
    await page.reload();
    await expect(pref).toBeChecked({ checked: !checked });
    await page.screenshot({ path: info.outputPath("preferences-320.png") });
    await api(page.request, "/users/update", "POST", { fixedToolbar: checked });
  });

  test("keep security switches unchanged when cancelled or rejected", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 320, height: 760 });
    const attempts: string[] = [];
    await page.route("**/api/workspace/update", (route) => {
      attempts.push(...Object.keys(route.request().postDataJSON()));
      return route.fulfill({ status: 400, json: { message: "Mock denial" } });
    });
    await page.goto("/settings/security");
    await page.getByText("Disable public sharing", { exact: true }).click();
    await page
      .getByRole("dialog", { name: "Disable public sharing" })
      .getByRole("button", { name: "Cancel", exact: true })
      .click();
    expect(attempts).toEqual([]);
    for (const [title, label, key] of [
      [
        "Enforce two-factor authentication",
        "Toggle MFA enforcement",
        "enforceMfa",
      ],
      ["Enforce SSO", "Toggle sso enforcement", "enforceSso"],
    ]) {
      const toggle = page.locator(`input[aria-label="${label}"]`);
      const original = await toggle.isChecked();
      await page.getByText(title, { exact: true }).click();
      await expect.poll(() => attempts.at(-1)).toBe(key);
      await expect(toggle).toBeEnabled();
      await expect(toggle).toBeChecked({ checked: original });
    }
    expect(attempts).toEqual(["enforceMfa", "enforceSso"]);
  });
});

test("live page creation cancels only a fresh blank page without descendants", async ({
  page,
}) => {
  const { spaceSlug, parentId } = fixture.emptyTemplates;
  const parent = await api(page.request, "/pages/info?pageId=" + parentId);
  await page.goto(`/s/${spaceSlug}/p/${parent.slugId}`);
  const cancel = page.getByTestId("cancel-page-creation");
  const title = page.locator('.ProseMirror[aria-label="Title"]');
  const create = page
    .getByRole("button", { name: "Create page", exact: true })
    .first();
  await expect(title).toBeVisible();
  const previous = page.url();
  await create.click();
  await expect(title).toBeFocused();
  await expect(cancel).toBeVisible();
  await cancel.click();
  const done = page.waitForResponse("**/api/pages/actions/discard-empty");
  await page
    .getByRole("button", { name: "Move to trash", exact: true })
    .click();
  expect((await done).status()).toBe(200);
  await expect(page).toHaveURL(previous);
  await expect(title).toHaveText(parent.title);

  const created = page.waitForResponse("**/api/pages");
  await create.click();
  const payload = await (await created).json();
  const draft = payload.data ?? payload;
  await expect(cancel).toBeVisible();
  await cancel.click();
  const child = await api(page.request, "/pages", "POST", {
    spaceId: draft.spaceId,
    parentPageId: draft.id,
    title: "Keep child",
  });
  const conflict = page.waitForResponse("**/api/pages/actions/discard-empty");
  await page
    .getByRole("button", { name: "Move to trash", exact: true })
    .click();
  expect((await conflict).status()).toBe(409);
  await expect(
    page.getByText("The page has changed and was kept."),
  ).toBeVisible();
  for (const id of [draft.id, child.id]) {
    const kept = await api(page.request, "/pages/info?pageId=" + id);
    expect(kept.deletedAt).toBeFalsy();
  }
});

test("live page creation opens one blank page, keeps focus and allows the next child", async ({
  page,
}) => {
  const { spaceSlug, parentId } = fixture.emptyTemplates;
  const parent = await api(page.request, "/pages/info?pageId=" + parentId);
  await page.setViewportSize({ width: 1366, height: 768 });
  await page.goto(`/s/${spaceSlug}/p/${parent.slugId}`);
  const title = page.locator('.ProseMirror[aria-label="Title"]');
  const body = page.locator('.ProseMirror[aria-label="Editor"]');
  const createButton = { name: "Create page", exact: true };
  await expect(title).toBeVisible();

  const creations: Array<string | null> = [];
  page.on("request", (request) => {
    if (
      request.method() === "POST" &&
      new URL(request.url()).pathname === "/api/pages"
    ) {
      creations.push(request.postDataJSON().parentPageId ?? null);
    }
  });
  await page.getByRole("button", createButton).first().dblclick({ delay: 60 });
  await expect(title).toBeFocused();
  await page.keyboard.type("First heading");
  await expect(title).toHaveText("First heading");
  await page.keyboard.press("Enter");
  await expect(body).toBeFocused();
  await expect(body).toHaveAttribute("contenteditable", "true");
  await expect(body).toBeEditable();
  await page.keyboard.type("First paragraph");
  await expect(body).toContainText("First paragraph");
  expect(creations).toEqual([null]);

  const root = page.getByRole("treeitem", {
    name: "First heading",
    exact: true,
  });
  await expect(root).toHaveAttribute("aria-selected", "true");
  await root.hover();
  await root.getByRole("button", createButton).press("Enter");
  await expect(title).toBeFocused();
  await page.keyboard.type("First child");
  await expect(title).toHaveText("First child");
  expect(creations).toEqual([null, expect.any(String)]);
  const child = page.getByRole("treeitem", {
    name: "First child",
    exact: true,
  });
  await expect(child).toHaveAttribute("aria-selected", "true");
  await page.reload();
  await expect(title).toHaveText("First child");
  await expect(title).not.toBeFocused();
  await expect(root).toBeVisible();
  const savedParent = await api(
    page.request,
    "/pages/info?pageId=" + creations[1],
  );
  expect(savedParent.title).toBe("First heading");
});

test("live empty template catalog shows a real preview and creates a page on mobile", async ({
  page,
}, info) => {
  const { spaceSlug, text, regularId } = fixture.emptyTemplates;
  await page.setViewportSize({ width: 320, height: 700 });
  await page.goto(`/s/${spaceSlug}/templates`);
  const search = page.getByRole("textbox", { name: "Search templates" });
  await search.fill("Reusable regular template");
  const source = page
    .getByRole("button", { name: /Reusable regular template/ })
    .first();
  await expect(source).toBeVisible();
  await expect
    .poll(() => page.evaluate(() => document.documentElement.scrollWidth))
    .toBeLessThanOrEqual(320);
  await expect(
    page.getByRole("button", { name: /Reusable synced template/ }),
  ).toHaveCount(0);
  await expect(source).toBeVisible();
  await page.screenshot({
    path: info.outputPath("catalog-320.png"),
    animations: "disabled",
  });
  await source
    .locator("..")
    .getByRole("button", { name: "Use", exact: true })
    .click();
  const dialog = page.getByRole("dialog", {
    name: "Create page from template",
  });
  const preview = dialog.getByRole("region", { name: "Preview" });
  await expect(preview).toContainText(text);
  await expect(
    dialog.getByRole("textbox", { name: "Search parent pages" }),
  ).toHaveCount(0);
  const title = "Mobile copy " + info.project.name;
  await dialog.getByRole("textbox", { name: "Page title" }).fill(title);
  expect(
    await dialog.evaluate((node) => node.scrollWidth - node.clientWidth),
  ).toBeLessThanOrEqual(1);
  await page.screenshot({
    path: info.outputPath("template-destination-320.png"),
    animations: "disabled",
  });
  await dialog
    .getByRole("button", { name: "Create page", exact: true })
    .click();
  await page.waitForURL(/\/s\/[^/]+\/p\//);
  await expect(page.getByLabel("Title", { exact: true })).toHaveText(title);
  await expect(
    page.getByRole("textbox", { name: "Editor", exact: true }),
  ).toContainText(text);
  const copy = page.locator('.ProseMirror[aria-label="Editor"]');
  await expect(copy).toBeEditable();
  await page.reload();
  await expect(copy).toBeEditable();
  await expect(copy).toContainText(text);
  const recent = await api(
    page.request,
    "/pages/templates?spaceId=" + fixture.spaceId + "&collection=recent",
  );
  expect(recent.items[0].id).toBe(regularId);
  await page.locator('[data-page-header-action="comments"]').click();
  const comments = page.getByRole("dialog", { name: "Comments", exact: true });
  await expect(comments.getByLabel("Comment", { exact: true })).toBeEditable();
  await comments
    .getByRole("button", { name: "Close panel", exact: true })
    .click();
  await expect(comments).toBeHidden();
});

test("live empty template leaves wrapped hints editable and keeps tools compact", async ({
  page,
}, info) => {
  const { user } = await api(page.request, "/users/me");
  await api(page.request, "/users/update", "POST", { locale: "ru-RU" });
  try {
    const target = await api(page.request, "/pages", "POST", {
      spaceId: fixture.spaceId,
      parentPageId: fixture.emptyTemplates.parentId,
      title: "План встречи",
    });
    await page.setViewportSize({ width: 320, height: 700 });
    await page.goto(
      `/s/${fixture.emptyTemplates.spaceSlug}/p/${target.slugId}`,
    );
    const modes = page.getByTestId("page-state-segmented-control");
    await modes
      .locator("label")
      .filter({ hasText: /^Редактировать$/ })
      .click();
    const editor = page.locator(
      `.ProseMirror[data-editor-page-id="${target.id}"]`,
    );
    const template = page.getByRole("button", {
      name: "Выбрать шаблон",
      exact: true,
    });
    await expect(template).toBeVisible();
    await expect(editor).toHaveAttribute("contenteditable", "true");
    const labels = await modes.locator("label").evaluateAll((nodes) =>
      nodes.map((node) => {
        const { width, height } = node.getBoundingClientRect();
        return Math.min(width, height);
      }),
    );
    expect(labels).toHaveLength(2);
    expect(Math.min(...labels)).toBeGreaterThanOrEqual(44);
    const hint = editor.locator("p.is-editor-empty[data-placeholder]").first();
    await expect(hint).toBeVisible();
    const { x, y } = await hint.evaluate((node) => {
      const box = node.getBoundingClientRect();
      const line = parseFloat(getComputedStyle(node).lineHeight);
      return { x: box.x + 24, y: box.y + 1.5 * line };
    });
    expect((await template.boundingBox())!.y).toBeGreaterThan(y);
    await page.mouse.click(x, y);
    await expect(editor).toBeFocused();
    await expect(
      page.getByRole("dialog", { name: "Выбрать шаблон", exact: true }),
    ).toBeHidden();
    await page.getByRole("button", { name: "Добавить комментарий" }).click();
    await expect(
      page.getByRole("textbox", { name: "Комментарий", exact: true }),
    ).toBeFocused();
    await editor.click();
    await page.keyboard.type("/");
    const menu = page.locator("#slash-command");
    await expect(menu.getByText("Основные", { exact: true })).toBeVisible();
    await page.keyboard.press("ArrowDown");
    await expect(menu.locator('[data-item-index="1"]')).toHaveClass(
      /selectedItem/,
    );
    await page.keyboard.press("ArrowUp");
    await expect(menu.locator('[data-item-index="0"]')).toHaveClass(
      /selectedItem/,
    );
    await page.keyboard.press("Escape");
    await expect(menu).toHaveCount(0);
    await expect(editor).toBeFocused();
    await page.keyboard.press("Backspace");
    await page.keyboard.type("/");
    await expect(menu).toBeVisible();
    await page.keyboard.insertText("табл");
    await expect(menu.getByText("Таблица", { exact: true })).toBeVisible();
    await expect(menu.locator("[data-item-index]")).toHaveCount(1);
    await expect
      .poll(() => menu.evaluate((node) => node.clientHeight))
      .toBeLessThan(150);
    await page.screenshot({
      path: info.outputPath("empty-template-mobile-tools.png"),
    });
    await page.keyboard.press("Enter");
    await expect(editor.locator("table")).toBeVisible();
    const toolbar = page.getByRole("group", { name: "Таблица", exact: true });
    const actions = toolbar.getByRole("button");
    await expect(actions).toHaveCount(12);
    await expect(toolbar).toBeInViewport({ ratio: 1 });
    await expect
      .poll(() =>
        actions.evaluateAll((buttons) =>
          buttons.every((button) => {
            const box = button.getBoundingClientRect();
            return (
              box.width >= 44 &&
              box.height >= 44 &&
              box.left >= 0 &&
              box.right <= window.innerWidth &&
              box.top >= 0 &&
              box.bottom <= window.innerHeight
            );
          }),
        ),
      )
      .toBe(true);
    await page.screenshot({
      path: info.outputPath("empty-template-mobile-table.png"),
    });
  } finally {
    await api(page.request, "/users/update", "POST", { locale: user.locale });
  }
});

test("live empty template fills the current page and survives reload", async ({
  page,
  browser,
}, info) => {
  const target = await api(page.request, "/pages", "POST", {
    spaceId: fixture.spaceId,
    parentPageId: fixture.emptyTemplates.parentId,
    title: `Keep template title ${info.project.name}`,
  });
  await page.goto(`/s/${fixture.emptyTemplates.spaceSlug}/p/${target.slugId}`);
  await page
    .getByTestId("page-state-segmented-control")
    .locator("label")
    .filter({ hasText: /^Edit$/ })
    .click();
  await page
    .getByRole("button", { name: "Use a template", exact: true })
    .click();
  const picker = page.getByRole("dialog", {
    name: "Use a template",
    exact: true,
  });
  await picker
    .getByRole("button", { name: /Reusable regular template/ })
    .click();
  await expect(
    picker.getByRole("textbox", { name: "Page title", exact: true }),
  ).toHaveCount(0);
  const preview = picker.getByRole("region", { name: "Preview", exact: true });
  await expect(preview).toContainText(fixture.emptyTemplates.text);
  const apply = picker.getByRole("button", { name: "Apply", exact: true });
  await expect(apply).toBeEnabled();
  // A slow image in the preview must not move Apply between pointer events.
  const buttonY = (await apply.boundingBox())!.y;
  await preview.evaluate((node) => (node.style.minHeight = "72vh"));
  expect(Math.abs((await apply.boundingBox())!.y - buttonY)).toBeLessThan(1);
  await preview.evaluate((node) => node.style.removeProperty("min-height"));
  await page.screenshot({ path: info.outputPath("empty-template-picker.png") });
  const applied = page.waitForResponse(
    `**/api/pages/${target.id}/actions/apply-template`,
  );
  await apply.click();
  expect((await applied).ok()).toBe(true);
  await expect(picker).toHaveCount(0);
  await expect(
    page.getByRole("textbox", { name: "Editor", exact: true }),
  ).toContainText(fixture.emptyTemplates.text);
  await expect(page.getByLabel("Title", { exact: true })).toHaveText(
    target.title,
  );
  await page.reload();
  await expect(
    page.getByRole("textbox", { name: "Editor", exact: true }),
  ).toContainText(fixture.emptyTemplates.text);
  await expect(
    page.getByRole("button", { name: "Use a template", exact: true }),
  ).toHaveCount(0);
  const empty = await api(page.request, "/pages", "POST", {
    spaceId: fixture.spaceId,
    title: "Reader empty template target",
  });
  const readerContext = await browser.newContext({
    storageState: sessions.reader,
  });
  try {
    const reader = await readerContext.newPage();
    await reader.goto(
      `/s/${fixture.emptyTemplates.spaceSlug}/p/${empty.slugId}`,
    );
    await expect(
      reader.getByRole("textbox", { name: "Editor", exact: true }),
    ).toHaveAttribute("contenteditable", "false");
    await expect(
      reader.getByRole("button", { name: "Use a template", exact: true }),
    ).toHaveCount(0);
  } finally {
    await readerContext.close();
  }
});

test("live empty template preserves a collaborator's new content", async ({
  page,
  context,
}, info) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.addInitScript(() =>
    localStorage.setItem("mantine-color-scheme-value", "dark"),
  );
  const target = await api(page.request, "/pages", "POST", {
    spaceId: fixture.spaceId,
    parentPageId: fixture.emptyTemplates.parentId,
    title: "Concurrent empty template target",
  });
  const route = `/s/${fixture.emptyTemplates.spaceSlug}/p/${target.slugId}`;
  await page.goto(route);
  await expect(page.locator("html")).toHaveAttribute(
    "data-mantine-color-scheme",
    "dark",
  );
  await page
    .getByTestId("page-state-segmented-control")
    .locator("label")
    .filter({ hasText: /^Edit$/ })
    .click();
  await page
    .getByRole("button", { name: "Use a template", exact: true })
    .click();
  const picker = page.getByRole("dialog", {
    name: "Use a template",
    exact: true,
  });
  await picker
    .getByRole("button", { name: /Reusable regular template/ })
    .click();
  const other = await context.newPage();
  try {
    await other.goto(route);
    await other
      .getByTestId("page-state-segmented-control")
      .locator("label")
      .filter({ hasText: /^Edit$/ })
      .click();
    const editor = other.getByRole("textbox", { name: "Editor", exact: true });
    await expect(editor).toHaveAttribute("contenteditable", "true");
    await editor.click();
    await other.keyboard.type("Concurrent content must survive");
    await expect(
      page.getByRole("textbox", { name: "Editor", exact: true }),
    ).toContainText("Concurrent content must survive");
    await picker.getByRole("button", { name: "Apply", exact: true }).click();
    await expect(
      page.getByText(
        "The page is no longer empty. Your content has been preserved.",
        { exact: true },
      ),
    ).toBeVisible();
    await page.screenshot({
      path: info.outputPath("empty-template-concurrent-mobile-dark.png"),
    });
    const saved = await api(page.request, `/pages/info?pageId=${target.id}`);
    expect(JSON.stringify(saved.content)).toContain(
      "Concurrent content must survive",
    );
    expect(JSON.stringify(saved.content)).not.toContain(
      fixture.emptyTemplates.text,
    );
  } finally {
    await other.close();
  }
});

test("live database description collapses without replacing its editor and reveals search matches", async ({
  browser,
}) => {
  const context = await browser.newContext({
    storageState: sessions.reader,
    viewport: { width: 1100, height: 650 },
  });
  try {
    const page = await context.newPage();
    await open(page);
    const body = page.getByRole("textbox", { name: "Editor", exact: true });
    await expect(
      page.getByRole("button", { name: "Show full description", exact: true }),
    ).toBeVisible();
    await expect(
      page.locator(".editor-container [data-editor-page-id]"),
    ).toHaveCount(1);
    const original = await body.elementHandle();
    await page
      .getByRole("button", { name: "Show full description", exact: true })
      .click();
    await expect(
      page.getByRole("button", { name: "Collapse description", exact: true }),
    ).toHaveAttribute("aria-expanded", "true");
    await page
      .getByRole("button", { name: "Collapse description", exact: true })
      .click();
    expect(
      await body.evaluate((element, initial) => element === initial, original),
    ).toBe(true);
    await page.goto(
      `${fixture.route}?find=Database%20description%20paragraph%2014`,
    );
    await expect(body.locator(".search-result-current")).toHaveText(
      "Database description paragraph 14",
    );
    await expect(
      page.getByRole("button", { name: "Collapse description", exact: true }),
    ).toHaveAttribute("aria-expanded", "true");
    await expect(body.locator(".search-result-current")).toBeInViewport();
  } finally {
    await context.close();
  }
});

test("live mobile settings persist by block and by database", async ({
  page,
}, info) => {
  test.setTimeout(90000);
  const db = "/databases/" + fixture.databaseId;
  const target = await api(page.request, "/pages", "POST", {
    spaceId: fixture.spaceId,
    title: "Block preferences",
  });
  const block = {
    type: "databaseEmbed",
    attrs: { databaseId: fixture.databaseId },
  };
  await api(page.request, "/pages/actions/update", "POST", {
    pageId: target.id,
    format: "json",
    operation: "replace",
    content: {
      type: "doc",
      content: [
        block,
        {
          type: "paragraph",
          content: [{ type: "text", text: "Second block" }],
        },
        block,
      ],
    },
  });
  const prefs = (await api(page.request, "/users/me")).user.settings
    ?.preferences;
  await api(page.request, "/users/update", "POST", {
    pageEditModeByPageId: {
      ...prefs?.pageEditModeByPageId,
      [target.id]: "edit",
    },
  });
  await api(page.request, db, "PATCH", { keyPropertyIds: [] });
  try {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(fixture.route.replace(/\/db\/.+$/, "/p/" + target.slugId));
    const tables = page.locator("[data-database-root]");
    const rows = (index: number) =>
      tables.nth(index).locator("tr[data-row-id]");
    await expect(rows(1)).toHaveCount(10);
    await page.getByRole("button", { name: "Embed settings" }).first().click();
    await page.getByRole("menuitem", { name: "5", exact: true }).click();
    await expect(rows(0)).toHaveCount(5);
    await expect(rows(1)).toHaveCount(10);
    await expect
      .poll(
        async () => {
          const saved = await api(
            page.request,
            "/pages/info?pageId=" + target.id,
          );
          return saved.content.content.find(
            (n: any) => n.type === "databaseEmbed",
          )?.attrs?.rowLimit;
        },
        { timeout: 50000 },
      )
      .toBe(5);
    await page.reload();
    await expect(rows(0)).toHaveCount(5);
    await expect(rows(1)).toHaveCount(10);
    await tables
      .first()
      .getByRole("button", { name: /^View settings \(/ })
      .click();
    await page
      .getByRole("button", { name: "Key properties", exact: true })
      .click();
    const layout = page.getByRole("dialog", {
      name: "Key properties",
      exact: true,
    });
    for (const field of ["Date", "Status"]) {
      await layout
        .getByRole("textbox", { name: "Property", exact: true })
        .click();
      await page.getByRole("option", { name: field, exact: true }).click();
    }
    await layout.getByRole("button", { name: "Move up Status" }).click();
    await page.screenshot({ path: info.outputPath("key-properties-390.png") });
    await layout
      .getByRole("button", { name: "Save for everyone", exact: true })
      .click();
    await expect(layout).toHaveCount(0);
    await expect
      .poll(async () => (await api(page.request, db)).keyPropertyIds)
      .toEqual([fixture.properties[8].id, fixture.properties[2].id]);
    await page.goto(fixture.route + "?record=" + fixture.ids[107]);
    const fields = page
      .getByRole("dialog", { name: /^Row / })
      .locator("tr[data-database-property-id]:visible");
    await expect(fields).toHaveCount(2);
    await expect(fields.first()).toHaveAttribute(
      "data-database-property-id",
      fixture.properties[8].id,
    );
  } finally {
    await api(page.request, db, "PATCH", { keyPropertyIds: null });
  }
});

test("live mobile embedded records return to the last row in the right block", async ({
  page,
}, info) => {
  test.setTimeout(90000);
  const target = await api(page.request, "/pages", "POST", {
    spaceId: fixture.spaceId,
    title: "Embedded records",
  });
  const db = "/databases/" + fixture.databaseId;
  const keys = [
    fixture.properties[8].id,
    fixture.properties[2].id,
    fixture.properties[1].id,
  ];
  await api(page.request, db, "PATCH", { keyPropertyIds: keys });
  try {
    const block = {
      type: "databaseEmbed",
      attrs: { databaseId: fixture.databaseId },
    };
    await api(page.request, "/pages/actions/update", "POST", {
      pageId: target.id,
      format: "json",
      operation: "replace",
      content: {
        type: "doc",
        content: [
          {
            type: "paragraph",
            content: [{ type: "text", text: "Before both tables" }],
          },
          block,
          {
            type: "paragraph",
            content: [{ type: "text", text: "Second table" }],
          },
          block,
          {
            type: "paragraph",
            content: [{ type: "text", text: "After both tables" }],
          },
        ],
      },
    });
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(fixture.route.replace(/\/db\/.+$/, "/p/" + target.slugId));
    const roots = page.locator("[data-database-root]");
    await expect(roots).toHaveCount(2);
    const first = roots.first(),
      second = roots.nth(1);
    await expect(second.locator("tr[data-row-id]")).toHaveCount(10);
    await expect(first.locator("tr[data-row-id]")).toHaveCount(10);
    const embeddedGrid = first.locator("[data-database-grid]");
    await expect
      .poll(async () => {
        const box = await embeddedGrid.boundingBox();
        return box && Math.max(box.x, 390 - box.x - box.width);
      })
      .toBeLessThanOrEqual(20);
    expect(
      await embeddedGrid.evaluate((el) => el.scrollHeight - el.clientHeight),
    ).toBeLessThanOrEqual(1);
    await page.screenshot({ path: info.outputPath("embedded-390.png") });
    await second.getByRole("link", { name: "Row 0107", exact: true }).click();
    const drawer = page.getByRole("dialog", { name: /^Row / });
    await expect(drawer).toHaveCount(1);
    await expect(
      drawer.getByText("Synthetic row 107", { exact: true }),
    ).toBeInViewport();
    expect((await drawer.boundingBox())!.width).toBeGreaterThanOrEqual(389);
    const fields = drawer.locator("tr[data-database-property-id]:visible");
    await expect(fields).toHaveCount(3);
    expect(
      await fields.evaluateAll((nodes) =>
        nodes.map((el) => el.getAttribute("data-database-property-id")),
      ),
    ).toEqual(keys);
    const toolbar = drawer.locator("[data-record-toolbar]");
    expect((await toolbar.boundingBox())!.height).toBeLessThanOrEqual(56);
    await toolbar.getByRole("button", { name: "Open menu" }).click();
    await expect(
      page.getByRole("menuitem", { name: "Page history" }),
    ).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(drawer).toBeVisible();
    await page.screenshot({ path: info.outputPath("record-390.png") });
    for (let i = 108; i <= 111; i++) {
      await drawer.getByRole("button", { name: "Next", exact: true }).click();
      await expect(
        drawer.getByText("Synthetic row " + i, { exact: true }),
      ).toBeVisible();
    }
    await page.goBack();
    await expect(drawer).toHaveCount(0);
    const last = second.getByRole("link", { name: "Row 0111", exact: true });
    await expect
      .poll(() =>
        last.evaluate(
          (link) =>
            document.activeElement === link ||
            document.activeElement === link.closest("td"),
        ),
      )
      .toBe(true);
    await expect(last).toBeInViewport();
    await page.keyboard.press("Enter");
    await expect(
      drawer.getByText("Synthetic row 111", { exact: true }),
    ).toBeVisible();
    await drawer.getByRole("button", { name: "Page", exact: true }).click();
    await expect(drawer).toHaveCount(0);
    await expect(first.locator("tr[data-row-id]")).toHaveCount(10);
    await expect(second.locator("tr[data-row-id]")).toHaveCount(20);
  } finally {
    await api(page.request, db, "PATCH", { keyPropertyIds: null });
  }
});

test("live mobile record toolbar fits Russian labels at narrow widths", async ({
  page,
}, info) => {
  const { user } = await api(page.request, "/users/me");
  await api(page.request, "/users/update", "POST", { locale: "ru-RU" });
  try {
    await page.addInitScript(() =>
      localStorage.setItem("mantine-color-scheme-value", "dark"),
    );
    await page.setViewportSize({ width: 320, height: 640 });
    await page.goto(fixture.route);
    await page.getByRole("link", { name: "Row 0107", exact: true }).click();
    const drawer = page.getByRole("dialog", { name: /^Row / });
    const toolbar = drawer.locator("[data-record-toolbar]");
    await expect(drawer.getByText("К базе", { exact: true })).toBeVisible();
    await expect(
      drawer.getByText("Synthetic row 107", { exact: true }),
    ).toBeInViewport();
    for (const width of [320, 360, 390, 430]) {
      await page.setViewportSize({ width, height: 740 });
      await expect(
        toolbar.getByRole("button", { name: "Открыть меню" }),
      ).toBeInViewport();
      expect(
        await toolbar.evaluate((node) => {
          const buttons = [...node.querySelectorAll("button")].map((b) =>
            b.getBoundingClientRect(),
          );
          const back = node
            .closest("[role=dialog]")!
            .querySelector("header button")!
            .getBoundingClientRect();
          return (
            node.scrollWidth <= node.clientWidth + 1 &&
            node.clientHeight <= 52 &&
            buttons.every(
              (b) =>
                b.left >= back.right - 1 &&
                b.right <= innerWidth &&
                Math.abs(b.top - back.top) < 3,
            )
          );
        }),
      ).toBe(true);
      await page.screenshot({
        path: info.outputPath(`record-ru-${width}.png`),
        animations: "disabled",
      });
    }
    await toolbar.getByRole("button", { name: "Открыть меню" }).click();
    await expect(
      page.getByRole("menuitem", { name: "История страницы" }),
    ).toBeInViewport();
    await page.keyboard.press("Escape");
    await expect(drawer).toBeVisible();
  } finally {
    await api(page.request, "/users/update", "POST", { locale: user.locale });
  }
});

test("live board saves the initial column in PostgreSQL", async ({ page }) => {
  const db = "/databases/" + fixture.databaseId;
  const initialGroup = { propertyId: fixture.properties[8].id, value: "b" };
  const created = await api(page.request, db + "/rows", "POST", {
    title: "Board card",
    initialGroup,
  });
  try {
    const stored = await api(
      page.request,
      "/databases/rows/" + created.pageId + "/context",
    );
    expect(stored.cells).toEqual(
      expect.arrayContaining([expect.objectContaining(initialGroup)]),
    );
  } finally {
    await api(page.request, db + "/rows/" + created.pageId, "DELETE");
  }
});

test("live board keeps the original group beyond thirty cards", async ({
  page,
}, info) => {
  test.setTimeout(90000);
  const db = "/databases/" + fixture.databaseId;
  const status = fixture.properties[8].id;
  const user = (await api(page.request, "/users/me")).user;
  await api(page.request, "/users/update", "POST", {
    pageEditModeByPageId: {
      ...user.settings?.preferences?.pageEditModeByPageId,
      [fixture.databasePageId]: "edit",
      [fixture.ids[134]]: "edit",
    },
  });
  await api(page.request, db, "PATCH", { keyPropertyIds: [status] });
  try {
    await page.setViewportSize({ width: 390, height: 844 });
    await open(page);
    await page.getByRole("button", { name: "Kanban", exact: true }).click();
    const lane = page.getByRole("group", { name: "Alpha", exact: true });
    await lane.getByRole("button", { name: "Row 0129", exact: true }).click();
    const drawer = page.getByRole("dialog", { name: /^Row / });
    for (let i = 130; i <= 134; i++) {
      await drawer.getByRole("button", { name: "Next", exact: true }).click();
      await expect(
        drawer.getByText("Synthetic row " + i, { exact: true }),
      ).toBeVisible();
    }
    await drawer
      .locator(`tr[data-database-property-id="${status}"]`)
      .getByText("Alpha", { exact: true })
      .click();
    const sheet = page.getByRole("dialog", { name: /Status/ });
    await sheet.getByRole("textbox").click();
    await page.getByRole("option", { name: "Beta" }).click();
    await sheet.getByRole("button", { name: "Done", exact: true }).click();
    await expect(sheet).toHaveCount(0);
    await expect
      .poll(
        async () =>
          (await row(page, 134)).cells.find((c) => c.propertyId === status)
            .value,
      )
      .toBe("b");
    await drawer.getByRole("button", { name: "Next", exact: true }).click();
    await expect(
      drawer.getByText("Synthetic row 135", { exact: true }),
    ).toBeVisible();
    await drawer.getByRole("button", { name: "Database", exact: true }).click();
    await expect(page.getByRole("tab", { name: /Alpha/ })).toBeInViewport();
    await expect(
      lane.getByRole("button", { name: "Row 0135", exact: true }),
    ).toBeFocused();
    await expect(page.getByRole("tab", { name: /Alpha/ })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    await page.screenshot({ path: info.outputPath("board-return-390.png") });
  } finally {
    await api(page.request, db, "PATCH", { keyPropertyIds: null });
    const cell = (await row(page, 134)).cells.find(
      (c) => c.propertyId === status,
    );
    if (cell.value === "b")
      await api(
        page.request,
        db + "/rows/" + fixture.ids[134] + "/cells",
        "PATCH",
        {
          contractVersion: 4,
          cells: [
            { propertyId: status, value: "a", expectedRevision: cell.revision },
          ],
        },
      );
  }
});

for (const recordMode of ["read", "edit"] as const) {
  test(`live record editor saves body and title without changing the table editor or route (${recordMode})`, async ({
    page,
    browser,
  }, info) => {
    test.setTimeout(120000);
    if (recordMode === "edit") {
      await page.setViewportSize({ width: 390, height: 844 });
      await page.addInitScript(() =>
        localStorage.setItem("mantine-color-scheme-value", "dark"),
      );
    }
    const savedText = `Record sidebar saved content ${info.project.name} ${recordMode}`;
    const currentUser = (await api(page.request, "/users/me")).user;
    await api(page.request, "/users/update", "POST", {
      pageEditModeByPageId: {
        ...currentUser.settings?.preferences?.pageEditModeByPageId,
        [fixture.databasePageId]: recordMode,
        [fixture.ids[103]]: recordMode,
      },
    });
    await open(page);
    const rootBody = page
      .getByRole("textbox", { name: "Editor", exact: true })
      .first();
    await expect(rootBody).toHaveAttribute(
      "contenteditable",
      String(recordMode === "edit"),
    );
    const initialDescription = await rootBody.textContent();
    const initialMode = await rootBody.getAttribute("contenteditable");
    const tablePath = new URL(page.url()).pathname;
    await page.getByRole("link", { name: "Row 0103", exact: true }).click();
    await expect(page).toHaveURL(new RegExp(`record=${fixture.ids[103]}`));
    const drawer = page.getByRole("dialog", { name: /^Row /, exact: true });
    await expect(drawer).toBeVisible();
    if (recordMode === "read")
      await drawer.getByRole("button", { name: "Edit", exact: true }).click();
    await expect(drawer.getByTestId("page-mode-toggle")).toHaveAccessibleName("Done");
    const body = drawer.getByRole("textbox", { name: "Editor", exact: true });
    await expect(body).toHaveAttribute("contenteditable", "true");
    const originalBodyText = await body.textContent();
    await body.locator(":scope > p").last().click();
    // The mobile editor may still be settling the selection from the paragraph
    // click. Verify the caret before appending to the text from the first run.
    await expect(body).toBeFocused();
    await expect
      .poll(async () => {
        await page.keyboard.press("Control+End");
        return body.evaluate(async (element) => {
          await new Promise(requestAnimationFrame);
          const selection = window.getSelection();
          if (!selection?.rangeCount || !element.contains(selection.anchorNode))
            return false;
          const rest = selection.getRangeAt(0).cloneRange();
          rest.setEnd(element, element.childNodes.length);
          return rest.toString() === "";
        });
      })
      .toBe(true);
    await page.keyboard.press("Enter");
    await page.keyboard.type(savedText);
    await expect(body).toContainText(originalBodyText!);
    await body.focus();
    await page.keyboard.press("Control+f");
    const find = page.getByRole("textbox", { name: "Find", exact: true });
    await expect(find).toHaveCount(1);
    await find.fill(savedText);
    await expect(body.locator(".search-result-current")).toHaveText(savedText);
    await find.press("Escape");
    await expect(drawer).toBeVisible();
    await expect(rootBody.locator(".search-result")).toHaveCount(0);
    await drawer
      .getByLabel("Title", { exact: true })
      .fill("Row 0103 edited in drawer");
    await drawer
      .getByRole("button", {
        name: recordMode === "edit" ? "Database" : "Close",
        exact: true,
      })
      .click();
    await expect
      .poll(
        async () => {
          const value = await api(
            page.request,
            `/pages/info?pageId=${fixture.ids[103]}`,
          );
          return (
            value.title === "Row 0103 edited in drawer" &&
            JSON.stringify(value.content).includes(savedText)
          );
        },
        { timeout: 55000 },
      )
      .toBe(true);
    expect(new URL(page.url()).pathname).toBe(tablePath);
    expect(new URL(page.url()).searchParams.has("record")).toBe(false);
    await expect(rootBody).toHaveText(initialDescription);
    await expect(rootBody).toHaveAttribute("contenteditable", initialMode!);
    await page
      .getByRole("link", { name: "Row 0103 edited in drawer", exact: true })
      .click();
    await expect(
      drawer.getByRole("textbox", { name: "Editor", exact: true }),
    ).toContainText(savedText);
    await expect(drawer.getByLabel("Title", { exact: true })).toHaveText(
      "Row 0103 edited in drawer",
    );
    await page.screenshot({
      path: info.outputPath(`record-editor-${recordMode}.png`),
    });
    await drawer
      .getByRole("button", {
        name: recordMode === "edit" ? "Database" : "Close",
        exact: true,
      })
      .click();
    const context = await browser.newContext({
      storageState: sessions.reader,
      viewport:
        recordMode === "edit"
          ? { width: 390, height: 844 }
          : { width: 1440, height: 1000 },
    });
    try {
      const reader = await context.newPage();
      if (recordMode === "edit")
        await reader.addInitScript(() =>
          localStorage.setItem("mantine-color-scheme-value", "dark"),
        );
      await reader.goto(`${fixture.route}?record=${fixture.ids[103]}`);
      const readDrawer = reader.getByRole("dialog", {
        name: /^Row /,
        exact: true,
      });
      await expect(
        readDrawer.getByRole("textbox", { name: "Editor", exact: true }),
      ).toHaveAttribute("contenteditable", "false");
      await expect(
        readDrawer.getByTestId("page-mode-toggle"),
      ).toHaveCount(0);
      await expect(
        readDrawer.getByText(savedText, { exact: true }),
      ).toBeVisible();
    } finally {
      await context.close();
    }
  });
}

test("live record drawer preserves table context and supports direct links", async ({
  page,
}, info) => {
  await open(page);
  const geometry: unknown[] = [];
  const observeGeometry = async (stage: string) => {
    // Wait for finite overlay transitions, then sample without restoring scroll.
    await page.evaluate(async () => {
      await Promise.allSettled(document.getAnimations()
        .filter((animation) => animation.effect?.getTiming().iterations !== Infinity)
        .map((animation) => animation.finished));
      await new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
      );
    });
    geometry.push({
      stage,
      route: new URL(page.url()).pathname,
      record: new URL(page.url()).searchParams.get("record"),
      view: await page.getByRole("textbox", {
        name: "View", exact: true, includeHidden: true,
      }).inputValue(),
      ...(await gridViewport(page).evaluate((element) => ({
        clientWidth: element.clientWidth,
        scrollWidth: element.scrollWidth,
        maxScrollLeft: Math.max(0, element.scrollWidth - element.clientWidth),
        scrollLeft: element.scrollLeft,
        scrollTop: element.scrollTop,
        pageTop: window.scrollY,
        mainScrollTop: document.querySelector("main")?.scrollTop,
        selectedCells: Array.from(element.querySelectorAll('[data-selected="true"]'))
          .map((cell) => cell.getAttribute("data-database-cell-key")),
      }))),
    });
    await info.attach(`O001-${stage}`, {
      body: Buffer.from(JSON.stringify(geometry.at(-1))),
      contentType: "application/json",
    });
  };
  await gridViewport(page).evaluate((element) => {
    element.scrollLeft = Math.min(572, element.scrollWidth - element.clientWidth);
  });
  await observeGeometry("before-open");
  const title = page.getByRole("link", { name: "Row 0101", exact: true });
  await title.click();
  const drawer = page.getByRole("dialog", { name: /^Row /, exact: true });
  await expect(drawer).toBeVisible();
  await expect(
    drawer.getByText("Synthetic row 101", { exact: true }),
  ).toBeVisible();
  await expect(page).toHaveURL(new RegExp(`record=${fixture.ids[101]}`));
  await observeGeometry("drawer-open");
  await drawer.getByRole("button", { name: "Close", exact: true }).click();
  await expect(drawer).toHaveCount(0);
  await observeGeometry("drawer-closed");
  await title.click();
  await expect(drawer).toBeVisible();
  await page.reload();
  await expect(
    page.getByRole("dialog", { name: /^Row /, exact: true }),
  ).toBeVisible();
  await observeGeometry("reloaded-drawer-open");
  await page
    .getByRole("dialog", { name: /^Row /, exact: true })
    .getByRole("button", { name: "Close", exact: true })
    .click();
  await expect(page.getByText("Rows: 900", { exact: true })).toBeVisible();
  await expect(cell(page, 101)).toBeVisible();
  await observeGeometry("reloaded-drawer-closed");
});

test("live direct record navigation seeks beyond loaded rows", async ({
  page,
}) => {
  await page.goto(`${fixture.route}?record=${fixture.ids[800]}`);
  const drawer = page.getByRole("dialog", { name: /^Row /, exact: true });
  await expect(
    drawer.getByText("Synthetic row 800", { exact: true }),
  ).toBeVisible();
  await drawer.getByRole("button", { name: "Next", exact: true }).click();
  await expect(
    drawer.getByText("Synthetic row 801", { exact: true }),
  ).toBeVisible();
  await drawer.getByRole("button", { name: "Previous", exact: true }).click();
  await expect(
    drawer.getByText("Synthetic row 800", { exact: true }),
  ).toBeVisible();
});

for (const theme of ["light", "dark"])
  for (const width of [320, 390, 768, 1440]) {
    test(`live responsive database ${theme} ${width}`, async ({
      page,
    }, info) => {
      const errors: string[] = [];
      page.on("pageerror", (error) => errors.push(error.message));
      await page.addInitScript(
        (value) => localStorage.setItem("mantine-color-scheme-value", value),
        theme,
      );
      await page.setViewportSize({ width, height: 1000 });
      await open(page);
      await expect(page.locator("html")).toHaveAttribute(
        "data-mantine-color-scheme",
        theme,
      );
      expect(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth + 1,
        ),
      ).toBe(true);
      expect(
        await gridViewport(page).evaluate(
          (element) => element.scrollWidth > element.clientWidth,
        ),
      ).toBe(true);
      await page.getByRole("button", { name: /^View settings/ }).click();
      await expect(
        page.getByRole("dialog", { name: "View settings", exact: true }),
      ).toBeVisible();
      await page.locator('[data-view-section="sort"]').click();
      await page.getByRole("button", { name: "Add sort", exact: true }).click();
      await expect(
        page.getByRole("textbox", { name: "Sort property 1" }),
      ).toBeVisible();
      await page.screenshot({
        path: info.outputPath(`database-${theme}-${width}.png`),
      });
      await page.getByRole("button", { name: "Close", exact: true }).click();
      expect(errors).toEqual([]);
    });
  }

test("live editing preserves loaded pages, scroll and one save", async ({
  page,
}, info) => {
  await open(page);
  await page.getByRole("button", { name: "Load more", exact: true }).click();
  const viewport = gridViewport(page);
  await viewport.evaluate((element) => {
    element.scrollIntoView({ block: "start" });
    for (let node = element.parentElement; node; node = node.parentElement) {
      if (
        /auto|scroll/.test(getComputedStyle(node).overflowY) &&
        node.scrollHeight > node.clientHeight
      ) {
        node.scrollTop += 2400;
        return;
      }
    }
    window.scrollBy(0, 2400);
  });
  const targets = page.locator(`[data-database-cell-key$=":${notesId}"]`);
  await expect
    .poll(() => targets.first().getAttribute("data-database-cell-key"))
    .not.toBe(`${fixture.ids[100]}:${notesId}`);
  // The first virtual row is overscan above the viewport and is not a user target.
  let key: string | null = null;
  await expect
    .poll(async () => {
      key = await targets.evaluateAll(
        (cells) =>
          cells
            .find((element) => {
              const box = element.getBoundingClientRect();
              return box.top >= 240 && box.bottom <= innerHeight - 40;
            })
            ?.getAttribute("data-database-cell-key") ?? null,
      );
      return key;
    })
    .toBeTruthy();
  const stable = page.locator(`[data-database-cell-key="${key}"]`);
  const initialGeometry = {
    cell: await stable.boundingBox(),
    viewport: await viewport.boundingBox(),
    scrollTop: await viewport.evaluate(
      (element) => -element.getBoundingClientRect().top,
    ),
  };
  let writes = 0;
  page.on("request", (request) => {
    if (request.method() === "PATCH" && request.url().endsWith("/cells"))
      writes++;
  });
  await stable.click();
  await stable.press("F2");
  await stable.getByRole("textbox").fill("Saved without jumping");
  const before = await viewport.evaluate(
    (element) => -element.getBoundingClientRect().top,
  );
  expect(Math.abs(before - initialGeometry.scrollTop)).toBeLessThanOrEqual(100);
  await stable.getByRole("textbox").press("Tab");
  await expect(page.getByText("Saved", { exact: true })).toBeVisible();
  await info.attach("grid-edit-focus", {
    body: Buffer.from(
      JSON.stringify({
        key,
        initialGeometry,
        before,
        after: await viewport.evaluate(
          (element) => -element.getBoundingClientRect().top,
        ),
        cell: await stable.boundingBox(),
      }),
    ),
    contentType: "application/json",
  });
  expect(writes).toBe(1);
  expect(
    await viewport.evaluate((element) => -element.getBoundingClientRect().top),
  ).toBeGreaterThanOrEqual(before - 100);
  await expect(
    page.getByRole("button", { name: "Load more", exact: true }),
  ).toBeVisible();
});

test("live row ACL disables controls for a reader and a denied writer row", async ({
  page,
  browser,
}) => {
  await open(page);
  await cell(page, 100).press("F2");
  await expect(cell(page, 100).getByRole("textbox")).toHaveCount(0);
  await expect(
    cell(page, 100)
      .locator("xpath=..")
      .getByRole("checkbox", { name: "Select row" }),
  ).toBeDisabled();
  const context = await browser.newContext({ storageState: sessions.reader });
  const reader = await context.newPage();
  try {
    await open(reader);
    await cell(reader, 101).press("F2");
    await expect(cell(reader, 101).getByRole("textbox")).toHaveCount(0);
    await expect(
      reader.getByRole("textbox", { name: "New column name" }),
    ).toHaveCount(0);
    await reader.getByRole("button", { name: /^View settings/ }).click();
    await expect(
      reader.getByRole("dialog", { name: "View settings", exact: true }),
    ).toBeVisible();
  } finally {
    await context.close();
  }
});

test("live decimals, date ranges and time zones persist canonically", async ({
  page,
}) => {
  await open(page);
  const amount = cell(page, 101, 1);
  await amount.press("F2");
  await amount.getByRole("textbox").selectText();
  await page.keyboard.insertText("10,25");
  await amount.getByRole("textbox").press("Enter");
  await expect
    .poll(
      async () =>
        (await row(page, 101)).cells.find(
          (item: any) => item.propertyId === fixture.properties[1].id,
        ).value,
    )
    .toBe(10.25);
  const date = cell(page, 101, 2);
  await date.press("F2");
  await date.getByRole("switch", { name: "Date range" }).check();
  await date
    .getByLabel("Date: Row 0101: End", { exact: true })
    .fill("2026-10-14");
  await date.getByRole("switch", { name: "Include time" }).check();
  await date.getByRole("button", { name: "Save", exact: true }).click();
  await expect
    .poll(
      async () =>
        (await row(page, 101)).cells.find(
          (item: any) => item.propertyId === fixture.properties[2].id,
        ).value,
    )
    .toEqual({
      start: "2026-10-12T21:00:00.000Z",
      end: "2026-10-13T21:00:00.000Z",
      timeZone: "Europe/Moscow",
    });
  await expect(
    date.getByRole("button", { name: "Save", exact: true }),
  ).toHaveCount(0);
  await date.press("F2");
  await date.getByRole("switch", { name: "Include time" }).uncheck();
  await date.getByRole("button", { name: "Save", exact: true }).click();
  await expect
    .poll(
      async () =>
        (await row(page, 101)).cells.find(
          (item: any) => item.propertyId === fixture.properties[2].id,
        ).value,
    )
    .toEqual({ start: "2026-10-13", end: "2026-10-14" });
});

test("live select keyboard saves once and safe links expose device handlers", async ({
  page,
}) => {
  await open(page);
  const target = cell(page, 101, 8);
  let writes = 0;
  page.on("request", (request) => {
    if (request.method() === "PATCH" && request.url().endsWith("/cells"))
      writes++;
  });
  await target.press("F2");
  await target.getByRole("textbox").click();
  await target.getByRole("textbox").press("ArrowDown");
  await target.getByRole("textbox").press("Enter");
  await expect.poll(() => writes).toBe(1);
  await expect(cell(page, 101, 4).getByRole("link")).toHaveAttribute(
    "href",
    "https://example.test/path",
  );
  await expect(cell(page, 101, 5).getByRole("link")).toHaveAttribute(
    "href",
    "mailto:synthetic@example.test",
  );
  await expect(cell(page, 101, 6).getByRole("link")).toHaveAttribute(
    "href",
    /^tel:/,
  );
});

test("live network failure preserves the draft and retry persists to PostgreSQL", async ({
  page,
}, info) => {
  await open(page);
  const target = cell(page, 101);
  await target.press("F2");
  const editor = target.getByRole("textbox");
  await editor.fill("Preserved after network failure");
  let injectedFailures = 0;
  await page.route(
    "**/cells",
    (route) => {
      injectedFailures++;
      return route.fulfill({
        status: 503,
        contentType: "application/json",
        body: "{}",
      });
    },
    { times: 1 },
  );
  await editor.press("Tab");
  try {
    await expect(
      page.getByRole("status").filter({ hasText: "Failed to update data" }),
    ).toBeVisible();
  } finally {
    await info.attach("network-failure-fixture", {
      contentType: "application/json",
      body: Buffer.from(
        JSON.stringify({
          injectedFailures,
          worker: await page.evaluate(() =>
            Boolean(navigator.serviceWorker?.controller),
          ),
        }),
      ),
    });
  }
  await expect(editor).toHaveValue("Preserved after network failure");
  await editor.press("Tab");
  await expect
    .poll(
      async () =>
        (await row(page, 101)).cells.find(
          (item: any) => item.propertyId === notesId,
        ).value,
    )
    .toBe("Preserved after network failure");
});

test("live delayed response keeps the next editor open", async ({ page }) => {
  await open(page);
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route(
    "**/cells",
    async (route) => {
      await gate;
      await route.continue();
    },
    { times: 1 },
  );
  await cell(page, 101).press("F2");
  await cell(page, 101).getByRole("textbox").fill("First intention");
  await cell(page, 101).getByRole("textbox").press("Tab");
  await cell(page, 102).press("F2");
  await cell(page, 102).getByRole("textbox").fill("Second draft");
  release();
  await expect
    .poll(
      async () =>
        (await row(page, 101)).cells.find(
          (item: any) => item.propertyId === notesId,
        ).value,
    )
    .toBe("First intention");
  await expect(cell(page, 102).getByRole("textbox")).toHaveValue(
    "Second draft",
  );
  await cell(page, 102).getByRole("textbox").press("Escape");
});

test("live TSV preserves blank rows and retries only the failed row", async ({
  page,
}) => {
  await open(page);
  let batches = 0;
  await page.route("**/rows/batch", async (route) => {
    if (++batches === 2)
      await route.fulfill({
        status: 503,
        contentType: "application/json",
        body: "{}",
      });
    else await route.continue();
  });
  await cell(page, 101).evaluate((element) => {
    const transfer = new DataTransfer();
    transfer.setData(
      "text",
      Array.from({ length: 26 }, (_, index) =>
        index === 1
          ? ""
          : index === 0
            ? "first"
            : index === 25
              ? "last"
              : `Pasted ${index}`,
      ).join("\n"),
    );
    const event = new ClipboardEvent("paste", {
      clipboardData: transfer,
      bubbles: true,
      cancelable: true,
    });
    // Firefox strips constructor-supplied data from an untrusted paste event.
    Object.defineProperty(event, "clipboardData", { value: transfer });
    if (event.clipboardData?.getData("text") !== transfer.getData("text"))
      throw new Error("The synthetic clipboard fixture lost its payload");
    element.dispatchEvent(event);
  });
  await expect(
    page.getByText("1 rows failed. Successful rows were saved."),
  ).toBeVisible();
  const before = await row(page, 101);
  expect(
    before.cells.find((item: any) => item.propertyId === notesId).value,
  ).toBe("first");
  expect(
    (await row(page, 102)).cells.find(
      (item: any) => item.propertyId === notesId,
    )?.value ?? null,
  ).toBe(null);
  await page.getByRole("button", { name: "Retry", exact: true }).click();
  await expect
    .poll(
      async () =>
        (await row(page, 126)).cells.find(
          (item: any) => item.propertyId === notesId,
        ).value,
    )
    .toBe("last");
  expect(batches).toBe(3);
  expect(
    (await row(page, 101)).cells.find(
      (item: any) => item.propertyId === notesId,
    ).revision,
  ).toBe(
    before.cells.find((item: any) => item.propertyId === notesId).revision,
  );
});
test("live two clients preserve view conflicts and explicitly apply the draft", async ({
  page,
  browser,
}, info) => {
  await open(page);
  await selectShared(page);
  // O003 originally followed a shared column width/order save and reload.
  // Observe that single-tab phase before introducing the intentional peer conflict.
  const ownSave: unknown[] = [];
  const pendingResponses: Promise<void>[] = [];
  const viewPath = `/api/databases/${fixture.databaseId}/views/${fixture.viewId}`;
  const onResponse = (response: import("@playwright/test").Response) => {
    if (new URL(response.url()).pathname !== viewPath ||
      response.request().method() !== "PATCH") return;
    pendingResponses.push((async () => {
      const request = response.request().postDataJSON();
      const envelope = await response.json();
      const saved = envelope.data ?? envelope;
      ownSave.push({
        stage: "save-response",
        status: response.status(),
        baseRevision: request.expectedRevision,
        serverRevision: saved.revision,
        draft: { name: request.name, config: request.config },
      });
    })().catch((error) => {
      ownSave.push({ stage: "response-observation-error", message: String(error) });
    }));
  };
  const observeOwnSave = async (stage: string) => {
    const server = (await api(page.request, `/databases/${fixture.databaseId}/views`))
      .find((view: any) => view.id === fixture.viewId);
    ownSave.push({
      stage,
      server: { revision: server.revision, name: server.name, config: server.config },
      warningVisible: await page.getByText(
        "This view changed in another session. Your draft is preserved.",
        { exact: true },
      ).isVisible(),
      localDrafts: await page.evaluate((viewId) => Object.entries(localStorage)
        .filter(([key]) => key.endsWith(`:draft:${viewId}`))
        .map(([key, value]) => ({ key, value: JSON.parse(value) })), fixture.viewId),
    });
    await info.attach(`O003-${stage}`, {
      body: Buffer.from(JSON.stringify(ownSave)),
      contentType: "application/json",
    });
  };
  page.on("response", onResponse);
  try {
    await observeOwnSave("before-own-save");
    const property = fixture.properties[1];
    const header = page.getByRole("columnheader").filter({
      has: page.getByText(property.name, { exact: true }),
    });
    await header.getByRole("button", { name: "Property actions", exact: true }).click();
    await page.getByRole("textbox", { name: "Column width", exact: true }).fill("300");
    await page.getByRole("menuitem", { name: "Move ←", exact: true }).click();
    const savedResponse = page.waitForResponse((response) =>
      new URL(response.url()).pathname === viewPath &&
      response.request().method() === "PATCH",
    );
    await page.getByRole("button", { name: "Save for everyone", exact: true }).click();
    await savedResponse;
    await Promise.all(pendingResponses);
    await observeOwnSave("after-own-save");
    await page.reload();
    await expect(cell(page, 101)).toBeVisible();
    await observeOwnSave("after-own-reload");
    await expect(page.getByText(
      "This view changed in another session. Your draft is preserved.",
      { exact: true },
    )).toBeHidden();
  } finally {
    page.off("response", onResponse);
    await Promise.all(pendingResponses);
    await info.attach("O003-own-save-revisions", {
      body: Buffer.from(JSON.stringify(ownSave)),
      contentType: "application/json",
    });
  }
  const otherContext = await browser.newContext({
    storageState: sessions.editor,
  });
  const other = await otherContext.newPage();
  try {
    await open(other);
    await selectShared(page);
    await selectShared(other);
    await editViewName(page, "First client");
    await page
      .getByRole("button", { name: "Save for everyone", exact: true })
      .click();
    await expect
      .poll(
        async () =>
          (
            await api(page.request, `/databases/${fixture.databaseId}/views`)
          ).find((view: any) => view.id === fixture.viewId).name,
      )
      .toBe("First client");
    await editViewName(other, "Second client");
    await other
      .getByRole("button", { name: "Save for everyone", exact: true })
      .click();
    await expect(
      other.getByText(
        "This view changed in another session. Your draft is preserved.",
      ),
    ).toBeVisible();
    await expectViewName(other, "Second client");
    await other
      .getByRole("button", { name: "Apply my changes", exact: true })
      .click();
    await expect
      .poll(
        async () =>
          (
            await api(page.request, `/databases/${fixture.databaseId}/views`)
          ).find((view: any) => view.id === fixture.viewId).name,
      )
      .toBe("Second client");
  } finally {
    await otherContext.close();
  }
});

test("live empty database, no filter results and failed queries are distinct", async ({
  page,
}) => {
  await page.goto(fixture.otherRoute);
  await expect(
    page.getByText("This database is empty", { exact: true }),
  ).toBeVisible();
  await open(page);
  await page.getByRole("button", { name: /^View settings/ }).click();
  await page.locator('[data-view-section="filters"]').click();
  await page.getByRole("button", { name: "Add filter", exact: true }).click();
  await page
    .getByRole("textbox", { name: "Value", exact: true })
    .fill("No row has this title");
  await page.getByRole("button", { name: "Close", exact: true }).click();
  await expect(
    page.getByText("No matching rows", { exact: true }),
  ).toBeVisible();
  await page.route("**/rows?**", (route) =>
    route.fulfill({ status: 503, contentType: "application/json", body: "{}" }),
  );
  await page.reload();
  await expect(
    page.getByRole("alert").filter({ hasText: "Failed to load data" }),
  ).toBeVisible();
});

for (const undo of [true, false])
  test(`live deletion retains six seconds after navigation and ${undo ? "undo" : "original database"}`, async ({
    page,
  }, info) => {
    const requestTimes: Array<{
      method: string;
      path: string;
      startedAt: number;
      endedAt?: number;
      status?: number;
      failed?: boolean;
    }> = [];
    const requests = new WeakMap<object, (typeof requestTimes)[number]>();
    // Keep only endpoint paths and timing metadata, never headers or bodies.
    page.on("request", (request) => {
      const url = new URL(request.url());
      if (
        !/^\/api\/(?:pages|databases|spaces|auth\/collab-token)(?:\/|$)/.test(
          url.pathname,
        )
      )
        return;
      const pageId = url.searchParams.get("pageId");
      const entry = {
        method: request.method(),
        path: url.pathname + (pageId ? `?pageId=${pageId}` : ""),
        startedAt: Date.now(),
      };
      requests.set(request, entry);
      requestTimes.push(entry);
    });
    page.on("response", (response) => {
      const entry = requests.get(response.request());
      if (entry) entry.status = response.status();
    });
    page.on("requestfinished", (request) => {
      const entry = requests.get(request);
      if (entry) entry.endedAt = Date.now();
    });
    page.on("requestfailed", (request) => {
      const entry = requests.get(request);
      if (entry) {
        entry.endedAt = Date.now();
        entry.failed = true;
      }
    });
    const rowIndex = undo ? 104 : 105;
    // A timeout in the other case can leave its deletion committed.
    // Check our own target and account for that one row only.
    const otherIndex = undo ? 105 : 104;
    expect(await row(page, rowIndex)).toBeTruthy();
    await open(page, (await row(page, otherIndex)) ? 900 : 899);
    const checkbox = cell(page, rowIndex)
      .locator("xpath=..")
      .getByRole("checkbox", { name: "Select row", exact: true });
    await expect(checkbox).not.toBeChecked();
    await checkbox.click();
    await expect(checkbox).toBeChecked({ timeout: 5000 });
    await page.getByRole("button", { name: "Delete", exact: true }).click();
    const renderedCellsBefore = await page
      .locator("[data-database-cell-key]")
      .count();
    const started = Date.now();
    const actionTimes: Array<{ action: string; elapsedMs: number }> = [];
    await page
      .getByRole("dialog", { name: "Delete", exact: true })
      .getByRole("button", { name: "Delete", exact: true })
      .click();
    actionTimes.push({ action: "confirm", elapsedMs: Date.now() - started });
    const renderedCellsAfter = await page
      .locator("[data-database-cell-key]")
      .count();
    await info.attach("delete-render-bound", {
      contentType: "application/json",
      body: Buffer.from(
        JSON.stringify({
          renderedCellsBefore,
          renderedCellsAfter,
          confirmationMs: Date.now() - started,
        }),
      ),
    });
    expect(renderedCellsAfter).toBeLessThanOrEqual(renderedCellsBefore);
    await expect(
      page.getByRole("button", { name: "Undo", exact: true }),
    ).toBeVisible();
    actionTimes.push({
      action: "undo-visible",
      elapsedMs: Date.now() - started,
    });
    await page
      .getByRole("treeitem", { name: "Second database", exact: true })
      .getByRole("link")
      .click();
    actionTimes.push({ action: "navigate", elapsedMs: Date.now() - started });
    let navigationMs = 0;
    try {
      await expect(
        page.getByText("This database is empty", { exact: true }),
      ).toBeVisible();
    } finally {
      navigationMs = Date.now() - started;
      actionTimes.push({
        action: "destination-visible",
        elapsedMs: navigationMs,
      });
      await info.attach("delete-action-timing", {
        contentType: "application/json",
        body: Buffer.from(JSON.stringify(actionTimes)),
      });
      await info.attach("delete-request-timing", {
        contentType: "application/json",
        body: Buffer.from(
          JSON.stringify(
            requestTimes.map((entry) => ({
              method: entry.method,
              path: entry.path,
              status: entry.status,
              startMs: entry.startedAt - started,
              endMs:
                entry.endedAt === undefined ? null : entry.endedAt - started,
              failed: entry.failed ?? false,
            })),
          ),
        ),
      });
    }
    expect(navigationMs).toBeLessThan(5000);
    await page.waitForTimeout(Math.max(0, 4500 - (Date.now() - started)));
    expect(await row(page, rowIndex)).toBeTruthy();
    if (undo)
      await page.getByRole("button", { name: "Undo", exact: true }).click();
    await page.waitForTimeout(Math.max(0, 6500 - (Date.now() - started)));
    if (undo) expect(await row(page, rowIndex)).toBeTruthy();
    else
      await expect
        .poll(async () => Boolean(await row(page, rowIndex)))
        .toBe(false);
    const otherRows = await api(
      page.request,
      `/databases/${fixture.otherDatabaseId}/rows?limit=100`,
    );
    expect(otherRows.items).toHaveLength(0);
  });

for (const [theme, width] of [
  ["light", 1440],
  ["dark", 390],
] as const)
  test(`live collaborative document blocks persist, copy and undo ${theme} ${width}`, async ({
    page,
    browser,
  }, info) => {
    test.setTimeout(90000);
    const editorApi = await playwrightRequest.newContext({
      baseURL: process.env.DATABASE_LIVE_URL,
      storageState: sessions.editor,
    });
    const adminApi = await playwrightRequest.newContext({
      baseURL: process.env.DATABASE_LIVE_URL,
      storageState: sessions.admin,
    });
    const ownedPages: string[] = [];
    const primaryBefore =
      (await api(editorApi, "/users/me")).user.settings?.preferences
        ?.pageEditModeByPageId ?? {};
    const peerBefore =
      (await api(adminApi, "/users/me")).user.settings?.preferences
        ?.pageEditModeByPageId ?? {};
    let peerContext: Awaited<ReturnType<typeof browser.newContext>> | undefined;
    const updatedNote = "Live footnote edited by the first user";
    const remoteNote = "Remote footnote must survive the stale draft";
    const peerText = "Hidden tab original — peer edit";
    const editorOf = (target: Page) =>
      target.getByRole("textbox", { name: "Editor", exact: true });
    const pageRoute = (slugId: string) =>
      `/s/${fixture.emptyTemplates.spaceSlug}/p/${slugId}`;
    try {
      const text = (value: string) => ({
        type: "paragraph",
        content: [{ type: "text", text: value }],
      });
      const content = {
        type: "doc",
        content: [
          {
            type: "paragraph",
            content: [
              { type: "text", text: "Live footnote source " },
              {
                type: "footnote",
                attrs: { id: randomUUID() },
                content: [{ type: "text", text: "Initial live footnote" }],
              },
            ],
          },
          {
            type: "tabs",
            attrs: { id: randomUUID() },
            content: [
              {
                type: "tabItem",
                attrs: { id: randomUUID(), title: "Overview" },
                content: [text("Primary tab original")],
              },
              {
                type: "tabItem",
                attrs: { id: randomUUID(), title: "Details" },
                content: [text("Hidden tab original")],
              },
            ],
          },
          text("Русский English العربية"),
          text("مرحبا English русский"),
          text("שלום English русский"),
        ],
      };
      const source = await api(editorApi, "/pages", "POST", {
        spaceId: fixture.spaceId,
        parentPageId: fixture.emptyTemplates.parentId,
        title: `Collaborative blocks ${info.project.name} ${theme}`,
      });
      ownedPages.push(source.id);
      await api(editorApi, "/pages/actions/update", "POST", {
        pageId: source.id,
        content,
        format: "json",
        operation: "replace",
      });
      const target = await api(editorApi, "/pages", "POST", {
        spaceId: fixture.spaceId,
        parentPageId: fixture.emptyTemplates.parentId,
        title: `Copied blocks ${info.project.name} ${theme}`,
      });
      ownedPages.push(target.id);
      await api(editorApi, "/pages/actions/update", "POST", {
        pageId: target.id,
        content: { type: "doc", content: [text("Copy target seed")] },
        format: "json",
        operation: "replace",
      });
      const modes = Object.fromEntries(ownedPages.map((id) => [id, "edit"]));
      await api(editorApi, "/users/update", "POST", {
        pageEditModeByPageId: { ...primaryBefore, ...modes },
      });
      await api(adminApi, "/users/update", "POST", {
        pageEditModeByPageId: { ...peerBefore, ...modes },
      });
      await page.setViewportSize({ width, height: 900 });
      await page.addInitScript(
        (value) => localStorage.setItem("mantine-color-scheme-value", value),
        theme,
      );
      peerContext = await browser.newContext({
        baseURL: process.env.DATABASE_LIVE_URL,
        storageState: sessions.admin,
        viewport: { width, height: 900 },
      });
      await peerContext.addInitScript(
        (value) => localStorage.setItem("mantine-color-scheme-value", value),
        theme,
      );
      const peer = await peerContext.newPage();
      await Promise.all([
        page.goto(pageRoute(source.slugId)),
        peer.goto(pageRoute(source.slugId)),
      ]);
      const primaryEditor = editorOf(page);
      const peerEditor = editorOf(peer);
      await expect(primaryEditor).toHaveAttribute("contenteditable", "true");
      await expect(peerEditor).toHaveAttribute("contenteditable", "true");
      const primaryNotes = page.locator('[role="doc-endnotes"]');
      const peerNotes = peer.locator('[role="doc-endnotes"]');
      await expect(primaryNotes).toContainText("Initial live footnote");
      await expect(peerNotes).toContainText("Initial live footnote");
      const primaryTabs = primaryEditor.locator("[data-docmost-tabs-scope]");
      const peerTabs = peerEditor.locator("[data-docmost-tabs-scope]");
      await peerTabs.getByRole("tab", { name: "Details", exact: true }).click();
      await Promise.all([
        (async () => {
          await primaryNotes
            .getByRole("button", { name: "Edit", exact: true })
            .click();
          await primaryNotes.getByRole("textbox").fill(updatedNote);
          await primaryNotes
            .getByRole("button", { name: "Save", exact: true })
            .click();
        })(),
        (async () => {
          const paragraph = peerTabs.getByText("Hidden tab original", {
            exact: true,
          });
          await paragraph.click();
          await paragraph.evaluate((element) => {
            const range = document.createRange();
            range.selectNodeContents(element);
            range.collapse(false);
            const selection = window.getSelection()!;
            selection.removeAllRanges();
            selection.addRange(range);
          });
          await peer.keyboard.insertText(" — peer edit");
        })(),
      ]);
      await expect(primaryNotes).toContainText(updatedNote);
      await expect(peerNotes).toContainText(updatedNote);
      await expect(
        primaryTabs.getByRole("tab", { name: "Overview", exact: true }),
      ).toHaveAttribute("aria-selected", "true");
      await expect(
        peerTabs.getByRole("tab", { name: "Details", exact: true }),
      ).toHaveAttribute("aria-selected", "true");
      await expect(peerTabs).toContainText(peerText);
      await expect(primaryTabs).toContainText(peerText);
      await primaryTabs
        .getByRole("button", { name: "Tab actions", exact: true })
        .click();
      await page.getByRole("menuitem", { name: "Rename", exact: true }).click();
      const rename = page.getByRole("dialog", { name: "Rename", exact: true });
      await rename
        .getByRole("textbox", { name: "Name", exact: true })
        .fill("Overview renamed");
      await rename.getByRole("button", { name: "Save", exact: true }).click();
      await expect(
        peerTabs.getByRole("tab", { name: "Overview renamed", exact: true }),
      ).toBeVisible();
      await expect(peerTabs).toContainText(peerText);
      await expect(
        peerTabs.getByRole("tab", { name: "Details", exact: true }),
      ).toHaveAttribute("aria-selected", "true");
      for (const [value, direction] of [
        ["Русский English العربية", "ltr"],
        ["مرحبا English русский", "rtl"],
        ["שלום English русский", "rtl"],
      ])
        await expect(primaryEditor.getByText(value, { exact: true })).toHaveCSS(
          "direction",
          direction,
        );
      await peerNotes
        .getByRole("button", { name: "Edit", exact: true })
        .click();
      await peerNotes
        .getByRole("textbox")
        .fill("This stale draft must not overwrite a peer");
      await primaryNotes
        .getByRole("button", { name: "Edit", exact: true })
        .click();
      await primaryNotes.getByRole("textbox").fill(remoteNote);
      await primaryNotes
        .getByRole("button", { name: "Save", exact: true })
        .click();
      await expect(peerEditor.locator('[role="doc-noteref"]')).toHaveAttribute(
        "title",
        remoteNote,
      );
      await expect(peerNotes.getByRole("textbox")).toHaveValue(
        "This stale draft must not overwrite a peer",
      );
      await peerNotes
        .getByRole("button", { name: "Save", exact: true })
        .click();
      await expect(peerNotes.getByRole("alert")).toBeVisible();
      await peerNotes
        .getByRole("button", { name: "Cancel", exact: true })
        .click();
      await expect(peerNotes).toContainText(remoteNote);
      await primaryEditor.focus();
      await primaryEditor.press("ControlOrMeta+a");
      const clipboard = await editorClipboard(primaryEditor, "copy");
      expect(clipboard["text/html"]).toContain('data-type="tabs"');
      expect(clipboard["text/html"]).toContain(remoteNote);
      expect(clipboard["text/html"]).toContain(peerText);
      await page.goto(pageRoute(target.slugId));
      const targetEditor = editorOf(page);
      await expect(targetEditor).toContainText("Copy target seed");
      await expect(targetEditor).toHaveAttribute("contenteditable", "true");
      await targetEditor.focus();
      await targetEditor.press("ControlOrMeta+a");
      await editorClipboard(targetEditor, "paste", clipboard);
      await expect(
        targetEditor.getByRole("tab", {
          name: "Overview renamed",
          exact: true,
        }),
      ).toBeVisible();
      await expect(page.locator('[role="doc-endnotes"]')).toContainText(
        remoteNote,
      );
      await targetEditor.press("ControlOrMeta+z");
      await expect(targetEditor).toContainText("Copy target seed");
      await expect(targetEditor.getByRole("tab")).toHaveCount(0);
      await targetEditor.press("ControlOrMeta+Shift+z");
      await expect(
        targetEditor.getByRole("tab", { name: "Details", exact: true }),
      ).toBeVisible();
      await expect(page.locator('[role="doc-endnotes"]')).toContainText(
        remoteNote,
      );
      await page.screenshot({
        path: info.outputPath(`collaborative-blocks-${theme}-${width}.png`),
        fullPage: true,
      });
      await peerContext.close();
      peerContext = undefined;
      await page.goto("/home");
      for (const pageId of ownedPages)
        await expect
          .poll(
            async () => {
              const saved = JSON.stringify(
                (await api(editorApi, `/pages/info?pageId=${pageId}`)).content,
              );
              return [remoteNote, peerText, "Overview renamed"].every((value) =>
                saved.includes(value),
              );
            },
            { timeout: 20000 },
          )
          .toBe(true);
      await page.goto(pageRoute(source.slugId));
      await expect(page.locator('[role="doc-endnotes"]')).toContainText(
        remoteNote,
      );
      await editorOf(page)
        .getByRole("tab", { name: "Details", exact: true })
        .click();
      await expect(editorOf(page)).toContainText(peerText);
    } finally {
      const cleanupErrors: string[] = [];
      const cleanup = async (label: string, action: () => Promise<unknown>) => {
        try {
          await action();
        } catch {
          cleanupErrors.push(label);
        }
      };
      await cleanup("close-primary", async () => {
        if (!page.isClosed()) await page.close();
      });
      await cleanup("close-peer", async () => {
        await peerContext?.close();
      });
      for (const pageId of ownedPages)
        await cleanup("remove-owned-page", () =>
          api(adminApi, "/pages/actions/delete", "POST", {
            pageId,
            permanentlyDelete: true,
          }),
        );
      await cleanup("restore-editor-preferences", () =>
        api(editorApi, "/users/update", "POST", {
          pageEditModeByPageId: primaryBefore,
        }),
      );
      await cleanup("restore-peer-preferences", () =>
        api(adminApi, "/users/update", "POST", {
          pageEditModeByPageId: peerBefore,
        }),
      );
      await Promise.all([editorApi.dispose(), adminApi.dispose()]);
      expect.soft(cleanupErrors).toEqual([]);
    }
  });

for (const mobileWidth of [0, 320, 390])
  test(`live advanced database formula, participants and file controls (${mobileWidth ? `mobile ${mobileWidth}` : "desktop"})`, async ({
    page,
    browser,
  }, info) => {
    test.setTimeout(90000);
    const mobile = mobileWidth > 0;
    const advanced = fixture.advanced;
    const caseSuffix = mobile ? `mobile-${mobileWidth}` : "desktop";
    const formulaName = `Triple ${info.project.name} ${caseSuffix}`;
    const uploadedName = `uploaded-${info.project.name}-${caseSuffix}.txt`;
    const cleanupApi = await playwrightRequest.newContext({
      baseURL: process.env.DATABASE_LIVE_URL,
      storageState: sessions.editor,
    });
    const actionStart = Date.now();
    const actions: Array<{ action: string; elapsedMs: number }> = [];
    const mark = (action: string) =>
      actions.push({ action, elapsedMs: Date.now() - actionStart });
    let createdId: string | undefined;
    if (mobile) {
      await page.setViewportSize({ width: mobileWidth, height: 844 });
      await page.addInitScript(() =>
        localStorage.setItem("mantine-color-scheme-value", "dark"),
      );
    }
    const advancedCell = (name: string) =>
      page.locator(
        `[data-database-cell-key="${advanced.rowId}:${advanced.properties[name].id}"]`,
      );
    try {
      await api(
        cleanupApi,
        `/databases/${advanced.databaseId}/rows/${advanced.rowId}/cells`,
        "PATCH",
        {
          contractVersion: 4,
          cells: [
            {
              propertyId: advanced.properties.Files.id,
              value: [{ attachmentId: advanced.fileId }],
            },
          ],
        },
      );
      mark("baseline-restored");
      await page.goto(advanced.route);
      await expect(page.getByText("Rows: 305", { exact: true })).toBeVisible();
      mark("table-ready");
      await page.getByRole("textbox", { name: "View", exact: true }).click();
      await page
        .getByRole("option", { name: "Advanced view", exact: true })
        .click();
      await expect(
        page.getByRole("textbox", { name: "View", exact: true }),
      ).toHaveValue("Advanced view");
      await expect(advancedCell("Double")).toHaveText("2");
      await advancedCell("Double").click({ timeout: 5000 });
      await info.attach("computed-cell-geometry", {
        contentType: "application/json",
        body: Buffer.from(
          JSON.stringify(
            await advancedCell("Double").evaluate((element) => {
              const rect = element.getBoundingClientRect();
              const viewport = element.closest(
                "[data-database-grid]",
              ) as HTMLElement;
              const center = document.elementFromPoint(
                rect.x + rect.width / 2,
                rect.y + rect.height / 2,
              );
              return {
                cell: rect.toJSON(),
                viewport: viewport.getBoundingClientRect().toJSON(),
                scrollLeft: viewport.scrollLeft,
                hit: element === center || element.contains(center),
                centerElement: center?.tagName,
                centerClass: center?.className,
                rowCells: Array.from(element.parentElement!.children)
                  .slice(0, 2)
                  .map((cell) => cell.getBoundingClientRect().toJSON()),
              };
            }),
          ),
        ),
      });
      await expect(
        advancedCell("Double").locator(
          'input,textarea,[contenteditable="true"]',
        ),
      ).toHaveCount(0);
      const participants = advancedCell("Participants");
      await expect(participants).toContainText("QA Editor");
      await expect(participants).toContainText("QA Reader");
      const files = advancedCell("Files");
      await expect(
        files.getByRole("link", { name: "record-property.txt" }),
      ).toBeVisible();
      await files
        .getByRole("button", { name: "Edit", exact: true })
        .click({ timeout: 5000 });
      await files.locator('input[type="file"]').setInputFiles({
        name: uploadedName,
        mimeType: "text/plain",
        buffer: Buffer.from("Browser upload to a file property"),
      });
      await expect
        .poll(async () => {
          const context = await api(
            page.request,
            `/databases/rows/${advanced.rowId}/context`,
          );
          return context.cells.find(
            (cell: any) => cell.propertyId === advanced.properties.Files.id,
          ).value.length;
        })
        .toBe(2);
      await expect(
        files.getByRole("link", { name: uploadedName, exact: true }),
      ).toBeVisible();
      mark("file-uploaded");
      if ((page.viewportSize()?.width ?? 1440) < 768) {
        await page.getByRole("button", { name: /^View settings \(/ }).click();
      }
      await page
        .getByRole("button", { name: "Add property", exact: true })
        .click();
      mark("property-creator-open");
      await page
        .getByRole("textbox", { name: "New column name", exact: true })
        .fill(formulaName);
      await page
        .getByRole("textbox", { name: "Property type", exact: true })
        .click();
      await page.getByRole("option", { name: "Formula", exact: true }).click();
      await expect(
        page.getByRole("textbox", { name: "Property type", exact: true }),
      ).toHaveValue("Formula");
      await expect(
        page.getByRole("button", { name: "Add property", exact: true }),
      ).toHaveAttribute("aria-expanded", "true");
      mark("formula-type-selected");
      await page.getByRole("button", { name: "Property", exact: true }).click();
      mark("formula-dialog-requested");
      const modal = page.getByRole("dialog", {
        name: formulaName,
        exact: true,
      });
      await expect(modal).toBeVisible();
      mark("formula-dialog-ready");
      await modal
        .getByRole("textbox", { name: "Expression", exact: true })
        .fill('add(1, "invalid")');
      await expect(
        modal.getByRole("textbox", { name: "Expression", exact: true }),
      ).toHaveValue('add(1, "invalid")');
      await expect(
        modal.getByRole("button", { name: "Save", exact: true }),
      ).toBeDisabled();
      await modal
        .getByRole("textbox", { name: "Expression", exact: true })
        .fill(`multiply(prop("${advanced.properties.Budget.id}"), 3)`);
      await modal.getByRole("button", { name: "Save", exact: true }).click();
      await expect(modal).toHaveCount(0);
      mark("formula-saved");
      if ((page.viewportSize()?.width ?? 1440) < 768) {
        await page.getByRole("dialog", { name: "View settings", exact: true })
          .getByRole("button", { name: "Close", exact: true }).click();
      }
      const properties = await api(
        page.request,
        `/databases/${advanced.databaseId}/properties`,
      );
      createdId = properties.find(
        (property: any) => property.name === formulaName,
      )?.id;
      expect(createdId).toBeTruthy();
      const computed = page.locator(
        `[data-database-cell-key="${advanced.rowId}:${createdId}"]`,
      );
      await computed.click({ timeout: 5000 });
      await expect(computed).toHaveText("3");
      mark("reload-start");
      await page.reload();
      await expect(computed).toHaveText("3");
      mark("reload-ready");
      await computed.click({ timeout: 5000 });
      mark("screenshot-start");
      await page.screenshot({
        path: info.outputPath(
          `advanced-${mobile ? "mobile-dark" : "desktop-light"}.png`,
        ),
        fullPage: true,
      });
      mark("screenshot-ready");
      const readerContext = await browser.newContext({
        storageState: sessions.reader,
        viewport: page.viewportSize() ?? undefined,
      });
      try {
        const reader = await readerContext.newPage();
        await reader.goto(advanced.route);
        mark("reader-open");
        const readerFile = reader.locator(
          `[data-database-cell-key="${advanced.rowId}:${advanced.properties.Files.id}"]`,
        );
        await expect(
          readerFile.getByRole("link", {
            name: uploadedName,
          }),
        ).toBeVisible();
        mark("reader-file-ready");
        const downloadPromise = reader.waitForEvent("download");
        await readerFile
          .getByRole("link", {
            name: uploadedName,
          })
          .click({ timeout: 5000 });
        mark("download-clicked");
        expect((await downloadPromise).suggestedFilename()).toBe(uploadedName);
        mark("download-ready");
        await expect(
          readerFile.getByRole("button", { name: "Edit", exact: true }),
        ).toHaveCount(0);
        await expect(
          reader.getByRole("button", { name: "Add property", exact: true }),
        ).toHaveCount(0);
      } finally {
        await readerContext.close();
      }
    } finally {
      try {
        await info.attach("advanced-action-timing", {
          body: Buffer.from(JSON.stringify(actions)),
          contentType: "application/json",
        });
        if (!page.isClosed()) await page.close();
      } finally {
        try {
          try {
            if (createdId)
              await api(
                cleanupApi,
                `/databases/${advanced.databaseId}/properties/${createdId}`,
                "DELETE",
              );
          } finally {
            await api(
              cleanupApi,
              `/databases/${advanced.databaseId}/rows/${advanced.rowId}/cells`,
              "PATCH",
              {
                contractVersion: 4,
                cells: [
                  {
                    propertyId: advanced.properties.Files.id,
                    value: [{ attachmentId: advanced.fileId }],
                  },
                ],
              },
            );
          }
        } finally {
          await cleanupApi.dispose();
        }
      }
    }
  });
