import { boot } from "./runtime/index.js";

/**
 * Resolve the site folder URL (with trailing slash) relative to this module so
 * runtime fetches work both at the domain root and under subpaths like /citecheck/.
 */
export function resolveSiteOriginUrl(moduleUrl = import.meta.url) {
  return new URL("./", moduleUrl).href;
}

/**
 * Mount the optional BYOK agent chat powered by the vendored reference runtime.
 * Never throws on boot errors so the primary zero-key workbench stays usable.
 */
export async function mountAgentChat({
  root = typeof document !== "undefined" ? document.getElementById("agent-chat-root") : null,
  statusEl = typeof document !== "undefined" ? document.getElementById("agent-chat-error") : null,
  originUrl = resolveSiteOriginUrl(),
  bootFn = boot,
} = {}) {
  if (!root) return null;
  if (statusEl) {
    statusEl.textContent = "";
    statusEl.hidden = true;
  }
  try {
    return await bootFn(root, { originUrl });
  } catch {
    if (statusEl) {
      statusEl.textContent = "Could not load the optional agent chat on this page. The reference checker above is unaffected.";
      statusEl.hidden = false;
    }
    return null;
  }
}

if (typeof document !== "undefined" && document.getElementById("agent-chat-root")) {
  mountAgentChat();
}
