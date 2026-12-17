import assert from "node:assert/strict";
import test from "node:test";
import fs from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { createServer } from "node:http";
import { request } from "playwright";
import {
  createLoadRecorder,
  evaluateGates,
  percentile,
  summarize,
  timedGet,
  validateProfile,
  withAuditCleanup,
} from "./performance-audit.mjs";

test("calculates nearest-rank percentiles deterministically", () => {
  assert.equal(percentile([5, 1, 3, 2, 4], 50), 3);
  assert.equal(percentile([5, 1, 3, 2, 4], 95), 5);
  assert.deepEqual(summarize([]), {
    count: 0,
    p50: null,
    p75: null,
    p95: null,
    p99: null,
    max: null,
  });
});

const profile = {
  sessions: [1, 10, 25, 50],
  iterations: 4,
  cycles: 20,
  warmupMs: 120000,
  stageMs: 300000,
  quick: false,
  enforce: true,
};
const baseline = { browser: { warm: { tbtMs: { p75: 600 } } } };
const routes = [
  "GET /api/pages/sidebar-pages",
  "GET /api/pages/info",
  "GET /api/pages/references",
  "GET /api/comments",
];

function reports() {
  const browser = {
    warm: {
      runs: Array.from({ length: 4 }, () => ({
        contentVisibleMs: 1000,
        editableMs: 2000,
        tbtMs: 300,
        maxLongTaskMs: 150,
      })),
      contentVisibleMs: { p75: 1000 },
      editableMs: { p75: 2000 },
      tbtMs: { p75: 300 },
      maxLongTaskMs: 150,
    },
    navigationCycles: {
      count: 20,
      heapAfterGc: Array(20).fill(100),
      growthRatio: 0.1,
      monotonicallyIncreasing: false,
    },
    initialNetwork: { references: 1, pageInfo: 1, comments: 0 },
  };
  const api = {
    warmup: { durationMs: 120000, failures: [] },
    stages: profile.sessions.map((sessions) => ({
      sessions,
      durationMs: 300000,
      routes: Object.fromEntries(
        routes.map((route) => [route, { count: 100 }]),
      ),
      all: { p95: 250, p99: 700 },
      failures: [],
    })),
  };
  return { browser, api };
}

test("evaluates complete browser, memory, batching and API evidence", () => {
  const { browser, api } = reports();
  validateProfile(profile, baseline);
  const evaluation = evaluateGates(browser, api, baseline);
  assert.ok(Object.values(evaluation.gates).every(Boolean));
  assert.equal(evaluation.relativeTbtImprovement, 0.5);
});

test("rejects incomplete enforced profiles before creating fixtures", () => {
  for (const change of [
    { quick: true },
    { iterations: 3 },
    { cycles: 19 },
    { stageMs: 5000 },
    { warmupMs: 2000 },
    { sessions: [1, 10] },
    { sessions: [1, 10, 25, 50, 51] },
    { sessions: [1, 10, 50, 50] },
    { cycles: NaN },
  ])
    assert.throws(() => validateProfile({ ...profile, ...change }, baseline));
  for (const p75 of [0, -1, null, NaN, "600"]) {
    assert.throws(() => validateProfile(profile, { warm: { tbtMs: { p75 } } }));
  }
  assert.throws(() => validateProfile(profile, null));
  validateProfile({ ...profile, quick: true, enforce: false, cycles: 4 }, null);
});

test("rejects missing samples and errors outside the final stage", () => {
  const { browser, api } = reports();
  const gates = () => evaluateGates(browser, api, baseline).gates;
  browser.warm.runs[1].editableMs = null;
  browser.navigationCycles.heapAfterGc[7] = null;
  api.stages[0].failures.push({ statusClass: "HTTP 429" });
  delete api.stages[1].routes[routes[0]];
  assert.equal(gates().completeBrowserRuns, false);
  assert.equal(gates().heapGrowth, false);
  assert.equal(gates().apiFailures, false);
  assert.equal(gates().completeApiStages, false);
  api.stages.pop();
  assert.equal(gates().apiP95, false);
  assert.equal(gates().apiP99, false);
});

test("fails gates when required metrics are unavailable", () => {
  const evaluation = evaluateGates(
    {
      warm: {
        contentVisibleMs: { p75: null },
        editableMs: { p75: null },
        tbtMs: { p75: null },
        maxLongTaskMs: null,
      },
      navigationCycles: { growthRatio: null, monotonicallyIncreasing: false },
      initialNetwork: { references: 0, pageInfo: 0, comments: 0 },
    },
    { stages: [] },
    null,
  );

  assert.equal(evaluation.gates.warmContentVisibleP75, false);
  assert.equal(evaluation.gates.editableP75, false);
  assert.equal(evaluation.gates.maxLongTask, false);
  assert.equal(evaluation.gates.tbtP75, false);
  assert.equal(evaluation.gates.heapGrowth, false);
  assert.equal(evaluation.gates.apiP95, false);
  assert.equal(evaluation.gates.apiP99, false);
  assert.equal(evaluation.gates.apiFailures, false);
});

