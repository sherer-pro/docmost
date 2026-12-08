import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdir, readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "vite";

const client = fileURLToPath(new URL("../../", import.meta.url));
let prepared;

async function fixture(output) {
  const dist = path.join(output, "browser-privacy");
  await mkdir(dist, { recursive: true });
  await build({
    configFile: false,
    root: dist,
    envDir: dist,
    envPrefix: "DOCMOST_TEST_PUBLIC_",
    logLevel: "silent",
    define: { "process.env.NODE_ENV": JSON.stringify("production") },
    resolve: { alias: { "@": path.join(client, "src") } },
    plugins: [
      {
        name: "privacy-fixture-ui",
        enforce: "pre",
        resolveId(id) {
          if (
            id === "@mantine/notifications" ||
            id.endsWith("/i18n.ts") ||
            id.endsWith("/lib/config.ts")
          )
            return "\0privacy-ui";
        },
        load(id) {
          if (id === "\0privacy-ui")
            return "export const notifications = { show() {} }; export const isCloud = () => false; export default { t: x => x };";
        },
      },
    ],
    build: {
      write: true,
      outDir: dist,
      emptyOutDir: false,
      rollupOptions: { output: { inlineDynamicImports: true } },
      lib: {
        entry: fileURLToPath(
          new URL("./browser-privacy-fixture.ts", import.meta.url),
        ),
        formats: ["es"],
        fileName: () => "fixture.js",
      },
    },
  });
  return readFile(path.join(dist, "fixture.js"));
}

