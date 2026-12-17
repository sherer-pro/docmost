import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium, request } from "playwright";
import { sanitizeAuditArtifacts } from "../apps/client/e2e/editor/sanitize-artifacts.mjs";

const repoRoot = path.resolve(fileURLToPath(new URL("..", import.meta.url)));
const baseUrl = (
  process.env.DOCMOST_BASE_URL ?? "http://localhost:3000"
).replace(/\/$/u, "");
const apiBaseUrl = (process.env.DOCMOST_API_BASE_URL ?? baseUrl).replace(
  /\/$/u,
  "",
);
const target = process.env.DOCMOST_PERFORMANCE_TARGET?.trim();
const quick = process.env.DOCMOST_PERFORMANCE_QUICK === "true";
const enforceGates = process.env.DOCMOST_PERFORMANCE_ENFORCE_GATES === "true";
const browserIterations = Number(
  process.env.DOCMOST_PERFORMANCE_BROWSER_ITERATIONS ?? (quick ? 2 : 4),
);
const navigationCycles = Number(
  process.env.DOCMOST_PERFORMANCE_NAVIGATION_CYCLES ?? (quick ? 4 : 20),
);
const warmupMs = Number(
  process.env.DOCMOST_PERFORMANCE_WARMUP_MS ?? (quick ? 2_000 : 120_000),
);
const stageDurationMs = Number(
  process.env.DOCMOST_PERFORMANCE_STAGE_MS ?? (quick ? 5_000 : 300_000),
);
const stageSessions = (process.env.DOCMOST_PERFORMANCE_SESSIONS ?? "1,10,25,50")
  .split(",")
  .map(Number);
const fullSessions = [1, 10, 25, 50];
const routes = {
  sidebar: "GET /api/pages/sidebar-pages",
  page: "GET /api/pages/info",
  references: "GET /api/pages/references",
  comments: "GET /api/comments",
};
const timestamp = new Date().toISOString().replace(/[:.]/gu, "-");
const outputRoot = path.resolve(
  process.env.DOCMOST_PERFORMANCE_OUTPUT ??
    path.join(repoRoot, "output", "audit", `performance-${timestamp}`),
);
const traceDirectory = path.join(outputRoot, "playwright-artifacts");

export function percentile(values, targetPercentile) {
  if (values.length === 0) return null;
  const sorted = [...values].sort((left, right) => left - right);
  const index = Math.max(
    0,
    Math.ceil((targetPercentile / 100) * sorted.length) - 1,
  );
  return Number(sorted[index].toFixed(2));
}

export function summarize(values) {
  return {
    count: values.length,
    p50: percentile(values, 50),
    p75: percentile(values, 75),
    p95: percentile(values, 95),
    p99: percentile(values, 99),
    max:
      values.length > 0
        ? Number(values.reduce((a, b) => Math.max(a, b)).toFixed(2))
        : null,
  };
}

function required(name) {
  const value = process.env[name]?.trim();
  if (!value) throw new Error(`${name} must be supplied at runtime`);
  return value;
}

function unwrap(payload) {
  return payload &&
    typeof payload === "object" &&
    payload.success === true &&
    "data" in payload
    ? payload.data
    : payload;
}

async function responseJson(response) {
  try {
    if (!response.ok())
      throw new Error(`Fixture request failed with HTTP ${response.status()}`);
    const text = await response.text();
    if (!text) return undefined;
    let payload;
    try {
      payload = JSON.parse(text);
    } catch {
      throw new Error("Invalid fixture response");
    }
    if (payload?.success === false) throw new Error("Fixture operation failed");
    return unwrap(payload);
  } finally {
    await response.dispose();
  }
}

function baselineTbtMs(baseline) {
  const tbt = (baseline?.browser ?? baseline)?.warm?.tbtMs?.p75;
  return Number.isFinite(tbt) && tbt > 0 ? tbt : null;
}

