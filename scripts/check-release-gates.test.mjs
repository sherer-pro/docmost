import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:net";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { validateReleaseGateContract } from "./check-release-gates.mjs";

const [
  ciSource,
  dockerSource,
  ragSource,
  packageSource,
  aiAuditSource,
  aiSupportSource,
  aiProviderSettingsSource,
  aiAgentAuditSource,
  aiAgentSpecSource,
  aiAgentComposeSource,
  migrationSource,
  editorMobileSource,
  aiContextAuditSource,
  dockerfileSource,
  ragSyncComposeSource,
  e2eRequirementsSource,
  syncedBlocksSpecSource,
  aiMockExpectationsSource,
] = await Promise.all([
  readFile(".github/workflows/ci.yml", "utf8"),
  readFile(".github/workflows/docker.yml", "utf8"),
  readFile(".github/workflows/rag-open-webui-compat.yml", "utf8"),
  readFile("package.json", "utf8"),
  readFile("apps/client/e2e/ai/run-ai-audit.mjs", "utf8"),
  readFile("apps/client/e2e/ai/support.ts", "utf8"),
  readFile("apps/client/e2e/ai/specs/provider-settings.spec.ts", "utf8"),
  readFile("apps/client/e2e/ai-agent/run-ai-agent-audit.mjs", "utf8"),
  readFile("apps/client/e2e/ai-agent/specs/agent-mode.audit.spec.ts", "utf8"),
  readFile("apps/client/e2e/ai-agent/docker-compose.audit.yml", "utf8"),
  readFile("apps/server/src/database/migrate.ts", "utf8"),
  readFile("apps/client/e2e/editor/specs/mobile-accessibility.spec.ts", "utf8"),
  readFile("apps/client/e2e/ai-context/run-ai-context-audit.mjs", "utf8"),
  readFile("Dockerfile", "utf8"),
  readFile("tests/rag-sync/compose.yml", "utf8"),
  readFile("apps/client/e2e/requirements.txt", "utf8"),
  readFile("apps/client/e2e/editor/specs/synced-blocks.spec.ts", "utf8"),
  readFile("apps/client/e2e/ai/mockserver-expectations.json", "utf8"),
]);
const packageJson = JSON.parse(packageSource);
const aiMockExpectations = JSON.parse(aiMockExpectationsSource);

function inputs(overrides = {}) {
  const workflows = {
    "ci.yml": overrides.ciSource ?? ciSource,
    "docker.yml": overrides.dockerSource ?? dockerSource,
    "rag-open-webui-compat.yml": overrides.ragSource ?? ragSource,
  };
  return {
    ciSource: workflows["ci.yml"],
    dockerSource: workflows["docker.yml"],
    workflowSources: workflows,
    packageJson: overrides.packageJson ?? packageJson,
    dockerfileSource: overrides.dockerfileSource ?? dockerfileSource,
    ragSyncComposeSource:
      overrides.ragSyncComposeSource ?? ragSyncComposeSource,
    aiAgentComposeSource:
      overrides.aiAgentComposeSource ?? aiAgentComposeSource,
  };
}

test("accepts the checked-in release gate contract", () => {
  assert.deepEqual(validateReleaseGateContract(inputs()), []);
});

test("requires a successful service image smoke before release promotion", () => {
  const dockerSourceWithoutChecks = dockerSource
    .replace("needs: [gates, candidate, service-images]", "needs: [gates, candidate]")
    .replace('bash scripts/service-images/smoke.sh "$service" "$image"', 'echo "built"');
  const errors = validateReleaseGateContract(inputs({ dockerSource: dockerSourceWithoutChecks }));
  assert.ok(errors.some((error) => error.includes("before promotion")));
  assert.ok(errors.some((error) => error.includes("smoke.sh")));
});

