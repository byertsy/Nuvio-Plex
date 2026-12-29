// Unofficial Nuvio Link extension, GPL-3.0.
// Plex servers may let only app.plex.tv read their replies. Where the TV applies
// that browser rule, a direct request fails even though the server answered, so
// repeat it through the app's own network service, which is not a web page.
import { WebOsPluginService } from "../../platform/webos/webosPluginService.js";

const MAX_RESPONSE_BYTES = 5 * 1024 * 1024;
const blocked = new Set();
let sequence = 0;

const originOf = (url) => {
  try {
    return new URL(url).origin;
  } catch (_) {
    return "";
  }
};

/** True once this address has answered the service but not a direct request. */
export const isPlexDirectAccessBlocked = (url) => blocked.has(originOf(url));

export class PlexNetworkError extends Error {
  constructor(reason, cause) {
    super(reason === "timeout" ? "Plex request timed out" : "Plex request failed", { cause });
    this.reason = reason;
  }
}

async function direct(url, method, headers, signal) {
  const response = await fetch(url, {
    method,
    headers,
    signal,
    credentials: "omit",
    redirect: "error",
    cache: "no-store"
  });
  return { ok: response.ok, status: response.status, text: await response.text() };
}

async function throughService(url, method, headers, timeoutMs, signal) {
  const requestId = `plex-${Date.now()}-${++sequence}`;
  try {
    const result = await WebOsPluginService.fetch(
      {
        requestId,
        url,
        method,
        headers,
        bodyKind: "none",
        // The service resends custom headers after a redirect, token included.
        redirect: "error",
        timeoutMs,
        maxResponseBytes: MAX_RESPONSE_BYTES
      },
      { timeoutMs, signal }
    );
    if (result.truncated) throw new Error("Plex response is too large");
    const status = Number(result.status || 0);
    if (!status) throw new Error(result.errorText || "No response");
    return { ok: status >= 200 && status < 300, status, text: String(result.body || "") };
  } catch (error) {
    if (signal.aborted) void WebOsPluginService.cancel({ requestId });
    throw error;
  }
}

/** Resolves for every HTTP answer; rejects with PlexNetworkError when there was none. */
export async function plexFetch(url, { method = "GET", headers = {}, timeoutMs, signal } = {}) {
  const origin = originOf(url);
  const attempt = async (run) => {
    const controller = new AbortController();
    const abort = () => controller.abort();
    let timedOut = false;
    if (signal?.aborted) abort();
    signal?.addEventListener("abort", abort);
    const timer = setTimeout(() => {
      timedOut = true;
      abort();
    }, timeoutMs);
    try {
      return await run(controller.signal);
    } catch (error) {
      throw new PlexNetworkError(timedOut ? "timeout" : "network", error);
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener("abort", abort);
    }
  };
  const viaService = () =>
    attempt((abortSignal) => throughService(url, method, headers, timeoutMs, abortSignal));
  if (blocked.has(origin)) {
    try {
      return await viaService();
    } catch (error) {
      blocked.delete(origin);
      throw error;
    }
  }
  try {
    return await attempt((abortSignal) => direct(url, method, headers, abortSignal));
  } catch (error) {
    // A timeout means nothing answered; the service would only wait again.
    if (error.reason === "timeout" || signal?.aborted || !WebOsPluginService.isAvailable())
      throw error;
    const response = await viaService();
    blocked.add(origin);
    return response;
  }
}
