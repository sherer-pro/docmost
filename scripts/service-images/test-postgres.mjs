import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { execFileSync } from "node:child_process";
import { setTimeout as sleep } from "node:timers/promises";

const [baseImage, candidateImage] = process.argv.slice(2);
if (
  !baseImage ||
  !candidateImage ||
  [baseImage, candidateImage].some((image) => image.startsWith("-"))
) {
  throw new Error(
    "Usage: node scripts/service-images/test-postgres.mjs BASE_IMAGE CANDIDATE_IMAGE",
  );
}
const run = "docmost-pg-image-" + randomUUID();
const containers = new Set();
const volumes = new Set();

function docker(args, input) {
  return execFileSync("docker", args, {
    input,
    maxBuffer: 8 * 1024 * 1024,
    timeout: 90000,
    stdio: ["pipe", "pipe", "pipe"],
  });
}

function volume(suffix) {
  const name = run + "-" + suffix;
  assert.equal(
    docker(["volume", "create", "--label", "docmost.audit=" + run, name])
      .toString()
      .trim(),
    name,
  );
  volumes.add(name);
  return name;
}

function copy(source, dest) {
  docker([
    "run",
    "--rm",
    "--network",
    "none",
    "--read-only",
    "--entrypoint",
    "cp",
    "--mount",
    "type=volume,src=" + source + ",dst=/source,readonly",
    "--mount",
    "type=volume,src=" + dest + ",dst=/dest",
    baseImage,
    "-a",
    "/source/.",
    "/dest/",
  ]);
}

async function start(suffix, image, data) {
  const name = run + "-" + suffix;
  docker([
    "run",
    "-d",
    "--network",
    "none",
    "--name",
    name,
    "--label",
    "docmost.audit=" + run,
    "--mount",
    "type=volume,src=" + data + ",dst=/var/lib/postgresql",
    "-e",
    "POSTGRES_HOST_AUTH_METHOD=trust",
    "-e",
    "POSTGRES_DB=fixture",
    image,
  ]);
  containers.add(name);
  for (let attempt = 0; attempt < 75; attempt++) {
    try {
      docker([
        "exec",
        name,
        "sh",
        "-ec",
        'test "$(cat /proc/1/comm)" = postgres && pg_isready -q -U postgres -d fixture',
      ]);
      return name;
    } catch {
      if (
        docker(["inspect", "--format", "{{.State.Running}}", name])
          .toString()
          .trim() !== "true"
      )
        break;
      await sleep(400);
    }
  }
  throw new Error("Synthetic PostgreSQL did not reach readiness: " + suffix);
}

function stop(name) {
  docker(["stop", "-t", "30", name]);
  docker(["rm", name]);
  containers.delete(name);
}

function sql(container, statement) {
  return docker(
    [
      "exec",
      "-i",
      container,
      "psql",
      "-XAtq",
      "-v",
      "ON_ERROR_STOP=1",
      "-U",
      "postgres",
      "-d",
      "fixture",
    ],
    statement,
  )
    .toString()
    .trim();
}

function state(container) {
  return JSON.parse(
    sql(
      container,
      `
    SELECT json_build_object(
      'major', current_setting('server_version_num')::int / 10000,
      'rows', (SELECT count(*) FROM probe),
      'ordered_rows', (SELECT array_agg(id ORDER BY title COLLATE probe_icu) FROM probe),
      'ascii_projection', (SELECT unaccent(title) FROM probe WHERE id=2),
      'database_locale', datcollate, 'libc_collation', datcollversion,
      'libc_current', pg_database_collation_actual_version(oid),
      'icu_collation', (SELECT collversion FROM pg_collation WHERE collname='probe_icu'),
      'icu_current', (SELECT pg_collation_actual_version(oid) FROM pg_collation WHERE collname='probe_icu'),
      'fingerprint', (SELECT encode(digest(string_agg(id || title, ',' ORDER BY id), 'sha256'), 'hex') FROM probe),
      'trigrams_match', (SELECT similarity('alpha','alpha')=1),
      'extensions', (SELECT json_object_agg(extname, extversion) FROM pg_extension)
    ) FROM pg_database WHERE datname=current_database();`,
    ),
  );
}