function completeStages(sessions) {
  return (
    sessions.length === fullSessions.length &&
    fullSessions.every((count, i) => sessions[i] === count)
  );
}

export function validateProfile(profile, baseline) {
  const { sessions, iterations, cycles, warmupMs, stageMs, quick, enforce } =
    profile;
  if (
    !sessions.length ||
    sessions.some((n) => !Number.isInteger(n) || n < 1 || n > 50) ||
    ![iterations, cycles, warmupMs, stageMs].every(
      (n) => Number.isSafeInteger(n) && n > 0,
    )
  ) {
    throw new Error(
      "Invalid performance sessions, iterations, cycles or durations",
    );
  }
  if (!enforce) return;
  if (
    quick ||
    !completeStages(sessions) ||
    iterations < 4 ||
    cycles < 20 ||
    warmupMs < 120_000 ||
    stageMs < 300_000
  ) {
    throw new Error("Enforcing gates requires the full performance profile");
  }
  if (baselineTbtMs(baseline) === null) {
    throw new Error(
      "Enforcing gates requires a positive baseline warm TBT p75",
    );
  }
}

function validateExecutionBoundary() {
  if (target !== "staging") {
    throw new Error(
      "DOCMOST_PERFORMANCE_TARGET=staging is required; synthetic load is forbidden in production",
    );
  }
  if (process.env.DOCMOST_PERFORMANCE_ALLOW_MUTATIONS !== "true") {
    throw new Error(
      "DOCMOST_PERFORMANCE_ALLOW_MUTATIONS=true is required to create isolated fixtures",
    );
  }
  const revision = required("DOCMOST_PERFORMANCE_REVISION");
  if (revision === "unknown") {
    throw new Error(
      "Performance results with revision=unknown are not comparable",
    );
  }
  const digest = required("DOCMOST_PERFORMANCE_IMAGE_DIGEST");
  if (!/^sha256:[a-f0-9]{64}$/u.test(digest)) {
    throw new Error("DOCMOST_PERFORMANCE_IMAGE_DIGEST must be a sha256 digest");
  }
}

async function createAuthenticatedContexts() {
  const email = required("DOCMOST_ADMIN_EMAIL");
  const password = required("DOCMOST_ADMIN_PASSWORD");
  const origin = new URL(baseUrl).origin;
  const login = await request.newContext({
    baseURL: apiBaseUrl,
    extraHTTPHeaders: { Origin: origin, Referer: `${origin}/` },
  });
  let storageState;
  try {
    const response = await login.post("/api/auth/login", {
      data: { email, password },
      maxRedirects: 0,
    });
    if (!response.ok()) {
      throw new Error(`Performance login failed with ${response.status()}`);
    }
    storageState = await login.storageState();
  } finally {
    await login.dispose();
  }
  const authToken = storageState.cookies.find(
    (cookie) => cookie.name === "authToken",
  )?.value;
  const csrfToken = storageState.cookies.find(
    (cookie) => cookie.name === "csrfToken",
  )?.value;
  if (!authToken || !csrfToken) {
    throw new Error("Performance login did not return auth and CSRF cookies");
  }

  process.env.DOCMOST_AUTH_TOKEN = authToken;
  process.env.DOCMOST_CSRF_TOKEN = csrfToken;
  const api = await request.newContext({
    baseURL: apiBaseUrl,
    timeout: 30_000,
    extraHTTPHeaders: {
      Authorization: `Bearer ${authToken}`,
      Cookie: `csrfToken=${csrfToken}`,
      Origin: origin,
      Referer: `${origin}/`,
      "x-csrf-token": csrfToken,
      Accept: "application/json",
    },
  });
  return { api, storageState };
}

function paragraph(index, prefix) {
  return {
    type: "paragraph",
    content: [
      {
        type: "text",
        text: `${prefix} ${index}. Synthetic performance fixture text with stable length and no user data.`,
      },
    ],
  };
}

