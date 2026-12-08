import { sha256 } from "@noble/hashes/sha256";
import { bytesToHex, utf8ToBytes } from "@noble/hashes/utils";

export const SESSION_END_EVENT = "docmost:session-ending";
const SESSION_GENERATION = "docmost:auth-generation";
const DB_REGISTRY = "docmost:editor-db:";
const EDITOR_NAMESPACE = "docmost:editor-namespace";
let cachedCookie: string | undefined;
let cachedGeneration: string | undefined;

// The server rotates the CSRF cookie whenever it issues authentication cookies.
// Only its non-credential fingerprint is used for cross-tab ordering.
export function sessionGeneration() {
  try {
    const cookie = document.cookie.match(/(?:^|;\s*)csrfToken=([^;]+)/)?.[1];
    if (cookie) {
      if (cookie !== cachedCookie) {
        cachedCookie = cookie;
        cachedGeneration = bytesToHex(sha256(utf8ToBytes(cookie)));
        localStorage.setItem(SESSION_GENERATION, cachedGeneration);
      }
      return cachedGeneration!;
    }
    cachedCookie = undefined;
    return localStorage.getItem(SESSION_GENERATION) || "legacy";
  } catch {
    // Embedded public pages may have no browser storage or cookie access.
    return cachedGeneration || "legacy";
  }
}

function endedGeneration() {
  try {
    return JSON.parse(localStorage.getItem(AUTH_LOGOUT_EVENT_KEY) || "null")
      ?.generation;
  } catch {
    return undefined;
  }
}

export function pageDatabaseName(
  workspace: string,
  user: string,
  page: string,
) {
  if (endedGeneration() === sessionGeneration()) return null;
  const namespace = localStorage.getItem(EDITOR_NAMESPACE) || "initial";
  const name = `docmost.page.${namespace}.${workspace}.${user}.${page}`;
  // One key per database avoids lost registry entries when tabs open concurrently.
  localStorage.setItem(DB_REGISTRY + name, "active");
  const legacy = PAGE_DATABASE_PREFIX + page;
  if (endedGeneration() && !indexedDB.databases) {
    void deleteDatabase(legacy).catch(() => undefined);
  } else if (!localStorage.getItem(DB_REGISTRY + legacy)) {
    localStorage.setItem(DB_REGISTRY + legacy, "legacy");
  }
  return name;
}

const AUTH_LOGOUT_EVENT_KEY = "docmost:auth-logout";
const AUTH_LOGOUT_CHANNEL = "docmost-auth";
const PAGE_DATABASE_PREFIX = "page.";
const SENSITIVE_LOCAL_STORAGE_KEYS = [
  "currentUser",
  "docmost:sidebar-tree-open-state:v1",
];
const SENSITIVE_LOCAL_STORAGE_PREFIXES = ["docmost:database-table-state:"];
const SENSITIVE_SESSION_STORAGE_PREFIXES = [
  "docmost:ai-draft:",
  "docmost:idempotency:",
  "docmost:space-administration:",
];

function removeStorageEntries(
  storage: Storage,
  keys: string[],
  prefixes: string[],
) {
  for (const key of keys) {
    storage.removeItem(key);
  }

  const matchingKeys: string[] = [];
  for (let index = 0; index < storage.length; index += 1) {
    const key = storage.key(index);
    if (key && prefixes.some((prefix) => key.startsWith(prefix))) {
      matchingKeys.push(key);
    }
  }

  for (const key of matchingKeys) {
    storage.removeItem(key);
  }
}

function registeredDatabases() {
  try {
    return Object.keys(localStorage)
      .filter((key) => key.startsWith(DB_REGISTRY))
      .map((key) => key.slice(DB_REGISTRY.length))
      .filter(
        (name) =>
          name.startsWith("docmost.page.") ||
          name.startsWith(PAGE_DATABASE_PREFIX),
      );
  } catch {
    return [];
  }
}

function deleteDatabase(name: string) {
  const key = DB_REGISTRY + name;
  localStorage.setItem(key, "pending");
  return new Promise<void>((resolve) => {
    const request = indexedDB.deleteDatabase(name);
    // A request queued behind another blocked deletion may not receive its
    // own blocked event. The durable marker outlives the initiating tab.
    const timeout = window.setTimeout(resolve, 750);
    const finish = () => {
      window.clearTimeout(timeout);
      resolve();
    };
    request.onsuccess = () => {
      localStorage.removeItem(key);
      finish();
    };
    // A blocked request remains queued in IndexedDB. Retain the tombstone
    // across navigation/crash until the browser confirms actual deletion.
    request.onerror = finish;
    request.onblocked = finish;
  });
}

async function clearPageDatabases() {
  if (!("indexedDB" in window)) return;
  const known = registeredDatabases();
  const pending = known.map(deleteDatabase);
  // Names created before the registry have no trusted account attribution.
  // Never attach them to the new editor; purge them on confirmed session end.
  if (indexedDB.databases) {
    const databases = await indexedDB.databases();
    for (const { name } of databases) {
      if (name?.startsWith(PAGE_DATABASE_PREFIX) && !known.includes(name)) {
        pending.push(deleteDatabase(name));
      }
    }
  }
  await Promise.all(pending);
}

