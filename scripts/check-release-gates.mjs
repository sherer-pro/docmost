import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { sourceJobs } from "./ci-source-checks.mjs";

const REQUIRED_JOB_COMMANDS = {
  validate: [
    "pnpm check:no-ee",
    "pnpm test:no-ee",
    "pnpm check:architecture",
    "pnpm check:release-version",
    "pnpm check:release-gates",
    "pnpm build",
    "pnpm test:editor-ext:server",
    "pnpm check:client-bundle",
    "pnpm routes:inventory:check",
    "pnpm check:rag-docs",
    "pnpm check:ai-docs",
    "pnpm check:release-source-contracts",
    "pnpm test:text-contracts",
    "pnpm check:env",
    "pnpm check:telemetry",
    "pnpm check:maintenance-audit",
    "pnpm lint",
    "pnpm --filter ./apps/client test",
    "pnpm --filter ./apps/server test",
    "pnpm test:rag-sync:contract",
    "pnpm test:security",
    "pnpm check:comments:en",
    "pnpm check:audit-exceptions",
    "pnpm audit --prod --audit-level high",
  ],
  integration: [
    "pnpm server:build",
    "pnpm --filter ./apps/server migration:latest",
    "pnpm --filter ./apps/server test:e2e",
    "node --expose-gc scripts/ci-typesense-memory-soak.mjs",
  ],
  "production-smoke": [
    "pnpm check:audit-exceptions",
    "pnpm audit --prod --audit-level high",
    "node scripts/ci-candidate.mjs load",
    "node scripts/ci-candidate.mjs confirm",
    'build_version="$(node -p "require(\'./package.json\').version")"',
    'docker build --build-arg PNPM_OFFLINE=0 --build-arg "BUILD_VERSION=${build_version}" --build-arg "BUILD_REVISION=${GITHUB_SHA}" -t docmost:ci .',
    "node scripts/ci-postgres-runtime-migration-smoke.mjs --app-image docmost:ci",
    "pnpm test:backup:e2e",
    "apps/server/dist/apps/server/src/database/migrate-latest.js",
    "node scripts/ci-production-smoke.mjs",
    "node scripts/ci-runtime-recovery-smoke.mjs",
    "python -m pip install -r apps/client/e2e/requirements.txt",
    "python -m unittest apps/client/e2e/editor/test_verify_export_artifacts.py",
    "pnpm test:editor:e2e",
    "pnpm test:pwa:e2e",
    "pnpm test:database-focus:e2e",
    "pnpm test:ai:e2e",
    "pnpm test:ai-context:e2e",
    "node scripts/ci-embedded-rag-sync-smoke.mjs prepare",
    "scripts/ci-rag-sync-db-invariants.sql",
    "docker restart --timeout 5 docmost-app docmost-app-replica",
    "node scripts/ci-embedded-rag-sync-smoke.mjs resume",
    "node scripts/sanitize-ci-log-stream.mjs",
    "node scripts/scan-ci-artifacts.mjs ci-artifacts",
    "touch ci-artifacts/.sanitized",
    'node scripts/scan-ci-artifacts.mjs "$audit_root"',
  ],
};

const REQUIRED_JOB_METADATA = {
  integration: [
    "typesense/typesense:30.2@sha256:610f2d34b1f93d00762869da2c67736775e5798d19a2c8b91b014b8a0cc1e110",
    "--tmpfs /data",
    'TYPESENSE_E2E_ISOLATED: "true"',
  ],
  "production-smoke": [
    "--restart unless-stopped --name docmost-app",
    "--restart unless-stopped --name docmost-app-replica",
    "--restart unless-stopped --name docmost-collab",
    "apps/server/dist/apps/server/src/runtime/process-supervisor.js",
    "-e DRAWIO_URL=https://embed.diagrams.net",
    "DOCMOST_DRAWIO_AUDIT_URL: https://embed.diagrams.net",
    "cache-dependency-path: apps/client/e2e/requirements.txt",
    "if: failure() && hashFiles('ci-artifacts/.sanitized') != ''",
    "retention-days: 7",
    "DOCMOST_EDITOR_AUDIT_ROOT: ${{ github.workspace }}/output/audit/editor",
    "name: editor-acceptance-artifacts",
    "if: failure() && hashFiles('output/audit/editor/.sanitized') != ''",
    "DOCMOST_AI_CONTEXT_AUDIT_ROOT: ${{ github.workspace }}/output/audit/ai-context",
    "name: ai-context-acceptance-artifacts",
    "if: failure() && hashFiles('output/audit/ai-context/.sanitized') != ''",
  ],
};

