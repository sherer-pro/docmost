import { fileURLToPath } from "node:url";
import { actionsClient } from "./ci-actions.mjs";

// Count completed job intervals, including parallel jobs and all reruns.
// The Actions API only exposes retained history. These are not billed minutes.
export async function monthlyUsage(month, get) {
  if (!/^\d{4}-(0[1-9]|1[0-2])$/u.test(month)) {
    throw new Error("Provide a UTC month in YYYY-MM format");
  }
  const end = new Date(`${month}-01T00:00:00Z`);
  end.setUTCMonth(end.getUTCMonth() + 1);
  const created = `${month}-01..${new Date(end - 1).toISOString().slice(0, 10)}`;
  const totals = new Map();
  const seen = new Set();
  for (let page = 1; ; page++) {
    const { total_count, workflow_runs } = await get(
      `runs?created=${created}&per_page=100&page=${page}`,
    );
    if (total_count > 1000)
      throw new Error("Monthly run search exceeds the API limit");
    for (const run of workflow_runs) {
      if (seen.has(run.id))
        throw new Error("Run list changed. Retry the report.");
      seen.add(run.id);
      const row = totals.get(run.path) ?? {
        runs: 0,
        attempts: 0,
        unfinished: 0,
        seconds: 0,
        smokeSeconds: 0,
      };
      totals.set(run.path, row);
      row.runs++;
      row.attempts += run.run_attempt;
      if (run.status !== "completed") row.unfinished++;
      const { total_count: count, jobs } = await get(
        `runs/${run.id}/jobs?filter=all&per_page=100`,
      );
      if (count !== jobs.length)
        throw new Error(`Incomplete jobs for run ${run.id}`);
      for (const job of jobs) {
        if (
          job.conclusion === "skipped" ||
          !job.started_at ||
          !job.completed_at
        )
          continue;
        const seconds =
          (Date.parse(job.completed_at) - Date.parse(job.started_at)) / 1000;
        if (!Number.isFinite(seconds) || seconds < 0)
          throw new Error("Invalid job duration");
        row.seconds += seconds;
        if (
          job.name.includes(
            "Production image, embedded RAG sync, MCP, and collaboration",
          )
        ) {
          row.smokeSeconds += seconds;
        }
      }
    }
    if (seen.size === total_count) return Object.fromEntries(totals);
    if (workflow_runs.length < 100)
      throw new Error("Incomplete workflow history");
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const month = process.argv[2] ?? new Date().toISOString().slice(0, 7);
  const repository = process.env.GITHUB_REPOSITORY || "sherer-pro/docmost";
  const usage = await monthlyUsage(
    month,
    actionsClient(repository, process.env.GH_TOKEN),
  );
  console.log(`${repository} | ${month} UTC | retained job time in seconds`);
  console.table(usage);
  const seconds = Object.values(usage).reduce(
    (sum, row) => sum + row.seconds,
    0,
  );
  console.log(`Total runner minutes: ${(seconds / 60).toFixed(1)}`);
}