test("disposes every response and records only successful fixture reads", async () => {
  const recorder = createLoadRecorder();
  let disposed = 0;
  let received = 0;
  for (const [route, expected, valid, invalid] of [
    [routes[0], "p", { items: [{ id: "p" }] }, { items: [] }],
    [routes[1], "p", { id: "p", content: { type: "doc" } }, { id: "other" }],
    [routes[2], ["a", "b"], [{ id: "a" }, { id: "b" }], [{ id: "b" }]],
    [routes[3], undefined, { items: [], meta: {} }, {}],
  ]) {
    for (const [status, payload] of [
      [200, { success: true, data: valid }],
      [200, invalid],
      [200, { success: false }],
      [200, null],
      [204],
      [302],
      [401],
      [403],
      [429],
      [500],
    ]) {
      const api = {
        get: async () => ({
          status: () => status,
          json: async () => {
            if (payload === null) throw new Error("untrusted response");
            return payload;
          },
          dispose: async () => {
            disposed += 1;
          },
        }),
      };
      await timedGet(api, recorder, route, "/sample", expected);
      assert.equal(disposed, ++received);
    }
  }
  await timedGet(
    {
      get: async () => {
        throw new Error("untrusted request");
      },
    },
    recorder,
    routes[0],
    "/",
  );
  const report = recorder.report();
  assert.equal(report.all.count, 4);
  assert.equal(report.failures.length, received - 4 + 1);
  assert.doesNotMatch(JSON.stringify(report), /untrusted/);
});

test("real Playwright requests do not follow redirects into a successful page", async () => {
  const server = createServer((req, res) => {
    if (req.url === "/redirect")
      return res.writeHead(302, { Location: "/" }).end();
    res.setHeader("Content-Type", "application/json");
    res.end(
      JSON.stringify({
        id: "p",
        content: { type: "doc", text: "x".repeat(128 * 1024) },
      }),
    );
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const api = await request.newContext({
    baseURL: `http://127.0.0.1:${server.address().port}`,
  });
  try {
    const recorder = createLoadRecorder();
    for (const url of ["/", "/redirect"])
      await timedGet(api, recorder, routes[1], url, "p");
    assert.equal(recorder.report().all.count, 1);
    assert.deepEqual(recorder.report().failures, [
      { route: routes[1], statusClass: "HTTP 302" },
    ]);
  } finally {
    await api.dispose();
    await new Promise((resolve) => server.close(resolve));
  }
});

for (const mode of ["partial", "delete failure", "broken trace", "retained"]) {
  test(`sanitizes browser evidence and records cleanup after ${mode}`, async (t) => {
    const root = await fs.mkdtemp(path.join(tmpdir(), "docmost-perf-"));
    t.after(() => fs.rm(root, { force: true, recursive: true }));
    const directory = path.join(root, "playwright-artifacts");
    await fs.mkdir(directory);
    const har = path.join(directory, "p95-browser.har");
    const id = "10000000-0000-4000-8000-000000000001";
    let disposed = false;
    let trashed = false;
    const api = {
      post: async () => ({
        ok: () => true,
        text: async () => JSON.stringify({ id }),
        dispose: async () => {},
      }),
      delete: async (url) => {
        assert.equal(url, `/api/spaces/${id}`);
        if (mode === "delete failure") throw new Error("private details");
        trashed = true;
        return {
          ok: () => true,
          text: async () => "",
          dispose: async () => {},
        };
      },
      dispose: async () => {
        disposed = true;
      },
    };
    await assert.rejects(
      withAuditCleanup(
        api,
        root,
        async () => {
          await fs.writeFile(har, "Bearer " + "x".repeat(32));
          if (mode === "broken trace")
            await fs.writeFile(
              path.join(directory, "p95-cold-trace.zip"),
              "invalid",
            );
          throw new Error("partial setup");
        },
        mode === "retained",
      ),
      /partial setup|Performance cleanup failed/,
    );
    const receipt = JSON.parse(
      await fs.readFile(path.join(root, "cleanup.json"), "utf8"),
    );
    assert.equal(disposed, true);
    assert.equal(trashed, mode !== "retained" && mode !== "delete failure");
    assert.equal(
      receipt.cleanup,
      trashed ? "trashed" : mode === "retained" ? "retained" : "failed",
    );
    if (mode === "broken trace") {
      assert.deepEqual(await fs.readdir(directory), []);
      assert.deepEqual(receipt.issues, ["artifact sanitization"]);
    } else assert.doesNotMatch(await fs.readFile(har, "utf8"), /x{32}/);
  });
}