const REQUIRED_WORKFLOW_JOBS = {
  "rag-open-webui-compat.yml": {
    jobName: "compatibility",
    commands: [
      "pnpm install --frozen-lockfile",
      "node scripts/run-rag-open-webui-compat.mjs",
      "node scripts/sanitize-ci-log-stream.mjs",
      "node scripts/scan-ci-artifacts.mjs output/audit",
      "touch output/audit/.sanitized",
    ],
    metadata: [
      "version: 10.4.0",
      "if: failure() && hashFiles('output/audit/.sanitized') != ''",
      "retention-days: 7",
    ],
  },
};

const REQUIRED_VERIFICATION_COMMANDS = {
  "verify:quick": [
    "run check:no-ee",
    "run test:no-ee",
    "run check:architecture",
    "run check:release-version",
    "run check:release-gates",
    "run check:env",
    "run check:telemetry",
    "run check:ai-docs",
    "run lint",
    "run test",
    "run test:security",
  ],
  "verify:full": [
    "run check:no-ee",
    "run test:no-ee",
    "run check:architecture",
    "run check:release-version",
    "run check:release-gates",
    "run check:env",
    "run check:telemetry",
    "run check:maintenance-audit",
    "run check:ai-docs",
    "run build",
    "run test:editor-ext:server",
    "run check:client-bundle",
    "run lint",
    "run test:all",
    "run test:security",
  ],
  "verify:release": [
    "run verify:full",
    "run routes:inventory:check",
    "run check:rag-docs",
    "run check:release-source-contracts",
    "run check:comments:en",
    "run check:audit-exceptions",
    "run test:text-contracts",
    "run test:editor-ext",
    "run test:rag-sync:contract",
    "run test:mcp:audit-client",
    "pnpm audit --prod --audit-level high",
    "run test:pwa:e2e",
    "run test:database-focus:e2e",
    "run test:ai:e2e",
    "run test:ai-agent:e2e",
    "run test:editor:e2e",
    "run test:ai-context:e2e",
  ],
};

const REQUIRED_PACKAGE_SCRIPT_COMMANDS = {
  "check:release-gates": ["scripts/ci-actions.test.mjs"],
  "test:database-focus:e2e": [
    "node apps/client/e2e/database/run.mjs",
    "--browser=all",
    "--grep=",
    "database title",
    "pending cell focus",
    "late Enter",
    "Enter still",
    "select keyboard",
    "old cell response",
  ],
  "check:release-source-contracts": [
    "node --test scripts/check-release-source-contracts.test.mjs",
    "node scripts/check-release-source-contracts.mjs",
  ],
  "test:security": [
    "corepack pnpm run test:security:dependencies",
    "corepack pnpm run test:security:ai-harness",
    "node --test apps/server/test/fixtures/ai-external-mcp-hostile-server.test.mjs",
  ],
  "test:security:dependencies": [
    "node --import tsx --test --test-timeout=15000 scripts/security-dependencies.test.mjs",
  ],
  "test:security:ai-harness": [
    "node --test",
    "scripts/ai-application-log-scan.test.mjs",
    "apps/server/test/ai-quality-cloud-gateway.test.mjs",
    "apps/server/test/ai-quality-provider-proxy.test.mjs",
    "apps/server/test/ai-quality-transmission.test.mjs",
    "apps/server/test/reproject-ai-rag-transmission.test.mjs",
    "scripts/generate-rag-quality-corpus.test.mjs",
    "scripts/rag-quality-benchmark.test.mjs",
  ],
};