test("rejects full service image references in job outputs", () => {
  const dockerSourceWithMaskedOutputs = dockerSource
    .replace('echo "$service=${reference#*@}"', 'echo "$service=$reference"')
    .replace(/shererpro\/docmost@(?=\$\{\{ needs\.service-images\.outputs\.)/gu, "");
  const errors = validateReleaseGateContract(inputs({ dockerSource: dockerSourceWithMaskedOutputs }));
  assert.ok(errors.includes("publish must reconstruct service image references from digest-only outputs"));
});

test("integration keeps the pinned live Typesense contract", () => {
  const image =
    "typesense/typesense:30.2@sha256:610f2d34b1f93d00762869da2c67736775e5798d19a2c8b91b014b8a0cc1e110";
  const errors = validateReleaseGateContract(
    inputs({ ciSource: ciSource.replace(image, "typesense:removed") }),
  );
  assert.ok(errors.includes(`integration must define ${image}`));
});

test("integration provisions ephemeral Typesense storage", () => {
  const storage = "--tmpfs /data";
  const errors = validateReleaseGateContract(
    inputs({ ciSource: ciSource.replace(storage, "--tmpfs /removed") }),
  );
  assert.ok(errors.includes(`integration must define ${storage}`));
});

test("production smoke keeps page templates enabled in collaboration", () => {
  const marker = "--name docmost-collab";
  const start = ciSource.indexOf(marker);
  assert.ok(start >= 0, "collaboration runtime fixture must exist");
  const flag = "-e PAGE_TEMPLATES_ENABLED=true";
  const flagIndex = ciSource.indexOf(flag, start);
  assert.ok(flagIndex > start, "collaboration runtime must contain the flag");
  const mutated = `${ciSource.slice(0, flagIndex)}removed-page-templates-flag${ciSource.slice(flagIndex + flag.length)}`;
  const errors = validateReleaseGateContract(inputs({ ciSource: mutated }));
  assert.ok(
    errors.includes(
      "production-smoke collaboration runtime must enable page templates with the API runtimes",
    ),
  );
});

test("CI keeps memory and supervisor recovery gates mandatory", () => {
  for (const [needle, expectedError] of [
    [
      "node --expose-gc scripts/ci-typesense-memory-soak.mjs",
      "integration must run node --expose-gc scripts/ci-typesense-memory-soak.mjs",
    ],
    [
      "node scripts/ci-runtime-recovery-smoke.mjs",
      "production-smoke must run node scripts/ci-runtime-recovery-smoke.mjs",
    ],
    [
      "apps/server/dist/apps/server/src/runtime/process-supervisor.js",
      "production-smoke must define apps/server/dist/apps/server/src/runtime/process-supervisor.js",
    ],
  ]) {
    const mutated = ciSource.replace(needle, "removed-runtime-gate");
    assert.notEqual(mutated, ciSource, `fixture must contain ${needle}`);
    const errors = validateReleaseGateContract(inputs({ ciSource: mutated }));
    assert.ok(errors.includes(expectedError));
  }
});

test("shared E2E requirements include the Markdown parser", () => {
  assert.match(e2eRequirementsSource, /^markdown-it-py==4\.2\.0$/mu);
});

for (const upload of [
  "name: editor-acceptance-artifacts",
  "name: ai-context-acceptance-artifacts",
]) {
  test(`production smoke keeps evidence behind ${upload}`, () => {
    assert.ok(ciSource.includes(upload), "artifact upload fixture must exist");
    const errors = validateReleaseGateContract(
      inputs({ ciSource: ciSource.replace(upload, "name: removed-upload") }),
    );
    assert.ok(errors.includes(`production-smoke must define ${upload}`));
  });
}

test("synced block unsync invariant waits for source persistence to settle", () => {
  assert.match(
    syncedBlocksSpecSource,
    /source content to stop changing before the unsync invariant/u,
  );
});

test("CI validates main between releases", () => {
  const trigger = /^\s{2}push:\s*\r?\n\s{4}branches:.*(?:\r?\n|$)/mu;
  assert.match(ciSource, trigger);
  const errors = validateReleaseGateContract(
    inputs({ ciSource: ciSource.replace(trigger, "") }),
  );
  assert.ok(
    errors.includes(
      "ci.yml must run on push so main is validated between releases",
    ),
  );
});

test("CI push trigger stays bound to main", () => {
  const errors = validateReleaseGateContract(
    inputs({
      ciSource: ciSource.replace(
        /^(\s{4}branches:).*$/mu,
        "$1 [release-please]",
      ),
    }),
  );
  assert.ok(errors.includes("ci.yml push trigger must target the main branch"));
});

test("Open WebUI compatibility installs workspace dependencies", () => {
  const command = "pnpm install --frozen-lockfile";
  assert.ok(ragSource.includes(command), "compatibility job must install deps");
  const errors = validateReleaseGateContract(
    inputs({ ragSource: ragSource.replace(command, "node --version") }),
  );
  assert.ok(errors.includes(`compatibility must run ${command}`));
});

test("RAG Sync harness keeps collaboration and PostgreSQL runtime prerequisites", () => {
  for (const [needle, expectedError] of [
    [
      "COLLAB_INTERNAL_URL: http://collab:3001",
      "RAG Sync harness must configure the internal collaboration URL",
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
  ]) {
    const mutated = ragSyncComposeSource.replace(needle, "removed");
    assert.notEqual(
      mutated,
      ragSyncComposeSource,
      `fixture must contain ${needle}`,
    );
    const errors = validateReleaseGateContract(
      inputs({ ragSyncComposeSource: mutated }),
    );
    assert.ok(errors.includes(expectedError));
  }

  const alpine = ragSyncComposeSource.replace(
    "postgres:18@sha256:64c8b0d31e4ab6ea665e8426ea406a94bf52de3c05b3a4a8bf713704eefa9328",
    "postgres:18-alpine@sha256:64c8b0d31e4ab6ea665e8426ea406a94bf52de3c05b3a4a8bf713704eefa9328",
  );
  assert.ok(
    validateReleaseGateContract(
      inputs({ ragSyncComposeSource: alpine }),
    ).includes(
      "RAG Sync harness must not use the unsupported Alpine PostgreSQL runtime",
    ),
  );
});

test("AI documentation gate keeps full history and base/head revisions", () => {
  for (const [needle, expectedError] of [
    [
      "          fetch-depth: 0",
      "validate checkout must use fetch-depth: 0 for AI guide diff checks",
    ],
    [
      "&& github.event.before) ||",
      "AI documentation gate must receive AI_GUIDE_BASE_SHA",
    ],
    [
      "&& github.event.after) ||",
      "AI documentation gate must receive AI_GUIDE_HEAD_SHA",
    ],
    [
      "          AI_GUIDE_BASE_SHA:",
      "AI documentation gate must receive AI_GUIDE_BASE_SHA",
    ],
    [
      "          AI_GUIDE_HEAD_SHA:",
      "AI documentation gate must receive AI_GUIDE_HEAD_SHA",
    ],
  ]) {
    const mutated = ciSource.replace(
      needle,
      `          REMOVED_${needle.trim()}`,
    );
    assert.notEqual(mutated, ciSource, `fixture must contain ${needle}`);
    const errors = validateReleaseGateContract(inputs({ ciSource: mutated }));
    assert.ok(errors.includes(expectedError));
  }
});

test("AI browser acceptance isolates and restores the admin panel preference", () => {
  const snapshot = aiAuditSource.indexOf("originalAdminAiPanelOpen = Boolean(");
  const normalize = aiAuditSource.indexOf("data: { aiPanelOpen: false }");
  const run = aiAuditSource.indexOf("exitCode = await runPlaywright()");
  const restore = aiAuditSource.indexOf(
    "data: { aiPanelOpen: originalAdminAiPanelOpen }",
  );

  assert.ok(snapshot >= 0, "AI panel preference must be captured");
  assert.ok(normalize > snapshot, "AI panel must be closed before the audit");
  assert.ok(run > normalize, "Playwright must run after panel normalization");
  assert.ok(
    restore > run,
    "AI panel preference must be restored after the audit",
  );
  assert.match(
    aiSupportSource,
    /data: \{ locale, aiPanelOpen: false \}/u,
    "each browser case must start with the shared admin panel closed",
  );
});

test("AI browser API setup binds the transport host to the CSRF origin", () => {
  assert.match(aiAuditSource, /const apiHost = new URL\(apiOrigin\)\.host/u);
  assert.equal(
    aiAuditSource.match(/Host: apiHost,/gu)?.length,
    2,
    "admin and invited-member setup must use the trusted API host",
  );
});

test("AI browser acceptance provisions deterministic space retrieval", () => {
  const retrievalUrl = aiAuditSource.indexOf(
    "const retrievalUrl = `${new URL(providerBaseUrl).origin}/retrieval`;",
  );
  const configureRetrieval = aiAuditSource.search(
    /retrieval: \{\s*adapter: "http-json-v1",\s*url: retrievalUrl,\s*\}/u,
  );
  const run = aiAuditSource.indexOf("exitCode = await runPlaywright()");
  const retrievalExpectation = aiMockExpectations.find(
    (expectation) =>
      expectation.httpRequest?.method === "POST" &&
      expectation.httpRequest?.path === "/retrieval",
  );

  assert.ok(retrievalUrl >= 0, "retrieval URL must follow the provider origin");
  assert.ok(
    configureRetrieval > retrievalUrl,
    "the audit space must enable http-json-v1 retrieval",
  );
  assert.ok(
    run > configureRetrieval,
    "retrieval must be configured before the responsive browser matrix",
  );
  assert.ok(retrievalExpectation, "missing deterministic retrieval response");
  assert.equal(retrievalExpectation.httpResponse.statusCode, 200);
  assert.deepEqual(JSON.parse(retrievalExpectation.httpResponse.body), {
    items: [],
  });
});

test("AI browser acceptance opens the off-screen assistant before use", () => {
  assert.match(aiSupportSource, /openButton\.or\(composer\)\.first\(\)/u);
  assert.match(aiSupportSource, /if \(asideIsOpen\) \{/u);
  assert.ok(
    aiSupportSource.indexOf("if (asideIsOpen) {") <
      aiSupportSource.indexOf("if (composerInViewport) return"),
    "the logical panel state must be checked before transition geometry",
  );
  assert.match(aiSupportSource, /if \(composerInViewport\) return/u);
  assert.match(
    aiSupportSource,
    /not\.toHaveAttribute\("aria-hidden", "true"\)/u,
  );
  assert.match(aiSupportSource, /expect\(composer\)\.toBeInViewport\(\)/u);
});

test("editor mobile acceptance isolates the shared assistant state", () => {
  assert.equal(
    editorMobileSource.match(/aiPanelOpen: false,/gu)?.length,
    2,
    "each mobile scenario must start with the assistant closed",
  );
  assert.equal(
    editorMobileSource.match(/aiPanelOpen: original\.aiPanelOpen \?\? false,/gu)
      ?.length,
    2,
    "each mobile scenario must restore the original assistant state",
  );
});

test("AI provider acceptance follows the configured mock origin", () => {
  assert.match(
    aiProviderSettingsSource,
    /process\.env\.DOCMOST_AI_PROVIDER_BASE_URL/u,
  );
  assert.doesNotMatch(
    aiProviderSettingsSource,
    /toHaveValue\(\/host\\\.docker\\\.internal:1080\//u,
  );
});

test("AI provider mock completes the required tool-call capability probe", () => {
  const probe = aiMockExpectations.find(
    (expectation) =>
      expectation.httpRequest?.body?.json?.tools?.[0]?.function?.name ===
      "capabilityProbe",
  );
  const genericNonStreaming = aiMockExpectations.find((expectation) =>
    expectation.httpRequest?.body?.regex?.includes("stream"),
  );

  assert.ok(probe, "missing capabilityProbe expectation");
  assert.ok(genericNonStreaming, "missing generic non-streaming expectation");
  assert.equal(probe.httpRequest.method, "POST");
  assert.equal(probe.httpRequest.path, "/v1/chat/completions");
  assert.equal(probe.httpRequest.body.type, "JSON");
  assert.equal(probe.httpRequest.body.matchType, "ONLY_MATCHING_FIELDS");
  assert.equal(probe.httpRequest.body.json.stream, false);
  assert.equal(probe.httpRequest.body.json.tool_choice, "required");
  assert.equal(probe.httpRequest.body.json.tools.length, 1);
  assert.equal(
    probe.httpRequest.body.json.tools?.[0]?.function?.name,
    "capabilityProbe",
  );
  assert.ok(
    probe.priority > genericNonStreaming.priority,
    "capabilityProbe must win over the generic non-streaming response",
  );

  const response = JSON.parse(probe.httpResponse.body);
  assert.equal(response.choices?.[0]?.message?.tool_calls?.length, 1);
  const call = response.choices?.[0]?.message?.tool_calls?.[0];
  assert.equal(response.choices?.[0]?.finish_reason, "tool_calls");
  assert.equal(call?.function?.name, "capabilityProbe");
  assert.deepEqual(JSON.parse(call.function.arguments), { value: "ok" });
});

test(
  "AI profile mock supports one required tool and preserves named choice",
  { timeout: 10000 },
  async (t) => {
    const reservation = createServer();
    await new Promise((resolve, reject) => {
      reservation.once("error", reject);
      reservation.listen(0, "127.0.0.1", resolve);
    });
    const port = reservation.address().port;
    await new Promise((resolve) => reservation.close(resolve));
    const env = Object.fromEntries(
      ["SystemRoot", "WINDIR", "PATH", "Path", "TEMP", "TMP", "USERPROFILE"]
        .filter((key) => process.env[key])
        .map((key) => [key, process.env[key]]),
    );
    const child = spawn(
      process.execPath,
      [
        fileURLToPath(
          new URL("./ci-ai-profile-openai-mock.mjs", import.meta.url),
        ),
      ],
      {
        env: {
          ...env,
          AI_PROFILE_MOCK_HOST: "127.0.0.1",
          AI_PROFILE_MOCK_PORT: String(port),
        },
        windowsHide: true,
        stdio: ["ignore", "pipe", "pipe"],
      },
    );
    const closed = once(child, "exit");
    let output = "";
    child.stdout.on("data", (chunk) => {
      output = (output + chunk).slice(-2000);
    });
    child.stderr.on("data", (chunk) => {
      output = (output + chunk).slice(-2000);
    });
    t.after(async () => {
      if (child.exitCode === null && child.signalCode === null) child.kill();
      await closed;
    });
    const deadline = Date.now() + 5000;
    while (
      !output.includes(`listening on 127.0.0.1:${port}`) &&
      Date.now() < deadline &&
      child.exitCode === null
    )
      await new Promise((resolve) => setTimeout(resolve, 25));
    assert.ok(output.includes(`listening on 127.0.0.1:${port}`), output);
    const tool = {
      type: "function",
      function: {
        name: "capabilityProbe",
        parameters: {
          type: "object",
          properties: { value: { type: "string", enum: ["ok"] } },
        },
      },
    };
    const invoke = async (tool_choice, tools = [tool]) => {
      const response = await fetch(
        `http://127.0.0.1:${port}/v1/chat/completions`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            model: "fixture-model",
            stream: false,
            messages: [],
            tool_choice,
            tools,
          }),
        },
      );
      assert.equal(response.status, 200);
      return response.json();
    };
    for (const choice of [
      "required",
      { type: "function", function: { name: "capabilityProbe" } },
    ]) {
      const response = await invoke(choice);
      const calls = response.choices[0].message.tool_calls;
      assert.equal(calls.length, 1);
      assert.equal(calls[0].function.name, "capabilityProbe");
      assert.deepEqual(JSON.parse(calls[0].function.arguments), {
        value: "ok",
      });
    }
    for (const response of [
      await invoke("none"),
      await invoke("required", [tool, tool]),
    ])
      assert.equal(response.choices[0].message.tool_calls?.length ?? 0, 0);
  },
);

test("AI context acceptance finds its member beyond the first page", () => {
  assert.match(
    aiContextAuditSource,
    /workspace\/members\?limit=100&query=\$\{encodeURIComponent\(email\)\}/u,
  );
  assert.match(
    aiContextAuditSource,
    /await api\(admin, "DELETE", `\/api\/spaces\/\$\{space\.id\}`\)/u,
  );
  assert.match(aiContextAuditSource, /state\.retained = false/u);
  assert.match(
    aiContextAuditSource,
    /state\.deletedAt = new Date\(\)\.toISOString\(\)/u,
  );
});

test("AI Agent acceptance supplies isolated file-backed Compose secrets", () => {
  assert.match(
    aiAgentAuditSource,
    /DATABASE_URL: databaseUrl,[\s\S]*REDIS_URL: redisUrl,/u,
  );
  assert.match(
    aiAgentAuditSource,
    /COLLAB_INTERNAL_SECRET: collabInternalSecret,/u,
  );
  assert.match(
    aiAgentComposeSource,
    /COLLAB_INTERNAL_URL: "http:\/\/collab:\$\{COLLAB_PORT:-3001\}"/u,
  );
  assert.match(
    aiAgentAuditSource,
    /\["collab-internal-secret", collabInternalSecret\]/u,
  );
  assert.match(aiAgentAuditSource, /@toxiproxy:15432\/docmost/u);
  assert.match(
    aiAgentAuditSource,
    /composeArgs\("up", "-d", "docmost", "collab"\)/u,
  );
  assert.match(aiAgentAuditSource, /"isolated collaboration server"/u);
  assert.match(aiAgentAuditSource, /DOCMOST_AI_AGENT_COLLAB_PORT/u);
  assert.match(
    aiAgentSpecSource,
    /memberEditor\.fill\(`STALE_\$\{runId\} concurrent-writer-change`\)/u,
  );
  assert.match(aiAgentSpecSource, /concurrent writer change to persist/u);
  assert.match(
    aiAgentAuditSource,
    /createRequire\(import\.meta\.url\)\.resolve\("@playwright\/test\/cli"\)/u,
  );
  assert.doesNotMatch(
    aiAgentAuditSource,
    /shell:\s*process\.platform\s*===\s*"win32"/u,
  );
  assert.match(
    aiAgentAuditSource,
    /process\.env\.DOCMOST_AI_AGENT_AUDIT_ROOT/u,
  );
  assert.doesNotMatch(aiAgentComposeSource, /^\s+DATABASE_URL:/mu);
  assert.doesNotMatch(aiAgentComposeSource, /^\s+REDIS_URL:/mu);
});

test("AI Agent harness binds its internal collaboration URL to the isolated port", () => {
  const required = 'COLLAB_INTERNAL_URL: "http://collab:${COLLAB_PORT:-3001}"';
  const mutated = aiAgentComposeSource.replace(required, "removed");
  assert.notEqual(mutated, aiAgentComposeSource);
  const errors = validateReleaseGateContract(
    inputs({ aiAgentComposeSource: mutated }),
  );
  assert.ok(
    errors.includes(
      "AI Agent harness must bind the API internal collaboration URL to the isolated collaboration port",
    ),
  );
});

test("production migrations resolve file-backed secrets before connecting", () => {
  const resolve = migrationSource.indexOf(
    "resolveEnvironmentFileSecrets(process.env)",
  );
  const connect = migrationSource.indexOf(
    "normalizePostgresUrl(process.env.DATABASE_URL)",
  );
  assert.ok(resolve >= 0, "migration CLI must resolve Compose file secrets");
  assert.ok(connect > resolve, "migration CLI must resolve secrets before use");
  assert.match(migrationSource, /if \(fileSecretErrors\.length > 0\)/u);
});

test("production runtime dependencies populate their own offline cache", () => {
  const command = "pnpm fetch --prod --frozen-lockfile";
  assert.ok(
    dockerfileSource.includes(command),
    "Dockerfile fixture must fetch",
  );
  const errors = validateReleaseGateContract(
    inputs({
      dockerfileSource: dockerfileSource.replace(command, "removed-fetch"),
    }),
  );
  assert.ok(
    errors.includes(
      "Dockerfile runtime dependencies must be fetched before the offline production install",
    ),
  );
});

for (const [fragment, expectedError] of [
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
]) {
  test(`rejects a Dockerfile without ${fragment}`, () => {
    const errors = validateReleaseGateContract(
      inputs({
        dockerfileSource: dockerfileSource.replace(fragment, "removed"),
      }),
    );
    assert.ok(errors.includes(expectedError));
  });
}

const workflowMutations = [
  ["source lookup", "dockerSource", "node scripts/ci-source-checks.mjs"],
  ["verified push SHA", "dockerSource", "validated_sha: ${{ needs.source-checks.outputs.validated_sha }}"],
  ["candidate input", "dockerSource", "candidate_digest: ${{ needs.candidate.outputs.digest }}"],
  ["successful image evidence", "ciSource", "tested_digest: ${{ steps.tested.outputs.digest }}"],
  ["image evidence output", "ciSource", "value: ${{ jobs.production-smoke.outputs.tested_digest }}"],
  ["candidate pull", "ciSource", "node scripts/ci-candidate.mjs load"],
  ["candidate confirmation", "ciSource", "node scripts/ci-candidate.mjs confirm"],
  ["service acceptance guard", "dockerSource", "node scripts/ci-candidate.mjs require-tested"],
  ["tested image reference", "dockerSource", "TESTED_DIGEST: ${{ needs.gates.outputs.tested_digest }}"],
  ["community boundary", "ciSource", "pnpm check:no-ee"],
  ["community boundary tests", "ciSource", "pnpm test:no-ee"],
  ["architecture contract", "ciSource", "pnpm check:architecture"],
  ["release version contract", "ciSource", "pnpm check:release-version"],
  ["release gate self-check", "ciSource", "pnpm check:release-gates"],
  ["build", "ciSource", "pnpm build"],
  ["server editor package", "ciSource", "pnpm test:editor-ext:server"],
  ["client bundle budget", "ciSource", "pnpm check:client-bundle"],
  ["route inventory", "ciSource", "pnpm routes:inventory:check"],
  ["RAG docs", "ciSource", "pnpm check:rag-docs"],
  ["AI docs", "ciSource", "pnpm check:ai-docs"],
  [
    "release source contracts",
    "ciSource",
    "pnpm check:release-source-contracts",
  ],
  ["text contracts", "ciSource", "pnpm test:text-contracts"],
  ["environment", "ciSource", "pnpm check:env"],
  ["product telemetry removal", "ciSource", "pnpm check:telemetry"],
  ["maintenance audit", "ciSource", "pnpm check:maintenance-audit"],
  ["lint", "ciSource", "pnpm lint"],
  ["client unit", "ciSource", "pnpm --filter ./apps/client test"],
  ["server unit", "ciSource", "pnpm --filter ./apps/server test"],
  ["RAG Sync contract", "ciSource", "pnpm test:rag-sync:contract"],
  ["security", "ciSource", "pnpm test:security"],
  ["comment language", "ciSource", "pnpm check:comments:en"],
  ["audit exceptions", "ciSource", "pnpm check:audit-exceptions"],
  [
    "production dependency audit",
    "ciSource",
    "pnpm audit --prod --audit-level high",
  ],
  ["integration build", "ciSource", "pnpm server:build"],
  [
    "empty database migrations",
    "ciSource",
    "pnpm --filter ./apps/server migration:latest",
  ],
  ["server integration", "ciSource", "pnpm --filter ./apps/server test:e2e"],
  [
    "production image build",
    "ciSource",
    'docker build --build-arg PNPM_OFFLINE=0 --build-arg "BUILD_VERSION=${build_version}" --build-arg "BUILD_REVISION=${GITHUB_SHA}" -t docmost:ci .',
  ],
  [
    "compiled production smoke",
    "ciSource",
    "node scripts/ci-production-smoke.mjs",
  ],
  [
    "shared E2E Python dependency install",
    "ciSource",
    "python -m pip install -r apps/client/e2e/requirements.txt",
  ],
  [
    "shared E2E Python dependency cache",
    "ciSource",
    "cache-dependency-path: apps/client/e2e/requirements.txt",
  ],
  [
    "Docmost export artifact verifier unit tests",
    "ciSource",
    "python -m unittest apps/client/e2e/editor/test_verify_export_artifacts.py",
  ],
  ["editor browser", "ciSource", "pnpm test:editor:e2e"],
  ["PWA browser", "ciSource", "pnpm test:pwa:e2e"],
  ["database focus browser", "ciSource", "pnpm test:database-focus:e2e"],
  [
    "production Draw.io runtime",
    "ciSource",
    "-e DRAWIO_URL=https://embed.diagrams.net",
  ],
  [
    "local Draw.io browser shim",
    "ciSource",
    "DOCMOST_DRAWIO_AUDIT_URL: https://embed.diagrams.net",
  ],
  ["AI browser", "ciSource", "pnpm test:ai:e2e"],
  ["AI context browser", "ciSource", "pnpm test:ai-context:e2e"],
  [
    "RAG resume",
    "ciSource",
    "node scripts/ci-embedded-rag-sync-smoke.mjs resume",
  ],
  [
    "artifact scan",
    "ciSource",
    "node scripts/scan-ci-artifacts.mjs ci-artifacts",
  ],
  [
    "sanitized artifact marker",
    "ciSource",
    "if: failure() && hashFiles('ci-artifacts/.sanitized') != ''",
  ],
  [
    "release manifest version lookup",
    "dockerSource",
    'manifest_version="$(node -p "require(\'./package.json\').version")"',
  ],
  [
    "release tag and manifest equality",
    "dockerSource",
    'test "$tag" = "$expected_tag"',
  ],
  [
    "release image build",
    "dockerSource",
    '--build-arg "BUILD_VERSION=${VERSION}"',
  ],
  [
    "release image revision",
    "dockerSource",
    '--build-arg "BUILD_REVISION=${GITHUB_SHA}"',
  ],
  [
    "candidate digest without the registry account name",
    "dockerSource",
    'echo "digest=${image#*@}" >> "$GITHUB_OUTPUT"',
  ],
  [
    "candidate job digest output",
    "dockerSource",
    'digest: ${{ steps.image.outputs.digest }}',
  ],
  [
    "verified image reference from the candidate digest",
    "dockerSource",
    'IMAGE: shererpro/docmost@${{ needs.candidate.outputs.digest }}',
  ],
  [
    "versioned image publish",
    "dockerSource",
    'docker buildx imagetools create --prefer-index=false --tag "shererpro/docmost:${VERSION}" "$IMAGE"',
  ],
  [
    "latest image publish",
    "dockerSource",
    'docker buildx imagetools create --prefer-index=false --tag shererpro/docmost:latest "$IMAGE"',
  ],
  [
    "Open WebUI artifact sanitizer",
    "ragSource",
    "node scripts/sanitize-ci-log-stream.mjs",
  ],
  [
    "Open WebUI artifact scan",
    "ragSource",
    "node scripts/scan-ci-artifacts.mjs output/audit",
  ],
  [
    "Open WebUI sanitized artifact marker",
    "ragSource",
    "if: failure() && hashFiles('output/audit/.sanitized') != ''",
  ],
];

for (const [name, sourceName, command] of workflowMutations) {
  test(`rejects removal of the ${name} gate`, () => {
    const source = { ciSource, dockerSource, ragSource }[sourceName];
    assert.ok(source.includes(command), `${command} fixture must exist`);
    const mutated = source.replace(
      command,
      `removed-${name.replaceAll(" ", "-")}`,
    );
    const errors = validateReleaseGateContract(
      inputs({ [sourceName]: mutated }),
    );
    assert.ok(errors.length > 0);
  });
}

test("rejects shortcuts that could bypass source, image or publication checks", () => {
  for (const [source, needle, replacement] of [
    ["ciSource", "inputs.validated_sha != github.sha", "false"],
    ["ciSource", "needs.integration.result == 'success'", "true"],
    ["ciSource", "run: pnpm test:editor:e2e", "if: github.event_name != 'release'\n        run: pnpm test:editor:e2e"],
    ["ciSource", "github.event_name != 'push'", "github.event_name == 'pull_request'"],
    ["ciSource", "success() && inputs.candidate_digest", "always() && inputs.candidate_digest"],
    ["ciSource", "if: github.event_name == 'release' && inputs.validated_sha", "if: false && inputs.validated_sha"],
    ["dockerSource", "needs: [candidate, source-checks]", "needs: candidate"],
    ["dockerSource", "needs: [gates, candidate]", "needs: [gates, candidate]\n    if: always()"],
    ["dockerSource", "run: node scripts/ci-candidate.mjs require-tested", "if: false\n        run: node scripts/ci-candidate.mjs require-tested"],
  ]) {
    const original = { ciSource, dockerSource }[source];
    const edited = original.replace(needle, replacement);
    assert.notEqual(edited, original, needle);
    assert.ok(validateReleaseGateContract(inputs({ [source]: edited })).length, needle);
  }
});

test("rejects a failed-smoke publish bypass", () => {
  const errors = validateReleaseGateContract(
    inputs({
      ciSource: ciSource.replace(
        "    needs: [validate, integration]",
        "    needs: validate",
      ),
      dockerSource: dockerSource.replace(
        "    needs: [gates, candidate, service-images]",
        "    needs: [validate, candidate, service-images]\n    if: always()",
      ),
    }),
  );

  assert.ok(errors.includes("production-smoke must need integration"));
  assert.ok(errors.includes("publish must need gates"));
  assert.ok(
    errors.includes("publish must not bypass failed gates with always()"),
  );
});

test("rejects a floating third-party action reference", () => {
  const mutated = ragSource.replace(
    /actions\/checkout@[0-9a-f]{40}/u,
    "actions/checkout@v4",
  );
  const errors = validateReleaseGateContract(inputs({ ragSource: mutated }));
  assert.ok(errors.some((error) => error.includes("immutable 40-character")));
});

test("rejects a required command that exists only in a comment", () => {
  const mutated = ciSource.replace(
    "        run: pnpm test:security",
    "        # run: pnpm test:security",
  );
  assert.notEqual(mutated, ciSource, "security command fixture must exist");
  const errors = validateReleaseGateContract(inputs({ ciSource: mutated }));
  assert.ok(errors.includes("validate must run pnpm test:security"));
});

test("rejects a required workflow command with fail-open handling", () => {
  const mutated = ciSource.replace(
    "        run: pnpm test:security",
    "        run: pnpm test:security || true",
  );
  assert.notEqual(mutated, ciSource, "security command fixture must exist");
  const errors = validateReleaseGateContract(inputs({ ciSource: mutated }));
  assert.ok(
    errors.includes("validate must not mask failures from pnpm test:security"),
  );
});

test("rejects a required workflow command in a disabled step", () => {
  const mutated = ciSource.replace(
    /      - name: Security regression tests\r?\n        run: pnpm test:security/u,
    "      - name: Security regression tests\n        if: false\n        run: pnpm test:security",
  );
  assert.notEqual(mutated, ciSource, "security step fixture must exist");
  const errors = validateReleaseGateContract(inputs({ ciSource: mutated }));
  assert.ok(errors.includes("validate must run pnpm test:security"));
});

test("rejects fail-open command chaining in root verification scripts", () => {
  const mutatedPackage = structuredClone(packageJson);
  mutatedPackage.scripts["verify:quick"] = mutatedPackage.scripts[
    "verify:quick"
  ].replace(
    "&& corepack pnpm run test:security",
    "|| corepack pnpm run test:security",
  );
  const errors = validateReleaseGateContract(
    inputs({ packageJson: mutatedPackage }),
  );
  assert.ok(errors.includes("verify:quick must include run test:security"));
});

test("rejects test:security without the hostile external MCP contract", () => {
  const mutatedPackage = structuredClone(packageJson);
  mutatedPackage.scripts["test:security"] = mutatedPackage.scripts[
    "test:security"
  ].replace(
    "node --test apps/server/test/fixtures/ai-external-mcp-hostile-server.test.mjs",
    "removed-hostile-external-mcp-contract",
  );
  const errors = validateReleaseGateContract(
    inputs({ packageJson: mutatedPackage }),
  );
  assert.ok(
    errors.includes(
      "test:security must include node --test apps/server/test/fixtures/ai-external-mcp-hostile-server.test.mjs",
    ),
  );
});

test("rejects security verification without real dependency acceptance", () => {
  const mutatedPackage = structuredClone(packageJson);
  mutatedPackage.scripts["test:security"] = mutatedPackage.scripts[
    "test:security"
  ].replace(
    "corepack pnpm run test:security:dependencies",
    "removed-dependency-acceptance",
  );
  const errors = validateReleaseGateContract(
    inputs({ packageJson: mutatedPackage }),
  );
  assert.ok(
    errors.includes(
      "test:security must include corepack pnpm run test:security:dependencies",
    ),
  );
});

test("rejects dependency acceptance without the real runtime fixture", () => {
  const mutatedPackage = structuredClone(packageJson);
  mutatedPackage.scripts["test:security:dependencies"] =
    "node --test unrelated-fixture.mjs";
  const errors = validateReleaseGateContract(
    inputs({ packageJson: mutatedPackage }),
  );
  assert.ok(
    errors.includes(
      "test:security:dependencies must include node --import tsx --test --test-timeout=15000 scripts/security-dependencies.test.mjs",
    ),
  );
});

test("rejects security verification without the AI harness safeguards", () => {
  const mutatedPackage = structuredClone(packageJson);
  mutatedPackage.scripts["test:security"] = mutatedPackage.scripts[
    "test:security"
  ].replace("corepack pnpm run test:security:ai-harness", "removed-ai-harness");
  assert.ok(
    validateReleaseGateContract(inputs({ packageJson: mutatedPackage })).includes(
      "test:security must include corepack pnpm run test:security:ai-harness",
    ),
  );
});

for (const fixture of [
  "scripts/ai-application-log-scan.test.mjs",
  "apps/server/test/ai-quality-cloud-gateway.test.mjs",
  "apps/server/test/ai-quality-provider-proxy.test.mjs",
  "apps/server/test/ai-quality-transmission.test.mjs",
  "apps/server/test/reproject-ai-rag-transmission.test.mjs",
  "scripts/generate-rag-quality-corpus.test.mjs",
  "scripts/rag-quality-benchmark.test.mjs",
]) {
  test(`rejects AI harness security verification without ${fixture}`, () => {
    const mutatedPackage = structuredClone(packageJson);
    mutatedPackage.scripts["test:security:ai-harness"] = mutatedPackage.scripts[
      "test:security:ai-harness"
    ].replace(fixture, "removed-fixture.mjs");
    assert.ok(
      validateReleaseGateContract(inputs({ packageJson: mutatedPackage })).includes(
        `test:security:ai-harness must include ${fixture}`,
      ),
    );
  });
}

test("rejects a release source gate without its contract tests", () => {
  const mutatedPackage = structuredClone(packageJson);
  mutatedPackage.scripts["check:release-source-contracts"] =
    mutatedPackage.scripts["check:release-source-contracts"].replace(
      "node --test scripts/check-release-source-contracts.test.mjs",
      "removed-release-source-contract-tests",
    );
  const errors = validateReleaseGateContract(
    inputs({ packageJson: mutatedPackage }),
  );
  assert.ok(
    errors.includes(
      "check:release-source-contracts must include node --test scripts/check-release-source-contracts.test.mjs",
    ),
  );
});

for (const [scriptName, command] of [
  ["verify:quick", "run check:release-version"],
  ["verify:quick", "run check:telemetry"],
  ["verify:quick", "run test:security"],
  ["verify:full", "run check:release-version"],
  ["verify:full", "run check:telemetry"],
  ["verify:full", "run check:maintenance-audit"],
  ["verify:full", "run build"],
  ["verify:full", "run test:editor-ext:server"],
  ["verify:full", "run check:client-bundle"],
  ["verify:release", "run routes:inventory:check"],
  ["verify:release", "run check:release-source-contracts"],
  ["verify:release", "run test:pwa:e2e"],
  ["verify:release", "run test:database-focus:e2e"],
  ["verify:release", "run test:ai:e2e"],
  ["verify:release", "run test:ai-agent:e2e"],
]) {
  test(`rejects ${scriptName} without ${command}`, () => {
    const mutatedPackage = structuredClone(packageJson);
    mutatedPackage.scripts[scriptName] = mutatedPackage.scripts[
      scriptName
    ].replace(command, "removed-command");
    const errors = validateReleaseGateContract(
      inputs({ packageJson: mutatedPackage }),
    );
    assert.ok(
      errors.some((error) => error.includes(`${scriptName} must include`)),
    );
  });
}

for (const command of [
  "node apps/client/e2e/database/run.mjs",
  "--browser=all",
  "database title",
  "pending cell focus",
]) {
  test(`rejects database focus verification without ${command}`, () => {
    const mutatedPackage = structuredClone(packageJson);
    mutatedPackage.scripts["test:database-focus:e2e"] = mutatedPackage.scripts[
      "test:database-focus:e2e"
    ].replace(command, "removed-focus-regression");
    const errors = validateReleaseGateContract(
      inputs({ packageJson: mutatedPackage }),
    );
    assert.ok(
      errors.includes(`test:database-focus:e2e must include ${command}`),
    );
  });
}