function pageContent(paragraphCount, references) {
  const mentions = references.map((reference) => ({
    type: "paragraph",
    content: [
      { type: "text", text: "Reference " },
      {
        type: "mention",
        attrs: {
          id: randomUUID(),
          label: reference.title,
          entityType: "page",
          entityId: reference.id,
          slugId: reference.slugId,
          icon: reference.icon,
        },
      },
    ],
  }));
  return {
    type: "doc",
    content: [
      ...mentions,
      ...Array.from({ length: paragraphCount }, (_, index) =>
        paragraph(index, "Fixture"),
      ),
    ],
  };
}

async function createPage(api, input) {
  const page = await responseJson(
    await api.post("/api/pages", {
      data: {
        spaceId: input.spaceId,
        title: input.title,
        content: input.content,
        format: "json",
      },
    }),
  );
  await responseJson(
    await api.post("/api/pages/actions/update", {
      data: {
        pageId: page.id,
        content: input.content,
        format: "json",
        operation: "replace",
      },
    }),
  );
  return page;
}

async function createFixtureSpace(api) {
  const runId = timestamp.replace(/[^0-9]/gu, "").slice(0, 14);
  const space = await responseJson(
    await api.post("/api/spaces", {
      data: {
        name: `Performance audit ${runId}`,
        slug: `performanceaudit${runId}`,
        description: "Isolated synthetic performance fixtures.",
      },
    }),
  );
  if (!space?.id || !/^[0-9a-f-]{36}$/iu.test(space.id)) {
    throw new Error("Missing synthetic space ID");
  }
  return space;
}

async function provisionFixtures(api, space) {
  const references = [];
  for (let index = 0; index < 10; index += 1) {
    references.push(
      await createPage(api, {
        spaceId: space.id,
        title: `Reference ${index + 1}`,
        content: pageContent(1, []),
      }),
    );
  }
  const sizes = {
    p50: Number(process.env.DOCMOST_PERFORMANCE_P50_PARAGRAPHS ?? 250),
    p95: Number(process.env.DOCMOST_PERFORMANCE_P95_PARAGRAPHS ?? 1200),
    p99: Number(process.env.DOCMOST_PERFORMANCE_P99_PARAGRAPHS ?? 4000),
  };
  const pages = {};
  for (const [profile, paragraphCount] of Object.entries(sizes)) {
    pages[profile] = await createPage(api, {
      spaceId: space.id,
      title: `Performance ${profile}`,
      content: pageContent(paragraphCount, references),
    });
  }
  return { space, pages, references, sizes };
}

function pagePath(fixtures, profile) {
  const page = fixtures.pages[profile];
  return `/s/${fixtures.space.slug}/p/${page.slugId}`;
}

async function installPerformanceObservers(page) {
  await page.addInitScript(() => {
    const state = { longTasks: [], lcp: [], longTasksSupported: false };
    window.__docmostPerformance = {
      state,
      reset() {
        state.longTasks.length = 0;
        state.lcp.length = 0;
      },
    };
    try {
      new PerformanceObserver((list) => {
        for (const entry of list.getEntries()) {
          state.longTasks.push({
            startTime: entry.startTime,
            duration: entry.duration,
          });
        }
      }).observe({ type: "longtask", buffered: true });
      state.longTasksSupported =
        PerformanceObserver.supportedEntryTypes.includes("longtask");
      new PerformanceObserver((list) => {
        for (const entry of list.getEntries()) state.lcp.push(entry.startTime);
      }).observe({ type: "largest-contentful-paint", buffered: true });
    } catch {
      // Unsupported metrics stay empty and are reported as unavailable.
    }
  });
}

