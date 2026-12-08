import { logout } from "../../src/features/auth/services/auth-service";
import api from "../../src/lib/api-client";
import {
  pageDatabaseName,
  bindAuthenticatedTab,
  registerLogoutSync,
  SESSION_END_EVENT,
} from "../../src/lib/client-session-cleanup";

registerLogoutSync(() => location.replace("/login"));
let editor: IDBDatabase | undefined;
window.addEventListener(SESSION_END_EVENT, () => editor?.close());

Object.assign(window, {
  async openEditor(user: string) {
    bindAuthenticatedTab();
    const name = pageDatabaseName("workspace", user, "page-1");
    if (!name) throw new Error("Ended session opened an editor");
    await new Promise<void>((resolve, reject) => {
      const request = indexedDB.open(name);
      request.onupgradeneeded = () =>
        request.result.createObjectStore("drafts");
      request.onerror = () => reject(request.error);
      request.onsuccess = () => {
        editor = request.result;
        const transaction = editor.transaction("drafts", "readwrite");
        transaction
          .objectStore("drafts")
          .put("synthetic pending draft", "draft");
        transaction.oncomplete = () => resolve();
        transaction.onerror = () => reject(transaction.error);
      };
    });
    sessionStorage.setItem("docmost:ai-draft:test", "synthetic");
    return name;
  },
  async apiRead(path: string) {
    try {
      await api.get(path);
    } catch {
      // The assertions inspect real browser state after the response.
    }
  },
  async manualLogout() {
    if (await logout()) location.replace("/login");
  },
});