function jobBlock(source, jobName) {
  const lines = source.split(/\r?\n/u);
  const start = lines.findIndex((line) => line === `  ${jobName}:`);
  if (start < 0) {
    return "";
  }

  let end = lines.length;
  for (let index = start + 1; index < lines.length; index += 1) {
    if (/^  [A-Za-z0-9_-]+:\s*$/u.test(lines[index])) {
      end = index;
      break;
    }
  }
  return lines.slice(start, end).join("\n");
}

function hasNeed(block, dependency) {
  return new RegExp(
    `^    needs:\\s*(?:${dependency}|\\[[^\\]]*\\b${dependency}\\b[^\\]]*\\])\\s*$`,
    "mu",
  ).test(block);
}

function executableWorkflowText(block) {
  return block
    .split(/\r?\n/u)
    .filter((line) => !line.trimStart().startsWith("#"))
    .join("\n");
}

function workflowStepBlocks(block) {
  const lines = block.split(/\r?\n/u);
  const starts = [];
  for (let index = 0; index < lines.length; index += 1) {
    if (/^ {6}-\s+/u.test(lines[index])) {
      starts.push(index);
    }
  }
  return starts.map((start, index) =>
    lines.slice(start, starts[index + 1] ?? lines.length).join("\n"),
  );
}

function runLines(step) {
  const lines = step.split(/\r?\n/u);
  const runIndex = lines.findIndex((line) => /^\s+run:\s*/u.test(line));
  if (runIndex < 0) {
    return [];
  }
  const match = /^(\s+)run:\s*(.*)$/u.exec(lines[runIndex]);
  const value = match?.[2]?.trim() ?? "";
  if (!/^\|[-+]?$/u.test(value) && !/^>[-+]?$/u.test(value)) {
    return value ? [value] : [];
  }

  const indentation = match?.[1]?.length ?? 0;
  const result = [];
  for (let index = runIndex + 1; index < lines.length; index += 1) {
    const line = lines[index];
    if (line.trim() === "") {
      result.push("");
      continue;
    }
    const currentIndentation = /^\s*/u.exec(line)?.[0].length ?? 0;
    if (currentIndentation <= indentation) {
      break;
    }
    result.push(line.trimStart());
  }
  return result;
}

function stepIsDisabled(step) {
  return /^\s+if:\s*(?:false|\$\{\{\s*false\s*\}\})\s*$/imu.test(step);
}

function executableCommandLines(step, command) {
  if (stepIsDisabled(step)) {
    return [];
  }
  return runLines(step).filter((line) => {
    const trimmed = line.trim();
    const commandIndex = trimmed.indexOf(command);
    if (commandIndex < 0 || trimmed.startsWith("#")) {
      return false;
    }
    const prefix = trimmed.slice(0, commandIndex).trim();
    return !/^(?:echo|printf)\b/u.test(prefix);
  });
}

function requireWorkflowCommand(errors, block, jobName, command) {
  const matches = workflowStepBlocks(block).flatMap((step) =>
    executableCommandLines(step, command),
  );
  if (matches.length === 0) {
    errors.push(`${jobName} must run ${command}`);
    return;
  }
  if (
    matches.every((line) => line.slice(line.indexOf(command)).includes("||"))
  ) {
    errors.push(`${jobName} must not mask failures from ${command}`);
  }
}

function requireJobCommands(errors, block, jobName) {
  if (!block) {
    errors.push(`ci.yml must define the ${jobName} job`);
    return;
  }
  for (const command of REQUIRED_JOB_COMMANDS[jobName]) {
    requireWorkflowCommand(errors, block, jobName, command);
  }
  const executableText = executableWorkflowText(block);
  for (const metadata of REQUIRED_JOB_METADATA[jobName] ?? []) {
    if (!executableText.includes(metadata)) {
      errors.push(`${jobName} must define ${metadata}`);
    }
  }
  if (/^\s+continue-on-error:\s*true\s*$/mu.test(block)) {
    errors.push(`${jobName} must not continue on error`);
  }
}