function retryPendingDeletes() {
  if (!("indexedDB" in window)) return;
  for (const name of registeredDatabases()) {
    if (localStorage.getItem(DB_REGISTRY + name) === "pending") {
      void deleteDatabase(name).catch(() => undefined);
    }
  }
}

async function clearRuntimeCaches() {
  if (!("caches" in window)) {
    return;
  }

  const cacheNames = await caches.keys();
  await Promise.all(
    cacheNames
      .filter(
        (cacheName) =>
          cacheName.startsWith("docmost-pwa-") &&
          (cacheName.endsWith("-runtime") ||
            cacheName.endsWith("-runtime-metadata")),
      )
      .map((cacheName) => caches.delete(cacheName)),
  );

  navigator.serviceWorker?.controller?.postMessage({
    type: "CLEAR_SENSITIVE_DATA",
  });
}

function clearTabState() {
  window.dispatchEvent(new Event(SESSION_END_EVENT));
  try {
    removeStorageEntries(
      window.sessionStorage,
      [],
      SENSITIVE_SESSION_STORAGE_PREFIXES,
    );
  } catch {
    // Restricted browsing contexts may prohibit all Web Storage access.
  }
}

let activeTabGeneration: string | undefined;
export function bindAuthenticatedTab() {
  activeTabGeneration = sessionGeneration();
}

// A new login can replace the cookie even without a preceding local logout.
// Discard the previous tab's in-memory profile before protected routes mount.
export function reconcileTabSession() {
  const generation = sessionGeneration();
  if (activeTabGeneration !== undefined && activeTabGeneration !== generation) {
    activeTabGeneration = generation;
    clearTabState();
    return true;
  }
  return false;
}

export async function clearSensitiveClientState() {
  clearTabState();
  try {
    removeStorageEntries(
      window.localStorage,
      SENSITIVE_LOCAL_STORAGE_KEYS,
      SENSITIVE_LOCAL_STORAGE_PREFIXES,
    );
    localStorage.setItem(
      EDITOR_NAMESPACE,
      crypto.randomUUID?.() || String(Math.random()),
    );
  } catch {
    // Continue IndexedDB and CacheStorage cleanup independently.
  }

  await Promise.allSettled([clearPageDatabases(), clearRuntimeCaches()]);
}

let ending: { generation: string; done: Promise<void> } | undefined;

export async function endClientSession(generation: string) {
  if (generation !== sessionGeneration()) return false;
  if (ending?.generation === generation) return false;
  const message = { type: "logout", generation };
  try {
    localStorage.setItem(AUTH_LOGOUT_EVENT_KEY, JSON.stringify(message));
  } catch {
    // The local tab and available channels still receive the termination.
  }
  try {
    if ("BroadcastChannel" in window) {
      const channel = new BroadcastChannel(AUTH_LOGOUT_CHANNEL);
      channel.postMessage(message);
      channel.close();
    }
  } catch {
    // The durable storage event remains sufficient without a channel.
  }
  ending = { generation, done: clearSensitiveClientState() };
  await ending.done;
  return generation === sessionGeneration();
}

export function registerLogoutSync(onLogout: () => void | Promise<void>) {
  retryPendingDeletes();
  activeTabGeneration = sessionGeneration();
  let handled: string | undefined;
  const handleLogout = (
    message: { type?: string; generation?: string } | null,
  ) => {
    if (message?.type !== "logout" || !message.generation) return;
    if (
      handled === message.generation ||
      ending?.generation === message.generation
    )
      return;
    if (message.generation !== sessionGeneration()) {
      if (activeTabGeneration === message.generation) {
        handled = message.generation;
        clearTabState();
        window.location.reload();
      }
      return;
    }
    handled = message.generation;
    // The sender already owns shared storage cleanup. Release this tab's
    // handles before redirecting so it cannot block the sender's deletion.
    clearTabState();
    void onLogout();
  };
  const handleStorage = (event: StorageEvent) => {
    if (event.key === SESSION_GENERATION && reconcileTabSession()) {
      window.location.reload();
      return;
    }
    if (event.key !== AUTH_LOGOUT_EVENT_KEY || !event.newValue) return;
    try {
      handleLogout(JSON.parse(event.newValue));
    } catch {
      // Ignore legacy unscoped messages. The next session probe is authoritative.
    }
  };
  let channel: BroadcastChannel | undefined;
  try {
    if ("BroadcastChannel" in window)
      channel = new BroadcastChannel(AUTH_LOGOUT_CHANNEL);
  } catch {
    // Storage events still synchronize tabs where channels are unavailable.
  }
  window.addEventListener("storage", handleStorage);
  const resume = (event: PageTransitionEvent) => {
    retryPendingDeletes();
    const generation = endedGeneration();
    if (event.persisted && generation === activeTabGeneration)
      handleLogout({ type: "logout", generation });
  };
  window.addEventListener("pageshow", resume);
  channel?.addEventListener("message", (event) => handleLogout(event.data));
  return () => {
    window.removeEventListener("storage", handleStorage);
    window.removeEventListener("pageshow", resume);
    channel?.close();
  };
}
