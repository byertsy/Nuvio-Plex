// Unofficial Nuvio Link extension, GPL-3.0.
// Plex artwork and playback links carry the server token in their query, and Nuvio
// keeps those links in watch history and caches. This module owns where linked
// servers are stored and makes sure a token never outlives its server.
import { LocalStore } from "../../core/storage/localStore.js";
import {
  isPackedProfileEnvelope,
  packProfileEnvelope,
  unpackProfileEnvelope
} from "../../core/storage/profileEnvelopePacking.js";

export const PLEX_SERVERS_PREFIX = "tvlink.plex.v1.";
export const plexServersKey = (profileId) => PLEX_SERVERS_PREFIX + profileId;

// Also matches a link that was percent-encoded into another link.
const TOKEN_PATTERN = /X-Plex-Token(=|%3D)([\w.-]+)/gi;

function storageKeys() {
  const storage = globalThis.localStorage;
  if (typeof storage?.key !== "function") return [];
  return Array.from({ length: storage.length }, (_, index) => storage.key(index)).filter(Boolean);
}

function linkedTokens(keys) {
  const tokens = new Set();
  for (const key of keys) {
    if (!key.startsWith(PLEX_SERVERS_PREFIX)) continue;
    const list = LocalStore.get(key, []);
    if (Array.isArray(list)) list.forEach((server) => server?.token && tokens.add(server.token));
  }
  return tokens;
}

/**
 * Remove every stored Plex token that no linked server uses any more. After a
 * relink, `replacements` maps an old token to the new one so saved artwork keeps
 * working. A token another profile still uses is left alone.
 */
export function sweepPlexTokens(replacements = new Map()) {
  const keys = storageKeys();
  const active = linkedTokens(keys);
  const clean = (text) =>
    text.replace(TOKEN_PATTERN, (match, separator, token) => {
      if (active.has(token)) return match;
      return `X-Plex-Token${separator}${replacements.get(token) || ""}`;
    });
  for (const key of keys) {
    if (key.startsWith(PLEX_SERVERS_PREFIX)) continue;
    const raw = globalThis.localStorage.getItem(key);
    if (typeof raw !== "string") continue;
    try {
      if (raw.includes("__profileScopedPacked")) {
        const value = JSON.parse(raw);
        if (!isPackedProfileEnvelope(value)) continue;
        const text = JSON.stringify(unpackProfileEnvelope(value));
        const next = clean(text);
        if (next !== text) LocalStore.set(key, packProfileEnvelope(JSON.parse(next)));
      } else {
        const next = clean(raw);
        if (next !== raw) LocalStore.setRaw(key, next);
      }
    } catch (_) {
      // One unreadable value must not stop the rest from being cleaned.
    }
  }
}

export function redactPlexTokens(text) {
  return String(text).replace(TOKEN_PATTERN, "X-Plex-Token$1[redacted]");
}