export async function verifyBrowserPrivacy(browser, browserName, output) {
  const js = await (prepared ??= fixture(output));
  const sw = await readFile(path.join(client, "public/sw.js"));
  let privateResource = false,
    revoked = false,
    shareClosed = false,
    unavailable = false;
  let held, started;
  const waiting = new Promise((resolve) => {
    started = resolve;
  });
  let probes = 0;
  const fixtureHtml =
    '<!doctype html><title>Fixture</title><script type="module" src="/fixture.js"></script>';
  const publicShell = new Set([
    "/offline.html",
    "/offline.js",
    "/icons/favicon-16x16.png",
    "/icons/favicon-32x32.png",
    "/icons/app-icon-192x192.png",
    "/icons/app-icon-512x512.png",
  ]);
  const server = createServer(async (req, res) => {
    const pathname = new URL(req.url, "http://localhost").pathname;
    res.setHeader("Cache-Control", "no-store");
    if (pathname === "/legacy")
      return res
        .writeHead(200, { "Content-Type": "text/html" })
        .end("<!doctype html><title>Old tab</title>");
    if (pathname === "/sw.js")
      return res
        .writeHead(200, { "Content-Type": "application/javascript" })
        .end(sw);
    if (pathname === "/fixture.js")
      return res
        .writeHead(200, { "Content-Type": "application/javascript" })
        .end(js);
    if (publicShell.has(pathname)) {
      res.setHeader("Cache-Control", "public, max-age=0");
      return res
        .writeHead(200, {
          "Content-Type": pathname.endsWith(".js")
            ? "application/javascript"
            : pathname.endsWith(".html")
              ? "text/html"
              : "image/png",
        })
        .end(await readFile(path.join(client, "public", pathname.slice(1))));
    }
    if (pathname === "/assets/policy.txt") {
      res.setHeader(
        "Cache-Control",
        privateResource ? "private, no-store" : "public, max-age=0",
      );
      return res
        .writeHead(200, { "Content-Type": "text/plain" })
        .end(privateResource ? "private fixture" : "public fixture");
    }
    if (pathname === "/share/example") {
      if (unavailable) return res.destroy();
      return res
        .writeHead(shareClosed ? 404 : 200, { "Content-Type": "text/html" })
        .end(shareClosed ? "Closed" : "Shared fixture");
    }
    if (pathname.startsWith("/api/")) {
      if (pathname === "/api/users/me") probes++;
      if (pathname === "/api/offline") return res.destroy();
      if (pathname === "/api/held") {
        held = res;
        started();
        return;
      }
      const status = ["/api/users/me", "/api/auth/logout"].includes(pathname)
        ? revoked
          ? 401
          : 200
        : pathname === "/api/forbidden"
          ? 403
          : pathname === "/api/assurance"
            ? 428
            : 401;
      return res
        .writeHead(status, { "Content-Type": "application/json" })
        .end(JSON.stringify({ status }));
    }
    res.writeHead(200, { "Content-Type": "text/html" }).end(fixtureHtml);
  });
  let context;
  try {
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    const base = "http://127.0.0.1:" + server.address().port;
    context = await browser.newContext();
    await context.addCookies([
      { name: "csrfToken", value: "fixture-first", url: base },
    ]);
    const a = await context.newPage(),
      b = await context.newPage();
    await Promise.all([a.goto(base + "/editor"), b.goto(base + "/editor")]);
    for (const page of [a, b])
      await page.waitForFunction(() => typeof window.openEditor === "function");
    const old = await a.evaluate(() => openEditor("first"));
    assert.equal(await b.evaluate(() => openEditor("first")), old);
    for (const endpoint of [
      "/forbidden",
      "/assurance",
      "/auth/collab-token",
      "/offline",
      "/resource",
    ]) {
      await a.evaluate((url) => apiRead(url), endpoint);
    }
    assert.equal(probes, 1);
    const signIn = await context.newPage();
    await signIn.goto(base + "/login/mfa");
    await signIn.evaluate(() => apiRead("/auth/login"));
    assert.equal(probes, 1);
    await signIn.close();
    assert(
      await a.evaluate(() => sessionStorage.getItem("docmost:ai-draft:test")),
    );
    void a.evaluate(() => apiRead("/held")).catch(() => undefined);
    await waiting;
    await context.addCookies([
      { name: "csrfToken", value: "fixture-second", url: base },
    ]);
    held.writeHead(401, { "Content-Type": "application/json" }).end("{}");
    held = null;
    await a.waitForLoadState("networkidle");
    assert.equal(probes, 1);
    assert(
      await a.evaluate(() => sessionStorage.getItem("docmost:ai-draft:test")),
    );
    // A successful response under the replacement cookie invalidates the old
    // profile before the new account can open the same page in this SPA.
    await Promise.all([
      a.waitForEvent("load"),
      a.evaluate(() => apiRead("/users/me")).catch(() => undefined),
    ]);
    assert.equal(
      await a.evaluate(() => sessionStorage.getItem("docmost:ai-draft:test")),
      null,
    );
    await b.waitForLoadState("domcontentloaded");
    const switched = await a.evaluate(() => openEditor("second"));
    assert.notEqual(switched, old);
    const legacy = await context.newPage();
    await legacy.goto(base + "/legacy");
    await legacy.evaluate(
      () =>
        new Promise((resolve) => {
          const open = indexedDB.open("page.legacy-fixture");
          open.onsuccess = () => {
            window.legacyDb = open.result;
            resolve();
          };
        }),
    );

    revoked = true;
    const redirected = Promise.all([
      a.waitForURL(/\/login/),
      b.waitForURL(/\/login/),
    ]);
    void a.evaluate(() => apiRead("/resource")).catch(() => undefined);
    await redirected;
    assert.equal(probes, 3);
    for (const page of [a, b]) {
      assert.equal(
        await page.evaluate(() =>
          sessionStorage.getItem("docmost:ai-draft:test"),
        ),
        null,
      );
      await page.waitForFunction(
        async (name) =>
          !(await indexedDB.databases()).some((db) => db.name === name),
        old,
      );
    }
    assert.equal(
      await a.evaluate(() =>
        localStorage.getItem("docmost:editor-db:page.legacy-fixture"),
      ),
      "pending",
    );
    await legacy.close();
    await a.reload();
    await a.waitForFunction(
      async () =>
        !(await indexedDB.databases()).some(
          (db) => db.name === "page.legacy-fixture",
        ),
    );

    await context.addCookies([
      { name: "csrfToken", value: "fixture-third", url: base },
    ]);
    await a.goto(base + "/editor");
    const fresh = await a.evaluate(() => openEditor("second"));
    assert.notEqual(fresh, old);
    await Promise.all([
      a.waitForURL(/\/login/),
      a.evaluate(() => manualLogout()).catch(() => undefined),
    ]);
    await a.waitForFunction(
      async (name) =>
        !(await indexedDB.databases()).some((db) => db.name === name),
      fresh,
    );

    revoked = false;
    await context.addCookies([
      { name: "csrfToken", value: "fixture-fourth", url: base },
    ]);
    await a.goto(base + "/editor");
    const last = await a.evaluate(() => openEditor("second"));
    await Promise.all([
      a.waitForURL(/\/login/),
      a.evaluate(() => manualLogout()).catch(() => undefined),
    ]);
    await a.waitForFunction(
      async (name) =>
        !(await indexedDB.databases()).some((db) => db.name === name),
      last,
    );

    await a.evaluate(async () => {
      await (
        await caches.open("docmost-pwa-v9-runtime")
      ).put("/share/example", new Response("obsolete"));
      await navigator.serviceWorker.register("/sw.js");
      await navigator.serviceWorker.ready;
    });
    await a.waitForFunction(() => !!navigator.serviceWorker.controller);
    assert.equal(
      await a.evaluate(() => caches.has("docmost-pwa-v9-runtime")),
      false,
    );
    await a.evaluate(async () => (await fetch("/assets/policy.txt")).text());
    await a.waitForFunction(
      async () =>
        !!(await (
          await caches.open("docmost-pwa-v10-runtime")
        ).match("/assets/policy.txt")),
    );
    privateResource = true;
    await a.evaluate(async () => (await fetch("/assets/policy.txt")).text());
    await a.waitForFunction(async () => {
      for (const cacheName of [
        "docmost-pwa-v10-runtime",
        "docmost-pwa-v10-runtime-metadata",
      ]) {
        if (await (await caches.open(cacheName)).match("/assets/policy.txt"))
          return false;
      }
      return true;
    });
    assert.equal(
      await a.evaluate(async () => (await fetch("/assets/policy.txt")).text()),
      "private fixture",
    );
    assert.equal(
      await a.evaluate(
        async () =>
          !!(await (
            await caches.open("docmost-pwa-v10-runtime")
          ).match("/assets/policy.txt")),
      ),
      false,
    );
    await a.goto(base + "/share/example");
    assert.match(await a.locator("body").innerText(), /Shared fixture/);
    shareClosed = true;
    await a.reload();
    assert.match(await a.locator("body").innerText(), /Closed/);
    unavailable = true;
    await a.reload();
    assert.equal(await a.locator(".offline-card").count(), 1);
    console.log(
      "Passed: " +
        browserName +
        " session termination, migration and cache privacy",
    );
  } finally {
    held?.destroy();
    await context?.close();
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
}