async function collectBrowserMetrics(
  page,
  startedAt,
  editableTimeoutMs = 15_000,
) {
  await page.locator(".ProseMirror").first().waitFor({ state: "visible" });
  const contentVisibleMs = Date.now() - startedAt;
  let editableMs = null;
  try {
    await page
      .locator('.ProseMirror[contenteditable="true"]')
      .first()
      .waitFor({ state: "visible", timeout: editableTimeoutMs });
    editableMs = Date.now() - startedAt;
  } catch {
    editableMs = null;
  }
  await page.waitForTimeout(250);
  const browser = await page.evaluate(() => {
    const state = window.__docmostPerformance?.state ?? {
      longTasks: [],
      lcp: [],
    };
    const resources = performance.getEntriesByType("resource");
    const longTaskDurations = state.longTasks.map((entry) => entry.duration);
    return {
      lcpMs: state.lcp.at(-1) ?? null,
      longTasks: longTaskDurations.length,
      maxLongTaskMs: state.longTasksSupported
        ? Math.max(0, ...longTaskDurations)
        : null,
      tbtMs: !state.longTasksSupported
        ? null
        : longTaskDurations.reduce(
            (total, duration) => total + Math.max(0, duration - 50),
            0,
          ),
      domNodes: document.getElementsByTagName("*").length,
      resourceTransferBytes: resources.reduce(
        (total, entry) => total + (entry.transferSize ?? 0),
        0,
      ),
      resourceDecodedBytes: resources.reduce(
        (total, entry) => total + (entry.decodedBodySize ?? 0),
        0,
      ),
      heapBytes: performance.memory?.usedJSHeapSize ?? null,
    };
  });
  return { contentVisibleMs, editableMs, ...browser };
}

async function collectHeapAfterGc(page, cdp) {
  await cdp.send("HeapProfiler.collectGarbage");
  return page.evaluate(() => performance.memory?.usedJSHeapSize ?? null);
}

async function navigateSpa(page, targetPath, expectedTitle) {
  await page.evaluate((nextPath) => {
    window.history.pushState({}, "", nextPath);
    window.dispatchEvent(new PopStateEvent("popstate"));
    window.__docmostPerformance?.reset();
  }, targetPath);
  await page.waitForFunction(
    (title) => document.title.includes(title),
    expectedTitle,
  );
}

async function runBrowserAudit(storageState, fixtures) {
  const harPath = path.join(traceDirectory, "p95-browser.har");
  const tracePath = path.join(traceDirectory, "p95-cold-trace.zip");
  const browser = await chromium.launch({ headless: true });
  let context;
  try {
    context = await browser.newContext({
      baseURL: baseUrl,
      storageState,
      recordHar: { path: harPath, mode: "minimal", content: "omit" },
    });
    return await measureBrowser(context, fixtures, tracePath);
  } finally {
    try {
      await context?.close();
    } finally {
      await browser.close();
    }
  }
}

