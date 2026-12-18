import { execFileSync } from "node:child_process";
import { appendFileSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const digestPattern = /^sha256:[a-f0-9]{64}$/u;
const localImage = "docmost:ci";

function docker(...args) {
  return execFileSync("docker", args, {
    encoding: "utf8",
    stdio: ["ignore", args[0] === "image" ? "pipe" : "inherit", "inherit"],
  })?.trim();
}

export function checkCandidate(mode, env, run = docker) {
  const digest = env.CANDIDATE_DIGEST;
  if (!digestPattern.test(digest))
    throw new Error("Missing or invalid candidate digest");
  if (mode === "require-tested") {
    if (env.TESTED_DIGEST !== digest) {
      throw new Error("Full acceptance did not confirm this Docker candidate");
    }
    return;
  }
  const image = `shererpro/docmost@${digest}`;
  const inspect = (name, field) =>
    run("image", "inspect", "--format", field, name);
  if (mode === "confirm") {
    const expected = inspect(image, "{{.Id}}");
    if (
      !digestPattern.test(expected) ||
      inspect(localImage, "{{.Id}}") !== expected
    ) {
      throw new Error("The tested image does not match the candidate");
    }
    return digest;
  }
  if (mode !== "load") throw new Error("Unexpected candidate operation");
  const sha = env.GITHUB_SHA;
  if (!/^[a-f0-9]{40}$/u.test(sha)) throw new Error("Invalid commit SHA");
  let version;
  if (env.GITHUB_EVENT_NAME === "release") {
    version = JSON.parse(readFileSync("package.json", "utf8")).version;
    if (env.GITHUB_REF !== `refs/tags/v${version}`)
      throw new Error("Unexpected release tag");
  } else if (env.GITHUB_EVENT_NAME === "workflow_dispatch") {
    version = `manual-${sha.slice(0, 12)}`;
  } else {
    throw new Error("Unexpected candidate event");
  }
  run("pull", image);
  const label = (field) =>
    inspect(
      image,
      `{{index .Config.Labels "org.opencontainers.image.${field}"}}`,
    );
  if (label("revision") !== sha || label("version") !== version) {
    throw new Error(
      "Candidate OCI labels do not match the selected commit and version",
    );
  }
  run("tag", image, localImage);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const digest = checkCandidate(process.argv[2], process.env);
  if (digest) appendFileSync(process.env.GITHUB_OUTPUT, `digest=${digest}\n`);
}