function validateVerificationScripts(errors, packageJson) {
  for (const [scriptName, commands] of Object.entries(
    REQUIRED_PACKAGE_SCRIPT_COMMANDS,
  )) {
    const script = packageJson?.scripts?.[scriptName];
    if (typeof script !== "string") {
      errors.push(`package.json must define ${scriptName}`);
      continue;
    }
    for (const command of commands) {
      if (!script.includes(command)) {
        errors.push(`${scriptName} must include ${command}`);
      }
    }
  }

  for (const [scriptName, commands] of Object.entries(
    REQUIRED_VERIFICATION_COMMANDS,
  )) {
    const script = packageJson?.scripts?.[scriptName];
    if (typeof script !== "string") {
      errors.push(`package.json must define ${scriptName}`);
      continue;
    }
    const segments = script.split(/\s+&&\s+/u).map((segment) => segment.trim());
    for (const command of commands) {
      const expected = command.startsWith("pnpm ")
        ? `corepack ${command}`
        : `corepack pnpm ${command}`;
      if (!segments.includes(expected)) {
        errors.push(`${scriptName} must include ${command}`);
      }
    }
  }
}

function validateWorkflowHygiene(errors, workflowSources) {
  for (const [fileName, source] of Object.entries(workflowSources)) {
    if (!/^permissions:\s*\r?\n\s{2}contents:\s*read\s*$/mu.test(source)) {
      errors.push(`${fileName} must default to contents: read permissions`);
    }
    if (!/^concurrency:\s*$/mu.test(source)) {
      errors.push(`${fileName} must define concurrency`);
    }
    if (!/^\s{2}cancel-in-progress:\s*.+$/mu.test(source)) {
      errors.push(`${fileName} must define cancel-in-progress`);
    }

    for (const match of source.matchAll(
      /^\s*uses:\s*([^\s#]+)(?:\s+#.*)?$/gmu,
    )) {
      const reference = match[1];
      if (reference.startsWith("./")) {
        continue;
      }
      if (
        reference.startsWith("docker://") &&
        /@sha256:[0-9a-f]{64}$/u.test(reference)
      ) {
        continue;
      }
      if (!/@[0-9a-f]{40}$/u.test(reference)) {
        errors.push(
          `${fileName} action ${reference} must use an immutable 40-character commit SHA`,
        );
      }
    }

    const requiredJob = REQUIRED_WORKFLOW_JOBS[fileName];
    if (requiredJob) {
      const block = jobBlock(source, requiredJob.jobName);
      for (const command of requiredJob.commands) {
        requireWorkflowCommand(errors, block, requiredJob.jobName, command);
      }
      const executableText = executableWorkflowText(block);
      for (const metadata of requiredJob.metadata) {
        if (!executableText.includes(metadata)) {
          errors.push(`${requiredJob.jobName} must define ${metadata}`);
        }
      }
    }
  }
}

function validateAiGuideGateMetadata(errors, ciSource) {
  const validate = jobBlock(ciSource, "validate");
  const steps = workflowStepBlocks(validate);
  const checkout = steps.find((step) => /actions\/checkout@/u.test(step));
  if (!checkout || !/^\s+fetch-depth:\s*0\s*$/mu.test(checkout)) {
    errors.push(
      "validate checkout must use fetch-depth: 0 for AI guide diff checks",
    );
  }

  const guideStep = steps.find(
    (step) => executableCommandLines(step, "pnpm check:ai-docs").length > 0,
  );
  for (const [revision, field] of [
    ["base", "before"],
    ["head", "after"],
  ]) {
    const variable = `AI_GUIDE_${revision.toUpperCase()}_SHA`;
    const push = `github.event_name == 'push' && github.event.before != '${"0".repeat(40)}' && github.event.${field}`;
    const expected = `${variable}: \${{ github.event.pull_request.${revision}.sha || (${push}) || '' }}`;
    if (!guideStep?.split(/\r?\n/u).some((line) => line.trim() === expected)) {
      errors.push(`AI documentation gate must receive ${variable}`);
    }
  }
}

function validateCiTriggerContract(errors, ciSource) {
  const lines = ciSource.split(/\r?\n/u);
  const start = lines.findIndex((line) => /^on:\s*$/u.test(line));
  const triggerLines = [];
  for (let index = start + 1; start >= 0 && index < lines.length; index += 1) {
    if (/^\S/u.test(lines[index])) {
      break;
    }
    triggerLines.push(lines[index]);
  }
  const triggers = triggerLines.join("\n");
  if (!/^\s{2}push:\s*$/mu.test(triggers)) {
    errors.push(
      "ci.yml must run on push so main is validated between releases",
    );
    return;
  }
  const pushTrigger =
    /^\s{2}push:\s*\r?\n((?:\s{4}.*(?:\r?\n|$))*)/mu.exec(triggers)?.[1] ?? "";
  if (
    !/^\s{4}branches:/mu.test(pushTrigger) ||
    !/\bmain\b/u.test(pushTrigger)
  ) {
    errors.push("ci.yml push trigger must target the main branch");
  }
}

function validateSourceReuse(errors, ciSource, dockerSource) {
  const validate = jobBlock(ciSource, "validate");
  const integration = jobBlock(ciSource, "integration");
  const smoke = jobBlock(ciSource, "production-smoke");
  const lookup = jobBlock(dockerSource, "source-checks");
  const gates = jobBlock(dockerSource, "gates");
  const services = jobBlock(dockerSource, "service-images");
  const requireLine = (block, line) => {
    if (!block.split(/\r?\n/u).includes(line)) {
      errors.push(`Missing CI evidence binding: ${line.trim()}`);
    }
  };
  requireLine(validate, `    name: ${sourceJobs[0]}`);
  requireLine(integration, `    name: ${sourceJobs[1]}`);
  requireLine(validate, "    if: github.event_name != 'release' || inputs.validated_sha != github.sha");
  requireLine(lookup, "      actions: read");
  requireLine(lookup, "    needs: candidate");
  requireLine(lookup, "          persist-credentials: false");
  requireLine(lookup, "          GH_TOKEN: ${{ github.token }}");
  requireLine(lookup, "      validated_sha: ${{ steps.lookup.outputs.validated_sha }}");
  requireWorkflowCommand(errors, lookup, "source-checks", "node scripts/ci-source-checks.mjs");
  requireLine(gates, "    needs: [candidate, source-checks]");
  requireLine(gates, "      validated_sha: ${{ needs.source-checks.outputs.validated_sha }}");
  requireLine(gates, "      candidate_digest: ${{ needs.candidate.outputs.digest }}");
  requireLine(smoke, "    needs: [validate, integration]");
  for (const block of [validate, integration]) {
    if (/^        if:/mu.test(block)) {
      errors.push("source checks must execute all steps when not reused");
    }
  }
  const condition = /^    if: >-\n((?: {6}.*\n)+)/mu.exec(smoke)?.[1];
  if (condition?.trim().replace(/\s+/gu, " ") !==
    "!cancelled() && github.event_name != 'push' && " +
    "((needs.validate.result == 'success' && needs.integration.result == 'success') || " +
    "(github.event_name == 'release' && inputs.validated_sha == github.sha && " +
    "needs.validate.result == 'skipped' && needs.integration.result == 'skipped'))") {
    errors.push("production-smoke requires both local jobs or a verified release SHA");
  }
  const steps = workflowStepBlocks(smoke);
  const guardedSteps = new Set();
  for (const [command, guard] of [
    ["pnpm audit --prod", "github.event_name == 'release' && inputs.validated_sha == github.sha"],
    ["docker build --build-arg", "github.event_name != 'release' && inputs.candidate_digest == ''"],
    ["node scripts/ci-candidate.mjs load", "github.event_name == 'release' || inputs.candidate_digest != ''"],
    ["node scripts/ci-candidate.mjs confirm", "success() && inputs.candidate_digest != ''"],
  ]) {
    const step = steps.find((item) => executableCommandLines(item, command).length);
    guardedSteps.add(step);
    requireLine(step ?? "", `        if: ${guard}`);
    if (command.includes("ci-candidate.mjs")) {
      requireLine(step ?? "", "          CANDIDATE_DIGEST: ${{ inputs.candidate_digest }}");
    }
  }
  for (const step of steps) {
    const cleanupOrLogs = /^      - name: (?:Scan browser acceptance artifacts|Upload .+ on failure|Capture server logs|Stop smoke containers)$/mu.test(step);
    if (!guardedSteps.has(step) && !cleanupOrLogs && /^        if:/mu.test(step)) {
      errors.push("production acceptance tests cannot be conditional");
    }
  }
  requireLine(steps.at(-1) ?? "", "        run: node scripts/ci-candidate.mjs confirm");
  requireLine(smoke, "      tested_digest: ${{ steps.tested.outputs.digest }}");
  requireLine(ciSource, "        value: ${{ jobs.production-smoke.outputs.tested_digest }}");
  const guard = "node scripts/ci-candidate.mjs require-tested";
  requireWorkflowCommand(errors, services, "service-images", guard);
  const check = workflowStepBlocks(services).find((step) => step.includes(guard)) ?? "";
  requireLine(check, "          TESTED_DIGEST: ${{ needs.gates.outputs.tested_digest }}");
  requireLine(check, "          CANDIDATE_DIGEST: ${{ needs.candidate.outputs.digest }}");
  if (/^ +if:/mu.test(check) || services.indexOf(guard) > services.indexOf("docker/login-action")) {
    errors.push("service-images must verify the tested digest unconditionally before login");
  }
  for (const block of [integration, lookup, gates, services, jobBlock(dockerSource, "publish")]) {
    if (/^    if:|^ +continue-on-error:/mu.test(block)) {
      errors.push("release dependencies must propagate failures");
    }
  }
}

function validateProductionSmokeCollaborationRuntime(errors, ciSource) {
  const productionSmoke = jobBlock(ciSource, "production-smoke");
  const start = productionSmoke.indexOf("--name docmost-collab");
  const commandEnd = productionSmoke.indexOf(
    "apps/server/dist/apps/server/src/collaboration/server/collab-main.js",
    start,
  );
  const collaborationCommand =
    start >= 0 && commandEnd > start
      ? productionSmoke.slice(start, commandEnd)
      : "";
  if (!collaborationCommand.includes("-e PAGE_TEMPLATES_ENABLED=true")) {
    errors.push(
      "production-smoke collaboration runtime must enable page templates with the API runtimes",
    );
  }
  if (
    !collaborationCommand.includes(
      "apps/server/dist/apps/server/src/runtime/process-supervisor.js",
    )
  ) {
    errors.push("production-smoke collaboration runtime must use supervisor");
  }
}

function validateDockerfileDependencyInstall(errors, dockerfileSource) {
  for (const [fragment, message] of [
    ["ARG BUILD_VERSION=dev", "Dockerfile must declare BUILD_VERSION"],
    ["ARG BUILD_REVISION=unknown", "Dockerfile must declare BUILD_REVISION"],
    [
      'org.opencontainers.image.version="${BUILD_VERSION}"',
      "Dockerfile must label the OCI image version",
    ],
    [
      'org.opencontainers.image.revision="${BUILD_REVISION}"',
      "Dockerfile must label the OCI image revision",
    ],
    [
      'CMD ["node", "apps/server/dist/apps/server/src/runtime/process-supervisor.js"]',
      "Dockerfile must start the first-party process supervisor",
    ],
  ]) {
    if (!dockerfileSource.includes(fragment)) errors.push(message);
  }
  const runtimeStart = dockerfileSource.indexOf(
    "FROM build-base AS runtime-dependencies",
  );
  const runtimeEnd = dockerfileSource.indexOf("FROM node-base AS installer");
  const runtimeBlock = dockerfileSource.slice(runtimeStart, runtimeEnd);
  const fetch = runtimeBlock.indexOf("pnpm fetch --prod --frozen-lockfile");
  const offlineInstall = runtimeBlock.indexOf(
    "pnpm install --frozen-lockfile --prod --offline",
  );
  if (
    runtimeStart < 0 ||
    runtimeEnd <= runtimeStart ||
    fetch < 0 ||
    offlineInstall < 0 ||
    fetch > offlineInstall
  ) {
    errors.push(
      "Dockerfile runtime dependencies must be fetched before the offline production install",
    );
  }
}

function validateRagSyncHarness(errors, ragSyncComposeSource) {
  const requiredFragments = [
    [
      "COLLAB_URL: http://127.0.0.1:3201",
      "RAG Sync harness must expose the isolated collaboration URL",
    ],
    [
      "COLLAB_INTERNAL_URL: http://collab:3001",
      "RAG Sync harness must configure the internal collaboration URL",
    ],
    [
      "COLLAB_INTERNAL_SECRET: isolated-rag-audit-collab-secret-at-least-32-characters",
      "RAG Sync harness must configure an isolated collaboration secret",
    ],
    [
      "apps/server/dist/apps/server/src/collaboration/server/collab-main.js",
      "RAG Sync harness must start the dedicated collaboration process",
    ],
    [
      "postgres:18@sha256:64c8b0d31e4ab6ea665e8426ea406a94bf52de3c05b3a4a8bf713704eefa9328",
      "RAG Sync harness must use the supported pinned PostgreSQL runtime",
    ],
    [
      "docmost-audit-storage:/app/data/storage",
      "RAG Sync harness replicas must share persistent attachment storage",
    ],
  ];
  for (const [fragment, message] of requiredFragments) {
    if (!ragSyncComposeSource.includes(fragment)) {
      errors.push(message);
    }
  }
  if (/postgres:18-alpine/u.test(ragSyncComposeSource)) {
    errors.push(
      "RAG Sync harness must not use the unsupported Alpine PostgreSQL runtime",
    );
  }
}

function validateAiAgentHarness(errors, aiAgentComposeSource) {
  const internalCollaborationUrl =
    'COLLAB_INTERNAL_URL: "http://collab:${COLLAB_PORT:-3001}"';
  if (!aiAgentComposeSource.includes(internalCollaborationUrl)) {
    errors.push(
      "AI Agent harness must bind the API internal collaboration URL to the isolated collaboration port",
    );
  }
}

export function validateReleaseGateContract({
  ciSource,
  dockerSource,
  dockerfileSource,
  workflowSources = {},
  packageJson,
  ragSyncComposeSource = "",
  aiAgentComposeSource = "",
}) {
  const errors = [];
  const integration = jobBlock(ciSource, "integration");
  const productionSmoke = jobBlock(ciSource, "production-smoke");
  const gates = jobBlock(dockerSource, "gates");
  const publish = jobBlock(dockerSource, "publish");
  const candidate = jobBlock(dockerSource, "candidate");
  const serviceImages = jobBlock(dockerSource, "service-images");

  if (!/^  workflow_call:\s*$/mu.test(ciSource)) {
    errors.push("ci.yml must expose workflow_call");
  }
  if (!hasNeed(integration, "validate")) {
    errors.push("integration must need validate");
  }
  if (!hasNeed(productionSmoke, "integration")) {
    errors.push("production-smoke must need integration");
  }
  if (!/^    uses:\s*\.\/\.github\/workflows\/ci\.yml\s*$/mu.test(gates)) {
    errors.push("release gates must call ci.yml");
  }
  if (!hasNeed(publish, "gates")) {
    errors.push("publish must need gates");
  }
  if (!hasNeed(publish, "candidate")) {
    errors.push("publish must use the staged candidate");
  }
  if (!hasNeed(serviceImages, "gates") || !hasNeed(publish, "service-images")) {
    errors.push("service images must pass the release gates before promotion");
  }
  requireWorkflowCommand(errors, serviceImages, "service-images", 'bash scripts/service-images/smoke.sh "$service" "$image"');
  if (
    !serviceImages.includes('echo "$service=${reference#*@}" >> "$GITHUB_OUTPUT"') ||
    !publish.split("\n").includes("      POSTGRES_IMAGE: shererpro/docmost@${{ needs.service-images.outputs.postgres }}") ||
    !publish.split("\n").includes("      TYPESENSE_IMAGE: shererpro/docmost@${{ needs.service-images.outputs.typesense }}")
  ) {
    errors.push("publish must reconstruct service image references from digest-only outputs");
  }
  if (/^    if:\s*.*always\(\)/mu.test(publish)) {
    errors.push("publish must not bypass failed gates with always()");
  }
  if (
    !candidate.split("\n").includes("      digest: ${{ steps.image.outputs.digest }}") ||
    !publish.split("\n").includes("      IMAGE: shererpro/docmost@${{ needs.candidate.outputs.digest }}")
  ) {
    errors.push(
      "publish must reconstruct the image reference from the candidate digest",
    );
  }
  for (const command of [
    'manifest_version="$(node -p "require(\'./package.json\').version")"',
    'test "$tag" = "$expected_tag"',
    '--build-arg "BUILD_VERSION=${VERSION}"',
    '--build-arg "BUILD_REVISION=${GITHUB_SHA}"',
    'docker push "$candidate"',
    'echo "digest=${image#*@}" >> "$GITHUB_OUTPUT"',
    'shererpro/docmost:candidate-${VERSION}-${GITHUB_SHA}',
  ]) {
    requireWorkflowCommand(errors, candidate, "candidate", command);
  }
  for (const command of [
    '[[ "$IMAGE" =~ ^shererpro/docmost@sha256:[0-9a-f]{64}$ ]]',
    'docker buildx imagetools create --prefer-index=false --tag "shererpro/docmost:${VERSION}" "$IMAGE"',
    'docker buildx imagetools create --prefer-index=false --tag shererpro/docmost:latest "$IMAGE"',
  ]) {
    requireWorkflowCommand(errors, publish, "publish", command);
  }

  for (const jobName of Object.keys(REQUIRED_JOB_COMMANDS)) {
    requireJobCommands(errors, jobBlock(ciSource, jobName), jobName);
  }
  validateVerificationScripts(errors, packageJson);
  validateWorkflowHygiene(errors, workflowSources);
  validateAiGuideGateMetadata(errors, ciSource);
  validateCiTriggerContract(errors, ciSource);
  validateSourceReuse(errors, ciSource, dockerSource);
  validateProductionSmokeCollaborationRuntime(errors, ciSource);
  validateDockerfileDependencyInstall(errors, dockerfileSource);
  validateRagSyncHarness(errors, ragSyncComposeSource);
  validateAiAgentHarness(errors, aiAgentComposeSource);

  return errors;
}

async function main() {
  const workflowDirectory = ".github/workflows";
  const workflowFiles = (await readdir(workflowDirectory)).filter((file) =>
    /\.ya?ml$/u.test(file),
  );
  const workflowSources = Object.fromEntries(
    await Promise.all(
      workflowFiles.map(async (file) => [
        file,
        await readFile(join(workflowDirectory, file), "utf8"),
      ]),
    ),
  );
  const packageJson = JSON.parse(await readFile("package.json", "utf8"));
  const dockerfileSource = await readFile("Dockerfile", "utf8");
  const ragSyncComposeSource = await readFile(
    "tests/rag-sync/compose.yml",
    "utf8",
  );
  const aiAgentComposeSource = await readFile(
    "apps/client/e2e/ai-agent/docker-compose.audit.yml",
    "utf8",
  );
  const errors = validateReleaseGateContract({
    ciSource: workflowSources["ci.yml"],
    dockerSource: workflowSources["docker.yml"],
    workflowSources,
    packageJson,
    dockerfileSource,
    ragSyncComposeSource,
    aiAgentComposeSource,
  });
  if (errors.length > 0) {
    for (const error of errors) {
      console.error(`Release gate contract violation: ${error}`);
    }
    process.exitCode = 1;
    return;
  }
  console.log(
    `Release gate contract is intact across ${workflowFiles.length} workflows.`,
  );
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  await main();
}