async function measureBrowser(context, fixtures, tracePath) {
  const page = await context.newPage();
  await installPerformanceObservers(page);
  const networkCounts = { pageInfo: 0, references: 0, comments: 0 };
  page.on("request", (requestEvent) => {
    const pathname = new URL(requestEvent.url()).pathname;
    if (pathname === "/api/pages/info") networkCounts.pageInfo += 1;
    if (pathname === "/api/pages/references") networkCounts.references += 1;
    if (pathname === "/api/comments") networkCounts.comments += 1;
  });
  await context.tracing.start({ screenshots: true, snapshots: true });
  let cold;
  try {
    const coldStartedAt = Date.now();
    await page.goto(pagePath(fixtures, "p95"), {
      waitUntil: "domcontentloaded",
    });
    cold = await collectBrowserMetrics(page, coldStartedAt);
  } finally {
    await context.tracing.stop({ path: tracePath });
  }
  const initialNetwork = { ...networkCounts };

  const warm = [];
  for (let index = 0; index < browserIterations; index += 1) {
    await navigateSpa(
      page,
      pagePath(fixtures, "p50"),
      fixtures.pages.p50.title,
    );
    const startedAt = Date.now();
    await navigateSpa(
      page,
      pagePath(fixtures, "p95"),
      fixtures.pages.p95.title,
    );
    warm.push(await collectBrowserMetrics(page, startedAt));
  }

  const cdp = await context.newCDPSession(page);
  const heapAfterGc = [];
  for (let index = 0; index < navigationCycles; index += 1) {
    const profile = index % 2 === 0 ? "p99" : "p95";
    await navigateSpa(
      page,
      pagePath(fixtures, profile),
      fixtures.pages[profile].title,
    );
    await page.locator(".ProseMirror").first().waitFor({ state: "visible" });
    heapAfterGc.push(await collectHeapAfterGc(page, cdp));
  }
  const validHeap = heapAfterGc.filter(
    (value) => Number.isFinite(value) && value > 0,
  );
  const referenceWindow = validHeap.slice(1, 5);
  const referenceMedian = percentile(referenceWindow, 50);
  const finalHeap = validHeap.at(-1) ?? null;
  const heapGrowthRatio =
    referenceMedian && finalHeap ? finalHeap / referenceMedian - 1 : null;
  const monotonicallyIncreasing =
    validHeap.length > 1 &&
    validHeap.every(
      (value, index) => index === 0 || value > validHeap[index - 1],
    );

  return {
    cold,
    warm: {
      runs: warm,
      contentVisibleMs: summarize(warm.map((run) => run.contentVisibleMs)),
      editableMs: summarize(
        warm
          .map((run) => run.editableMs)
          .filter((value) => typeof value === "number"),
      ),
      tbtMs: summarize(warm.map((run) => run.tbtMs).filter(Number.isFinite)),
      maxLongTaskMs: Math.max(...warm.map((run) => run.maxLongTaskMs), 0),
    },
    navigationCycles: {
      count: navigationCycles,
      heapAfterGc,
      referenceMedianBytes: referenceMedian,
      finalHeapBytes: finalHeap,
      growthRatio: heapGrowthRatio,
      monotonicallyIncreasing,
    },
    initialNetwork,
  };
}

export function createLoadRecorder() {
  const samples = new Map();
  const failures = [];
  return {
    record(route, durationMs) {
      const values = samples.get(route) ?? [];
      values.push(durationMs);
      samples.set(route, values);
    },
    fail(route, statusClass) {
      failures.push({ route, statusClass });
    },
    report() {
      return {
        routes: Object.fromEntries(
          [...samples.entries()].map(([route, values]) => [
            route,
            summarize(values),
          ]),
        ),
        all: summarize([...samples.values()].flat()),
        failures,
      };
    },
  };
}

function validResponse(route, data, expected) {
  switch (route) {
    case routes.sidebar:
      return (
        Array.isArray(data?.items) &&
        data.items.some((item) => item?.id === expected)
      );
    case routes.page:
      return data?.id === expected && data.content?.type === "doc";
    case routes.references:
      return (
        Array.isArray(data) &&
        data.length === expected.length &&
        expected.every((id, i) => data[i]?.id === id)
      );
    case routes.comments:
      return (
        Array.isArray(data?.items) && data.items.length === 0 && !!data.meta
      );
    default:
      return false;
  }
}

export async function timedGet(api, recorder, route, url, expected) {
  const startedAt = performance.now();
  let response;
  try {
    response = await api.get(url, { maxRedirects: 0 });
    const durationMs = performance.now() - startedAt;
    if (response.status() !== 200) {
      recorder.fail(route, `HTTP ${response.status()}`);
      return;
    }
    const payload = await response.json();
    if (
      payload?.success === false ||
      !validResponse(route, unwrap(payload), expected)
    ) {
      recorder.fail(route, "unexpected-body");
      return;
    }
    recorder.record(route, durationMs);
  } catch {
    recorder.fail(route, response ? "invalid-body" : "timeout-or-network");
  } finally {
    // Playwright retains each body in APIRequestContext until explicitly released.
    if (response) {
      try {
        await response.dispose();
      } catch {
        recorder.fail(route, "dispose");
      }
    }
  }
}

