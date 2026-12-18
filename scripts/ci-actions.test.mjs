import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { checkCandidate } from "./ci-candidate.mjs";
import { findSourceChecks } from "./ci-source-checks.mjs";
import { monthlyUsage } from "./ci-usage.mjs";

const repository = "owner/docmost";
const sha = "a".repeat(40);
const success = { status: "completed", conclusion: "success" };

function fixture() {
  const run = {
    ...success,
    id: 20,
    run_attempt: 2,
    path: ".github/workflows/ci.yml",
    repository: { full_name: repository },
    head_repository: { full_name: repository },
    head_branch: "main",
    head_sha: sha,
    event: "push",
    created_at: "2026-01-21T11:00:00Z",
  };
  const jobs = [
    "Build, lint, and unit tests",
    "PostgreSQL, Redis, Typesense, migrations, and server E2E",
  ].map((name) => ({
    ...success,
    name,
    run_id: 20,
    run_attempt: 2,
    head_sha: sha,
    steps: [{ ...success }],
  }));
  const list = { total_count: 1, workflow_runs: [run] };
  const responses = {
    [`workflows/ci.yml/runs?event=push&branch=main&head_sha=${sha}&per_page=2`]:
      list,
    "runs/20/attempts/2/jobs?per_page=100": {
      jobs,
      get total_count() {
        return jobs.length;
      },
    },
    "runs/20": { ...run },
  };
  const options = {
    repository,
    sha,
    now: () => new Date("2026-01-21T12:00:00Z"),
    get: async (path) => responses[path],
  };
  return { options, list, run, jobs, latest: responses["runs/20"] };
}

test("reuses the exact main push attempt even when production smoke was deferred", async () => {
  const { options, jobs } = fixture();
  jobs.push({ name: "Production image", conclusion: "skipped" });
  assert.deepEqual(await findSourceChecks(options), { id: 20, attempt: 2 });
});

test("never trusts other refs, repos, events, stale or incomplete attempts", async () => {
  for (const change of [
    { head_sha: "b".repeat(40) },
    { head_branch: "feature" },
    { repository: { full_name: "fork/docmost" } },
    { head_repository: { full_name: "fork/docmost" } },
    { path: ".github/workflows/docker.yml" },
    { event: "pull_request" },
    { event: "workflow_dispatch" },
    { conclusion: "failure" },
    { conclusion: "cancelled" },
    { conclusion: "skipped" },
    { created_at: "2026-01-20T23:59:59Z" },
    { created_at: "invalid" },
  ]) {
    const { run, options } = fixture();
    Object.assign(run, change);
    assert.equal(await findSourceChecks(options), null, JSON.stringify(change));
  }
  for (const mutate of [
    ({ list }) => {
      list.total_count = 2;
    },
    ({ list }) => {
      list.workflow_runs = [];
    },
    ({ latest }) => {
      latest.run_attempt++;
    },
    ({ latest }) => {
      latest.conclusion = "failure";
    },
    ({ jobs }) => {
      jobs.pop();
    },
    ({ jobs }) => {
      jobs.push(jobs[0]);
    },
    ({ jobs }) => {
      jobs[0].head_sha = "b".repeat(40);
    },
    ({ jobs }) => {
      jobs[1].run_id++;
    },
    ({ jobs }) => {
      jobs[1].run_attempt--;
    },
    ({ jobs }) => {
      jobs[1].conclusion = "skipped";
    },
    ({ jobs }) => {
      jobs[0].steps = [];
    },
    ({ jobs }) => {
      jobs[1].steps[0].conclusion = "skipped";
    },
    ({ options }) => {
      options.get = async () => {
        throw new Error("offline");
      };
    },
  ]) {
    const data = fixture();
    mutate(data);
    assert.equal(await findSourceChecks(data.options), null, String(mutate));
  }
});

test("a concurrent push can finish, but waiting is bounded", async () => {
  for (const finishes of [true, false]) {
    const { run, options } = fixture();
    run.status = "in_progress";
    run.conclusion = null;
    let waited = 0;
    options.wait = async (ms) => {
      waited += ms;
      if (finishes) Object.assign(run, success);
    };
    assert.deepEqual(
      await findSourceChecks(options),
      finishes ? { id: 20, attempt: 2 } : null,
    );
    assert.equal(waited, finishes ? 30_000 : 240_000);
  }
});

