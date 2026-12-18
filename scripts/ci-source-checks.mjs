import { appendFile } from "node:fs/promises";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { actionsClient } from "./ci-actions.mjs";

export const sourceJobs = [
  "Build, lint, and unit tests",
  "PostgreSQL, Redis, Typesense, migrations, and server E2E",
];

const successful = (record) =>
  record.status === "completed" && record.conclusion === "success";

function isMainPush(run, repository, sha, now) {
  // The maintenance review expires at a UTC date boundary.
  const created = new Date(run.created_at);
  return (
    Number.isSafeInteger(run.id) &&
    run.id > 0 &&
    Number.isSafeInteger(run.run_attempt) &&
    run.run_attempt > 0 &&
    run.repository?.full_name === repository &&
    run.head_repository?.full_name === repository &&
    run.path === ".github/workflows/ci.yml" &&
    run.event === "push" &&
    run.head_branch === "main" &&
    run.head_sha === sha &&
    created <= now &&
    created.toISOString().slice(0, 10) === now.toISOString().slice(0, 10)
  );
}

export async function findSourceChecks({
  repository,
  sha,
  get,
  wait = sleep,
  now = () => new Date(),
}) {
  if (!/^[a-f0-9]{40}$/u.test(sha)) return null;
  const query = `workflows/ci.yml/runs?event=push&branch=main&head_sha=${sha}&per_page=2`;
  try {
    // Let a concurrent push finish while keeping the release wait bounded.
    for (let poll = 0; poll <= 8; poll++) {
      const { total_count, workflow_runs } = await get(query);
      if (total_count !== 1 || workflow_runs.length !== 1) return null;
      const [run] = workflow_runs;
      if (!isMainPush(run, repository, sha, now())) return null;
      if (["queued", "in_progress"].includes(run.status) && poll < 8) {
        await wait(30_000);
        continue;
      }
      if (!successful(run)) return null;
      const { jobs, total_count: count } = await get(
        `runs/${run.id}/attempts/${run.run_attempt}/jobs?per_page=100`,
      );
      if (count !== jobs.length) return null;
      for (const name of sourceJobs) {
        const matches = jobs.filter((job) => job.name === name);
        const [job] = matches;
        if (
          matches.length !== 1 ||
          !successful(job) ||
          job.head_sha !== sha ||
          job.run_id !== run.id ||
          job.run_attempt !== run.run_attempt ||
          !job.steps?.length ||
          !job.steps.every(successful)
        ) {
          return null;
        }
      }
      // Do not mix a completed attempt with a later rerun.
      const latest = await get(`runs/${run.id}`);
      if (
        latest.id !== run.id ||
        latest.run_attempt !== run.run_attempt ||
        !successful(latest) ||
        !isMainPush(latest, repository, sha, now())
      ) {
        return null;
      }
      return { id: run.id, attempt: run.run_attempt };
    }
  } catch {
    console.warn("Could not verify push evidence. Running all source checks.");
  }
  return null;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const {
    GITHUB_REPOSITORY: repository,
    GITHUB_SHA: sha,
    GH_TOKEN,
  } = process.env;
  const proof = await findSourceChecks({
    repository,
    sha,
    get: actionsClient(repository, GH_TOKEN),
  });
  const summary = proof
    ? `Reusing [main CI](https://github.com/${repository}/actions/runs/${proof.id}/attempts/${proof.attempt}) source checks for ${sha}.`
    : "No verified main push. Running the complete source and image checks.";
  await appendFile(process.env.GITHUB_STEP_SUMMARY, `${summary}\n`);
  if (proof) {
    await appendFile(process.env.GITHUB_OUTPUT, `validated_sha=${sha}\n`);
  }
}