async function runVirtualSession(api, recorder, fixtures, deadline, index) {
  let iteration = index;
  const ids = fixtures.references.map((page) => page.id);
  const references = `/api/pages/references?ids=${encodeURIComponent(ids.join(","))}`;
  while (performance.now() < deadline) {
    const profile = iteration % 10 === 0 ? "p99" : "p95";
    const pageId = fixtures.pages[profile].id;
    await timedGet(
      api,
      recorder,
      routes.sidebar,
      `/api/pages/sidebar-pages?spaceId=${fixtures.space.id}&limit=50`,
      pageId,
    );
    await timedGet(
      api,
      recorder,
      routes.page,
      `/api/pages/info?pageId=${pageId}`,
      pageId,
    );
    await timedGet(api, recorder, routes.references, references, ids);
    if (iteration % 5 === 0) {
      await timedGet(
        api,
        recorder,
        routes.comments,
        `/api/comments?pageId=${pageId}&limit=500`,
      );
    }
    iteration += 1;
    await new Promise((resolve) => setTimeout(resolve, 250 + (index % 5) * 50));
  }
}

async function runApiStage(api, fixtures, sessions, durationMs) {
  const recorder = createLoadRecorder();
  const deadline = performance.now() + durationMs;
  await Promise.all(
    Array.from({ length: sessions }, (_, index) =>
      runVirtualSession(api, recorder, fixtures, deadline, index),
    ),
  );
  return { sessions, durationMs, ...recorder.report() };
}

async function runApiAudit(api, fixtures) {
  const warmup = await runApiStage(
    api,
    fixtures,
    Math.min(10, Math.max(...stageSessions)),
    warmupMs,
  );
  const stages = [];
  for (const sessions of stageSessions) {
    stages.push(await runApiStage(api, fixtures, sessions, stageDurationMs));
  }
  return { warmupMs, warmup, stages };
}

async function readBaseline() {
  const baselinePath = process.env.DOCMOST_PERFORMANCE_BASELINE?.trim();
  if (!baselinePath) return null;
  return JSON.parse(await fs.readFile(path.resolve(baselinePath), "utf8"));
}

export function evaluateGates(browserReport, apiReport, baseline) {
  const isWithin = (value, maximum) =>
    Number.isFinite(value) && value >= 0 && value <= maximum;
  const { warm, navigationCycles: cycles, initialNetwork } = browserReport;
  const { stages, warmup } = apiReport;
  const maxStage = stages.find((stage) => stage.sessions === 50);
  const baselineTbt = baselineTbtMs(baseline);
  const candidateTbt = warm.tbtMs.p75;
  const relativeTbtImprovement =
    baselineTbt && Number.isFinite(candidateTbt)
      ? 1 - candidateTbt / baselineTbt
      : null;
  const gates = {
    completeBrowserRuns: !!(
      warm.runs?.length >= 4 &&
      warm.runs.every((run) =>
        [
          run.contentVisibleMs,
          run.editableMs,
          run.maxLongTaskMs,
          run.tbtMs,
        ].every((value) => Number.isFinite(value) && value >= 0),
      )
    ),
    warmContentVisibleP75: isWithin(warm.contentVisibleMs.p75, 1500),
    editableP75: isWithin(warm.editableMs.p75, 3000),
    maxLongTask: isWithin(warm.maxLongTaskMs, 200),
    tbtP75: isWithin(candidateTbt, 500),
    tbtImprovement30Percent:
      relativeTbtImprovement === null
        ? null
        : candidateTbt <= baselineTbt * 0.7,
    heapGrowth:
      cycles.count >= 20 &&
      cycles.heapAfterGc?.length === cycles.count &&
      cycles.heapAfterGc.every(
        (value) => Number.isFinite(value) && value > 0,
      ) &&
      Number.isFinite(cycles.growthRatio) &&
      cycles.growthRatio <= 0.2 &&
      cycles.monotonicallyIncreasing === false,
    initialMentionsBatch:
      initialNetwork.references === 1 && initialNetwork.pageInfo === 1,
    commentsDeferred: initialNetwork.comments === 0,
    completeApiStages:
      warmup?.durationMs >= 120_000 &&
      completeStages(stages.map((stage) => stage.sessions)) &&
      stages.every(
        (stage) =>
          stage.durationMs >= 300_000 &&
          Object.values(routes).every(
            (route) => stage.routes?.[route]?.count > 0,
          ),
      ),
    apiP95: isWithin(maxStage?.all.p95, 300),
    apiP99: isWithin(maxStage?.all.p99, 750),
    apiFailures:
      warmup?.failures?.length === 0 &&
      stages.length > 0 &&
      stages.every((stage) => stage.failures?.length === 0),
  };
  return { gates, relativeTbtImprovement };
}