test("monthly report counts parallel jobs and prior attempts without charging skipped jobs", async () => {
  const interval = {
    started_at: "2026-02-01T10:00:00Z",
    completed_at: "2026-02-01T10:00:30Z",
  };
  const data = {
    "runs?created=2026-02-01..2026-02-28&per_page=100&page=1": {
      total_count: 1,
      workflow_runs: [
        { id: 9, path: "ci.yml", run_attempt: 2, status: "completed" },
      ],
    },
    "runs/9/jobs?filter=all&per_page=100": {
      total_count: 4,
      jobs: [
        { ...interval, name: "build", conclusion: "failure" },
        { ...interval, name: "build", conclusion: "success" },
        {
          ...interval,
          name: "Required release gates / Production image, embedded RAG sync, MCP, and collaboration",
        },
        { ...interval, name: "unused", conclusion: "skipped" },
      ],
    },
  };
  const get = async (path) => data[path];
  assert.deepEqual(await monthlyUsage("2026-02", get), {
    "ci.yml": {
      runs: 1,
      attempts: 2,
      unfinished: 0,
      seconds: 90,
      smokeSeconds: 30,
    },
  });
  await assert.rejects(monthlyUsage("2026-13", get), /YYYY-MM/);
  data["runs/9/jobs?filter=all&per_page=100"].total_count++;
  await assert.rejects(monthlyUsage("2026-02", get), /Incomplete jobs/);
});

const digest = "sha256:" + "1".repeat(64);
const version = JSON.parse(readFileSync("package.json", "utf8")).version;

const release = {
  CANDIDATE_DIGEST: digest,
  GITHUB_SHA: sha,
  GITHUB_EVENT_NAME: "release",
  GITHUB_REF: "refs/tags/v" + version,
};
const image = "shererpro/docmost@" + digest;

test("loads the immutable candidate for the selected release or manual SHA", () => {
  for (const event of ["release", "workflow_dispatch"]) {
    const calls = [];
    const docker = (...args) => {
      calls.push(args);
      if (args[3]?.includes("revision")) return sha;
      if (args[3]?.includes("version"))
        return event === "release" ? version : "manual-" + sha.slice(0, 12);
    };
    checkCandidate("load", { ...release, GITHUB_EVENT_NAME: event }, docker);
    assert.deepEqual(calls[0], ["pull", image]);
    assert.deepEqual(
      calls.slice(1, 3).map((args) => args.at(-1)),
      [image, image],
    );
    assert.deepEqual(calls[3], ["tag", image, "docmost:ci"]);
  }
});

test("rejects other refs, labels, events and missing or mutable image references", () => {
  const never = () => assert.fail("Docker must not run");
  for (const change of [
    { GITHUB_REF: "refs/tags/wrong" },
    { GITHUB_EVENT_NAME: "push" },
    { CANDIDATE_DIGEST: "latest" },
    { CANDIDATE_DIGEST: "" },
  ]) {
    assert.throws(
      () => checkCandidate("load", { ...release, ...change }, never),
      /Unexpected|invalid/,
    );
  }
  for (const wrong of ["revision", "version"]) {
    assert.throws(
      () =>
        checkCandidate("load", release, (cmd, _, flag, field) => {
          assert.notEqual(cmd, "tag");
          if (field?.includes(wrong)) return "stale";
          return field?.includes("revision") ? sha : version;
        }),
      /OCI labels/,
    );
  }
});

test("only the original image ID can produce a receipt and only its digest can pass", () => {
  const other = "sha256:" + "2".repeat(64);
  const localId = "sha256:" + "3".repeat(64);
  const inspect =
    (actual) =>
    (...args) =>
      args.at(-1) === image ? localId : actual;
  assert.equal(checkCandidate("confirm", release, inspect(localId)), digest);
  assert.throws(
    () => checkCandidate("confirm", release, inspect(other)),
    /does not match/,
  );
  checkCandidate("require-tested", { ...release, TESTED_DIGEST: digest });
  for (const TESTED_DIGEST of [undefined, "", other]) {
    assert.throws(
      () => checkCandidate("require-tested", { ...release, TESTED_DIGEST }),
      /did not confirm/,
    );
  }
  assert.throws(() => checkCandidate("require-tested", {}), /invalid/);
});