const evidence = {
  baseImage,
  candidateImage,
  isolatedNetwork: true,
  publishedPorts: 0,
};
const configFor = (image) =>
  JSON.parse(
    docker(["image", "inspect", "--format", "{{json .Config}}", image]),
  );
const baseConfig = configFor(baseImage),
  candidateConfig = configFor(candidateImage);
for (const key of [
  "User",
  "Entrypoint",
  "Cmd",
  "StopSignal",
  "Volumes",
  "ExposedPorts",
  "WorkingDir",
]) {
  assert.deepEqual(
    candidateConfig[key],
    baseConfig[key],
    "OCI config drift: " + key,
  );
}
assert.deepEqual(
  [...candidateConfig.Env].sort(),
  [...baseConfig.Env].sort(),
  "OCI environment drift",
);
evidence.runtimeConfigMatches = true;
evidence.baseId = docker(["image", "inspect", "--format", "{{.Id}}", baseImage])
  .toString()
  .trim();
evidence.candidateId = docker([
  "image",
  "inspect",
  "--format",
  "{{.Id}}",
  candidateImage,
])
  .toString()
  .trim();
try {
  const original = volume("original"),
    upgraded = volume("upgraded"),
    rollback = volume("rollback"),
    restored = volume("restored");
  const source = await start("base", baseImage, original);
  sql(
    source,
    `
    CREATE EXTENSION unaccent; CREATE EXTENSION pg_trgm; CREATE EXTENSION pgcrypto;
    CREATE COLLATION probe_icu (provider=icu, locale='en-US');
    CREATE TABLE probe(id int PRIMARY KEY, title text NOT NULL);
    INSERT INTO probe VALUES (1,'alpha'),(2,U&'caf\\00E9'),(3,U&'\\00C5ngstr\\00F6m');
    CREATE INDEX probe_icu_idx ON probe(title COLLATE probe_icu);
    CREATE INDEX probe_trgm ON probe USING gin(title gin_trgm_ops);
  `,
  );
  const baseline = state(source);
  assert.equal(baseline.major, 18);
  assert.equal(baseline.rows, 3);
  assert.equal(baseline.ascii_projection, "cafe");
  assert(
    baseline.trigrams_match &&
      baseline.libc_collation &&
      baseline.icu_collation,
  );
  assert.equal(baseline.libc_collation, baseline.libc_current);
  assert.equal(baseline.icu_collation, baseline.icu_current);
  stop(source);
  copy(original, upgraded);

  const candidate = await start("candidate", candidateImage, upgraded);
  assert.deepEqual(state(candidate), baseline);
  sql(candidate, "INSERT INTO probe VALUES (4, 'delta'); CHECKPOINT;");
  const updated = state(candidate);
  assert.equal(updated.rows, 4);
  const dump = docker([
    "exec",
    candidate,
    "pg_dump",
    "-Fc",
    "-U",
    "postgres",
    "fixture",
  ]);
  stop(candidate);
  copy(upgraded, rollback);

  const old = await start("rollback", baseImage, rollback);
  assert.deepEqual(state(old), updated);
  stop(old);
  const restore = await start("restore", baseImage, restored);
  docker(
    [
      "exec",
      "-i",
      restore,
      "pg_restore",
      "--exit-on-error",
      "-U",
      "postgres",
      "-d",
      "fixture",
    ],
    dump,
  );
  assert.deepEqual(state(restore), updated);
  stop(restore);
  const sourceAgain = await start("original", baseImage, original);
  assert.deepEqual(state(sourceAgain), baseline);
  stop(sourceAgain);
  Object.assign(evidence, {
    baseline,
    updated,
    dumpBytes: dump.length,
    originalRetained: true,
    physicalRollback: true,
    logicalRestore: true,
  });
} finally {
  for (const name of containers) docker(["rm", "-f", "-v", name]);
  for (const name of volumes) {
    assert.equal(
      docker([
        "volume",
        "inspect",
        "--format",
        '{{index .Labels "docmost.audit"}}',
        name,
      ])
        .toString()
        .trim(),
      run,
    );
    docker(["volume", "rm", name]);
  }
}
console.log(JSON.stringify({ ...evidence, resourcesRemoved: true }, null, 2));