async function writeReports(metadata, browserReport, apiReport, evaluation) {
  await fs.writeFile(
    path.join(outputRoot, "metadata.json"),
    `${JSON.stringify(metadata, null, 2)}\n`,
  );
  await fs.writeFile(
    path.join(outputRoot, "browser.json"),
    `${JSON.stringify(browserReport, null, 2)}\n`,
  );
  await fs.writeFile(
    path.join(outputRoot, "api.json"),
    `${JSON.stringify(apiReport, null, 2)}\n`,
  );
  await fs.writeFile(
    path.join(outputRoot, "evaluation.json"),
    `${JSON.stringify(evaluation, null, 2)}\n`,
  );
  const lines = [
    "# Docmost performance audit",
    "",
    `- Revision: ${metadata.revision}`,
    `- Image digest: ${metadata.imageDigest}`,
    `- Target: ${metadata.target}`,
    `- Mode: ${metadata.quick ? "quick" : "full"}`,
    `- Page route: synthetic p50/p95/p99 fixtures`,
    "",
    "## Gates",
    "",
    ...Object.entries(evaluation.gates).map(
      ([name, passed]) =>
        `- ${name}: ${passed === null ? "NOT EVALUATED" : passed ? "PASS" : "FAIL"}`,
    ),
    "",
    "## Key measurements",
    "",
    `- Warm content visible p75: ${browserReport.warm.contentVisibleMs.p75} ms`,
    `- Warm editable p75: ${browserReport.warm.editableMs.p75} ms`,
    `- Warm TBT p75: ${browserReport.warm.tbtMs.p75} ms`,
    `- Maximum long task: ${browserReport.warm.maxLongTaskMs} ms`,
    `- Heap growth after GC: ${browserReport.navigationCycles.growthRatio}`,
    "",
  ];
  await fs.writeFile(
    path.join(outputRoot, "summary.md"),
    `${lines.join("\n")}\n`,
  );
}

export async function withAuditCleanup(
  api,
  root,
  run,
  retainOnFailure = false,
) {
  let space;
  let passed = false;
  let failure;
  const issues = [];
  let cleanup = "no-space";
  try {
    space = await createFixtureSpace(api);
    passed = await run(space);
  } catch (error) {
    failure = error;
  } finally {
    if (space && (!retainOnFailure || passed)) {
      try {
        await responseJson(
          await api.delete(`/api/spaces/${space.id}`, { maxRedirects: 0 }),
        );
        cleanup = "trashed";
      } catch {
        cleanup = "failed";
        issues.push("space cleanup");
      }
    } else if (space) {
      cleanup = "retained";
    }
    try {
      await api.dispose();
    } catch {
      issues.push("API disposal");
    }
    try {
      const report = await sanitizeAuditArtifacts(root);
      if (report.credentialFindings > 0) throw new Error("Unredacted evidence");
    } catch {
      issues.push("artifact sanitization");
      // Only remove this run's known raw browser files when redaction fails.
      for (const file of ["p95-browser.har", "p95-cold-trace.zip"]) {
        try {
          await fs.rm(path.join(root, "playwright-artifacts", file), {
            force: true,
          });
        } catch {
          issues.push("raw artifact removal");
        }
      }
    }
    await fs.writeFile(
      path.join(root, "cleanup.json"),
      JSON.stringify({
        cleanup,
        issues,
        ...(space && cleanup !== "trashed" ? { spaceId: space.id } : {}),
      }) + "\n",
    );
  }
  if (issues.length)
    throw new Error(`Performance cleanup failed: ${issues.join(", ")}`, {
      cause: failure,
    });
  if (failure) throw failure;
}

async function main() {
  if (process.argv.includes("--help")) {
    console.log(
      "See docs/PERFORMANCE_TESTING.md. Full mode runs 2 minutes of warmup and 5 minutes at 1, 10, 25, and 50 sessions.",
    );
    return;
  }
  validateExecutionBoundary();
  const baseline = await readBaseline();
  validateProfile(
    {
      sessions: stageSessions,
      iterations: browserIterations,
      cycles: navigationCycles,
      warmupMs,
      stageMs: stageDurationMs,
      quick,
      enforce: enforceGates,
    },
    baseline,
  );
  await fs.mkdir(outputRoot, { recursive: true });
  if ((await fs.readdir(outputRoot)).length) {
    throw new Error("Performance output directory must be empty");
  }
  await fs.mkdir(traceDirectory);
  const metadata = {
    capturedAt: new Date().toISOString(),
    target,
    baseOrigin: new URL(baseUrl).origin,
    revision: required("DOCMOST_PERFORMANCE_REVISION"),
    imageDigest: required("DOCMOST_PERFORMANCE_IMAGE_DIGEST"),
    localCommit: execFileSync("git", ["rev-parse", "HEAD"], {
      cwd: repoRoot,
      encoding: "utf8",
    }).trim(),
    quick,
    browserIterations,
    navigationCycles,
    warmupMs,
    stageDurationMs,
    stageSessions,
    runtime: process.env.DOCMOST_PERFORMANCE_RUNTIME_METADATA_JSON
      ? JSON.parse(process.env.DOCMOST_PERFORMANCE_RUNTIME_METADATA_JSON)
      : null,
  };
  const { api, storageState } = await createAuthenticatedContexts();
  await withAuditCleanup(
    api,
    outputRoot,
    async (space) => {
      const fixtures = await provisionFixtures(api, space);
      const browserReport = await runBrowserAudit(storageState, fixtures);
      const apiReport = await runApiAudit(api, fixtures);
      const evaluation = evaluateGates(browserReport, apiReport, baseline);
      await writeReports(metadata, browserReport, apiReport, evaluation);
      const failedGates = Object.entries(evaluation.gates).filter(
        ([, passed]) => passed === false || (enforceGates && passed !== true),
      );
      if (enforceGates && failedGates.length) {
        throw new Error(
          `Performance gates failed: ${failedGates.map(([name]) => name).join(", ")}`,
        );
      }
      return failedGates.length === 0;
    },
    process.env.DOCMOST_PERFORMANCE_RETAIN_FIXTURES === "true",
  );
  console.log(`Performance artifacts: ${outputRoot}`);
}

if (
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  main().catch((error) => {
    // Never print Playwright call logs, response bodies or authentication headers.
    const message = error instanceof Error ? error.message : "";
    console.error(
      /^(?:Performance |Invalid performance |Enforcing gates |DOCMOST_|Fixture |Invalid fixture |Missing synthetic )/u.test(
        message,
      )
        ? message.split("\n")[0]
        : "Performance audit failed. Check the target and sanitized run artifacts.",
    );
    process.exitCode = 1;
  });
}
