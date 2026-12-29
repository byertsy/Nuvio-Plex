// Unofficial webOS extension, 29 December 2026. GPL-3.0.
// Only Plex handles passwords, MFA, and approval. Keep the account token transient.
import { LocalStore } from "../../core/storage/localStore.js";
import { plexFetch } from "./plexTransport.js";
import { findPlexTitles, forgetPlexMatches, parseTitleRequest } from "./plexMatcher.js";
import { plexServersKey, sweepPlexTokens } from "./plexTokens.js";
const api = "https://plex.tv/api/v2/";
export function servers(pid) {
  const list = LocalStore.get(plexServersKey(pid), []);
  return Array.isArray(list) ? list : [];
}
// LocalStore mirrors its values to a backup that is restored at startup, so the
// list must be written and removed through it or a disconnect would be undone.
export function save(pid, list) {
  const previous = servers(pid);
  routes.clear();
  signedOut.clear();
  forgetPlexMatches();
  if (list.length) LocalStore.setRaw(plexServersKey(pid), JSON.stringify(list));
  else LocalStore.remove(plexServersKey(pid));
  const replacements = new Map();
  for (const before of previous) {
    const after = list.find((s) => s.id === before.id);
    if (after && after.token !== before.token) replacements.set(before.token, after.token);
  }
  sweepPlexTokens(replacements);
}
function client() {
  let id = localStorage.getItem("tvlink.client");
  if (!id) {
    id = Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) =>
      b.toString(16).padStart(2, "0")
    ).join("");
    localStorage.setItem("tvlink.client", id);
  }
  return id;
}
function headers(token) {
  return {
    Accept: "application/json",
    "X-Plex-Product": "Nuvio Link",
    "X-Plex-Version": "1.2.3",
    "X-Plex-Device": "LG TV",
    "X-Plex-Device-Name": "Nuvio Link on LG TV",
    "X-Plex-Provides": "player",
    "X-Plex-Platform": "webOS",
    "X-Plex-Client-Identifier": client(),
    ...(token ? { "X-Plex-Token": token } : {})
  };
}
async function request(url, token, method = "GET", timeoutMs = 10000, signal) {
  const response = await plexFetch(url, { method, headers: headers(token), timeoutMs, signal });
  if (!response.ok) throw new Error("HTTP " + response.status);
  return JSON.parse(response.text);
}
const homes = "https://clients.plex.tv/api/v2/home/users";
export async function selectHome(token, choose, active) {
  let data;
  try {
    data = await request(homes, token);
  } catch (e) {
    if (!["HTTP 400", "HTTP 404"].includes(e.message)) throw e;
  }
  const users = data?.users || [];
  if (!users.length) return { token };
  const available = users
    .filter((u) => /^[a-z0-9_-]+$/i.test(u.uuid || ""))
    .map((u) => ({
      uuid: u.uuid,
      name: u.title || u.username || "Plex user",
      locked: !!u.protected
    }));
  if (!available.length) throw new Error("Invalid Plex Home");
  if (available.length === 1 && !available[0].locked && users.length === 1)
    return { token, home: available[0] };
  let error = "";
  while (active()) {
    const answer = await choose(available, error);
    if (!answer || !active()) return null;
    const home = available.find((u) => u.uuid === answer.uuid);
    if (!home) throw new Error("Unknown profile");
    if (home.locked && !/^\d{4}$/.test(answer.pin || "")) {
      error = "Enter the four digits of the Plex Home PIN.";
      continue;
    }
    try {
      const result = await request(
        homes +
          "/" +
          home.uuid +
          "/switch" +
          (home.locked ? "?pin=" + encodeURIComponent(answer.pin) : ""),
        token,
        "POST"
      );
      if (!result.authToken || (result.uuid && result.uuid !== home.uuid))
        throw new Error("Profile unavailable");
      return { token: result.authToken, home };
    } catch (e) {
      if (!["HTTP 401", "HTTP 403", "HTTP 422"].includes(e.message)) throw e;
      error = "Plex declined that profile or PIN. Select again.";
    }
  }
  return null;
}
export async function authorise(show, active, choose) {
  const deadline = Date.now() + 600000;
  while (active() && Date.now() < deadline) {
    const pin = await request(api + "pins", null, "POST");
    if (!/^[a-z0-9]{4}$/i.test(pin.code) || !pin.id) throw new Error("Unexpected link code");
    if (!active()) return;
    show(pin.code);
    const until = Math.min(
      deadline,
      Date.now() + (Number(pin.expiresIn) > 0 ? Number(pin.expiresIn) : 300) * 1000
    );
    let wait = 2000;
    while (active() && Date.now() < until) {
      await new Promise((r) => setTimeout(r, Math.min(wait, until - Date.now())));
      if (!active()) return;
      if (Date.now() >= until) break;
      let result;
      try {
        result = await request(api + "pins/" + encodeURIComponent(pin.id));
        wait = 2000;
      } catch (e) {
        if (e.message === "HTTP 404") {
          wait = 2000;
          continue;
        }
        if (/^HTTP 4/.test(e.message) && e.message !== "HTTP 429") throw e;
        wait = Math.min(wait * 2, 15000);
        continue;
      }
      if (!active()) return;
      if (result.authToken) {
        show(null);
        const selected = choose
          ? await selectHome(result.authToken, choose, active)
          : { token: result.authToken };
        if (!selected || !active()) return [];
        const { token, home } = selected;
        const query = "resources?includeHttps=1&includeRelay=1&includeIPv6=1";
        let resources;
        try {
          resources = await request("https://clients.plex.tv/api/v2/" + query, token);
        } catch (e) {
          if (!active()) return;
          if (/^HTTP 4/.test(e.message)) throw e;
          resources = await request(api + query, token);
        }
        return resources
          .map((s) => ({ ...s, home }))
          .filter((s) =>
            s.provides
              ?.split(",")
              .map((x) => x.trim())
              .includes("server")
          );
      }
    }
  }
  if (active()) throw new Error("Code expired");
}
function rank(c) {
  return c.relay ? 2 : c.local ? 0 : 1;
}
function candidates(s) {
  return (s.connections || [])
    .slice()
    .sort((a, b) => rank(a) - rank(b))
    .map((c) => {
      try {
        const u = new URL(c.uri);
        if (
          u.protocol === "https:" &&
          !u.username &&
          !u.password &&
          u.pathname === "/" &&
          !u.search &&
          !u.hash
        )
          return u.origin;
      } catch {}
      return null;
    })
    .filter(Boolean);
}
async function verify(address, machine, timeoutMs = 4500) {
  const result = await request(address + "/identity", null, "GET", timeoutMs);
  if (result?.MediaContainer?.machineIdentifier !== machine) throw new Error("Identity mismatch");
}
function serverId(s) {
  return "plex-" + s.clientIdentifier + (s.home ? "." + s.home.uuid : "");
}
// A relink replaces the server list. A server Plex still offers but that did not
// answer (switched off, network trouble) keeps its entry with the new credential.
export async function refresh(resource, existing) {
  const status = { reasons: [] };
  const found = await discover(resource, status);
  const saved = existing.find((s) => s.id === serverId(resource));
  if (found)
    return {
      server: saved ? { ...found, transcode: !!saved.transcode, enabled: saved.enabled } : found,
      online: true
    };
  const problem =
    String(resource.name || "Plex") + ": " + [...new Set(status.reasons)].join(", ") + ".";
  if (!saved || status.answered || !resource.accessToken)
    return { server: null, online: false, problem };
  const addresses = [...new Set([...candidates(resource), ...saved.addresses])];
  return {
    server: { ...saved, token: resource.accessToken, addresses },
    online: false,
    problem
  };
}
// Shown on the TV, so it must say what to look at without exposing addresses.
function describe(e) {
  if (e.reason === "timeout") return "no answer";
  if (e.reason === "network") return "connection failed";
  if (/^HTTP 40[13]$/.test(e.message)) return "refused access";
  if (/^HTTP /.test(e.message)) return "answered with " + e.message;
  if (e.message === "Identity mismatch") return "a different server answered";
  return "sent an unreadable reply";
}
export async function discover(s, status = {}) {
  const reasons = (status.reasons ||= []);
  const machine = s.clientIdentifier;
  if (!s.accessToken || !/^[a-zA-Z0-9_-]+$/.test(machine || "")) {
    reasons.push("Plex gave no access to it");
    return null;
  }
  const addresses = [...new Set(candidates(s))];
  if (!addresses.length) reasons.push("no secure address, check Secure connections in Plex");
  // Ask every address at once, since a server often lists several dead ones, but
  // still take the best that answered: home network, then internet, then Relay.
  const probes = addresses.map((address) =>
    verify(address, machine, 8000).then(
      () => null,
      (e) => e
    )
  );
  for (let i = 0; i < addresses.length; i += 1) {
    const address = addresses[i];
    try {
      const problem = await probes[i];
      if (problem) throw problem;
      let response;
      try {
        response = await request(address + "/library/sections", s.accessToken);
      } catch (e) {
        if (/^HTTP 4/.test(e.message)) status.answered = true;
        throw e;
      }
      status.answered = true;
      const libraries = (response.MediaContainer.Directory || [])
        .filter((d) => ["movie", "show"].includes(d.type))
        .map((d) => ({
          id: String(d.key),
          name: d.title,
          kind: d.type === "movie" ? "movie" : "series",
          selected: true
        }));
      if (libraries.length)
        return {
          id: serverId(s),
          home: s.home?.name,
          machine,
          address,
          addresses,
          relay: s.connections.some(
            (c) => c.relay && candidates({ connections: [c] })[0] === address
          ),
          token: s.accessToken,
          name: String(s.name || "Plex"),
          owned: !!s.owned,
          libraries,
          enabled: true
        };
      reasons.push("no film or TV libraries");
    } catch (e) {
      reasons.push(describe(e));
    }
  }
  return null;
}
const routes = new Map();
const signedOut = new Set();
export const needsRelink = (s) => signedOut.has(s.id);
async function get(s, path, signal) {
  const address = routes.get(s.id) || s.address;
  try {
    const data = await request(address + path, s.token, "GET", 9500, signal);
    signedOut.delete(s.id);
    return data.MediaContainer;
  } catch (e) {
    if (e.message === "HTTP 401") signedOut.add(s.id);
    if (signal?.aborted || /^HTTP 4/.test(e.message)) throw e;
    for (const alt of s.addresses.filter((a) => a !== address)) {
      if (signal?.aborted) break;
      try {
        await verify(alt, s.machine);
        const data = await request(alt + path, s.token, "GET", 9500, signal);
        routes.set(s.id, alt);
        return data.MediaContainer;
      } catch {}
    }
    throw e;
  }
}
export function plexAddons(list) {
  return list
    .filter((s) => s.enabled)
    .map((s) => {
      const types = Array.from(new Set(s.libraries.map((l) => l.kind)));
      const name = "Plex · " + s.name;
      return {
        id: "media-server-" + s.id,
        baseUrl: "nuvio-server://" + s.id + "?revision=1",
        name,
        displayName: name,
        version: "1",
        types,
        resources: [
          { name: "catalog", types: [] },
          { name: "stream", types },
          { name: "meta", types, idPrefixes: ["server:"] }
        ],
        catalogs: [
          ...s.libraries.map((l) => ({
            id: "library-" + l.id,
            type: l.kind,
            apiType: l.kind,
            name: s.name + " · " + l.name,
            extra: [{ name: "skip", isRequired: false }]
          })),
          ...types.map((type) => ({
            id: "search-" + type,
            name,
            type,
            apiType: type,
            extra: [{ name: "search", isRequired: true }]
          }))
        ]
      };
    });
}
function ref(s, x) {
  return { connectionId: s.id, itemId: String(x.ratingKey) };
}
function id(s, x) {
  return "server:" + s.id + ":" + x.ratingKey;
}
function asset(s, path) {
  if (!/^\/library\/(metadata|parts)\/\d+\//.test(path || "")) return null;
  const base = origin(s);
  const u = new URL(path, base);
  if (u.origin !== base || !u.pathname.startsWith("/library/")) return null;
  u.searchParams.set("X-Plex-Token", s.token);
  return u.href;
}
// Originals can be several megapixels each. Ask the server for the size a TV
// row or backdrop needs, matching what Nuvio requests from Jellyfin.
const POSTER = [400, 600];
const BACKDROP = [1920, 1080];
const STILL = [640, 360];
function artwork(s, path, [width, height]) {
  if (!asset(s, path)) return null;
  const query = new URLSearchParams({
    width: String(width),
    height: String(height),
    minSize: "1",
    upscale: "0",
    url: path,
    "X-Plex-Token": s.token
  });
  return origin(s) + "/photo/:/transcode?" + query;
}
function failure(e) {
  const message =
    e?.message === "HTTP 401" ? "servers_failure_auth" : "servers_failure_unreachable";
  return { status: "error", message };
}
function userState(x) {
  return {
    // A saved position means a rewatch is under way, so resume instead.
    played: !!x.viewCount && !x.viewOffset,
    positionMs: x.viewOffset || 0,
    durationMs: x.duration || 0,
    updatedAt: x.lastViewedAt * 1000 || null
  };
}
function card(s, x) {
  const type = x.type === "movie" ? "movie" : "series";
  return {
    id: id(s, x),
    type,
    apiType: type,
    name: x.title,
    description: x.summary || "",
    poster: artwork(s, x.thumb, POSTER),
    background: artwork(s, x.art, BACKDROP),
    genres: (x.Genre || []).map((g) => g.tag),
    releaseInfo: String(x.year || ""),
    released: x.originallyAvailableAt,
    runtimeMinutes: x.duration / 60000 || null,
    serverItem: ref(s, x),
    userData: {
      // Plex sets viewCount on a show as soon as one episode is watched.
      Played:
        x.type === "show" ? x.leafCount > 0 && x.viewedLeafCount >= x.leafCount : !!x.viewCount,
      PlaybackPositionTicks: (x.viewOffset || 0) * 10000
    }
  };
}
const success = (data) => ({ status: "success", data });
export async function catalog(
  s,
  { addonBaseUrl, catalogId, type, skip = 0, extraArgs = {}, signal }
) {
  try {
    const search = catalogId.startsWith("search-");
    const libs = s.libraries.filter((l) =>
      search ? l.kind === type : "library-" + l.id === catalogId
    );
    const query = new URLSearchParams({
      "X-Plex-Container-Start": String(skip),
      "X-Plex-Container-Size": "100",
      sort: "addedAt:desc",
      type: type === "movie" ? "1" : "2"
    });
    if (search) query.set("title", String(extraArgs.search || ""));
    const results = await Promise.allSettled(
      libs.map((l) =>
        get(s, "/library/sections/" + encodeURIComponent(l.id) + "/all?" + query, signal)
      )
    );
    // One broken library must not hide the search results of the others.
    const pages = results.filter((r) => r.status === "fulfilled").map((r) => r.value);
    if (!pages.length && results.length) throw results[0].reason;
    const items = pages.flatMap((p) => p.Metadata || []).map((x) => card(s, x));
    const hasMore =
      !search &&
      items.length > 0 &&
      skip + items.length < (pages[0]?.totalSize ?? (items.length === 100 ? Infinity : 0));
    return success({
      items,
      hasMore,
      supportsSkip: !search,
      skipStep: 100,
      nextSkip: skip + items.length,
      addonBaseUrl,
      addonId: "media-server-" + s.id,
      addonName: "Plex · " + s.name,
      catalogId,
      catalogName: s.name,
      type
    });
  } catch (e) {
    return failure(e);
  }
}
async function item(s, n, signal) {
  if (!/^\d+$/.test(n)) throw new Error("Invalid rating key");
  const found = (await get(s, "/library/metadata/" + n, signal)).Metadata?.[0];
  if (!found) throw new Error("Plex item missing");
  return found;
}
export async function meta(s, n, signal, project) {
  try {
    return await details(s, n, signal, project);
  } catch (e) {
    throw new Error(failure(e).message, { cause: e });
  }
}
async function details(s, n, signal, project) {
  const x = await item(s, n, signal);
  const result = card(s, x);
  result.videos = [];
  let states = [x];
  if (x.type === "show") {
    const eps = await get(s, "/library/metadata/" + n + "/allLeaves", signal);
    states = eps.Metadata || [];
    result.videos = states.map((e) => ({
      id: id(s, e),
      title: e.title,
      season: e.parentIndex,
      episode: e.index,
      released: e.originallyAvailableAt,
      thumbnail: artwork(s, e.thumb, STILL),
      overview: e.summary,
      runtimeMinutes: e.duration / 60000 || null,
      available: true
    }));
  }
  if (project)
    project(
      result,
      states.map((y) => ({
        Id: String(y.ratingKey),
        Name: y.title,
        IndexNumber: y.index,
        ParentIndexNumber: y.parentIndex,
        RunTimeTicks: (y.duration || 0) * 10000,
        UserData: {
          Played: userState(y).played,
          // Keeps the watched mark while a title is being watched again.
          PlayedBefore: !!y.viewCount,
          PlaybackPositionTicks: (y.viewOffset || 0) * 10000,
          LastPlayedDate: y.lastViewedAt ? new Date(y.lastViewedAt * 1000).toISOString() : null
        }
      }))
    );
  return result;
}
function itemStreams(s, x) {
  const target = ref(s, x);
  return (x.Media || [])
    .filter((m) => m.Part?.length === 1 && m.Part[0].accessible !== false)
    .map((m) => {
      const part = m.Part[0];
      return {
        id: s.id + ":" + part.id,
        name: s.name,
        title: x.title,
        description: [m.videoResolution, m.videoCodec, m.audioCodec, m.container]
          .filter(Boolean)
          .join(" • "),
        addonName: "Plex · " + s.name,
        clientResolve: { mediaServer: { ...target, mediaSourceId: String(part.id) } },
        serverUserState: userState(x),
        behaviorHints: { filename: part.file?.split(/[\\/]/).pop(), videoSize: part.size },
        serverItem: target
      };
    });
}
// `target` is a title opened from a Plex row. Otherwise `lookup` names a title from
// any other row, which is matched against the libraries by its database ids.
export async function streams(s, target, signal, lookup) {
  if (!s || (target && target.connectionId !== s.id)) return success([]);
  try {
    let items = target ? [target.itemId] : [];
    const wanted = target ? null : parseTitleRequest(lookup?.videoId);
    if (wanted) {
      const { type } = lookup;
      if (type === "series" && (wanted.season == null || !wanted.episode)) return success([]);
      items = await findPlexTitles({
        server: s,
        type,
        id: wanted.id,
        get: (path) => get(s, path, signal),
        describe: (id) => lookup.describe(type, id)
      });
      if (type === "series") items = await matchingEpisodes(s, items, wanted, signal);
    }
    const found = await Promise.all(items.map((n) => item(s, n, signal)));
    return success(found.flatMap((x) => itemStreams(s, x)));
  } catch (e) {
    // A remembered match may have been removed from the library.
    forgetPlexMatches();
    return failure(e);
  }
}
async function matchingEpisodes(s, shows, { season, episode }, signal) {
  const lists = await Promise.all(
    shows.map((n) => get(s, "/library/metadata/" + n + "/allLeaves", signal))
  );
  return lists.flatMap((list) =>
    (list.Metadata || [])
      .filter((e) => e.parentIndex === season && e.index === episode)
      .map((e) => String(e.ratingKey))
  );
}
const universal = "/video/:/transcode/universal/";
function origin(s) {
  return routes.get(s.id) || s.address;
}
function sessionId() {
  return Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) =>
    b.toString(16).padStart(2, "0")
  ).join("");
}
function subtitleTracks(s, part) {
  return (part.Stream || [])
    .filter(
      (t) =>
        Number(t.streamType) === 3 &&
        /^(srt|ass|ssa|webvtt|vtt|smi)$/i.test(t.codec) &&
        /^\/library\/streams\/\d+(?:[.?]|$)/.test(t.key || "")
    )
    .map((t) => {
      const u = new URL(t.key, origin(s));
      if (u.origin !== origin(s) || !/^\/library\/streams\/\d+(?:\.[a-z0-9]+)?$/i.test(u.pathname))
        return null;
      // Nuvio's fallback subtitle loader takes only a link, not headers.
      u.searchParams.set("X-Plex-Token", s.token);
      const label = t.extendedDisplayTitle || t.displayTitle || t.title || t.language || t.codec;
      return {
        id: "plex:" + t.id,
        url: u.href,
        headers: { "X-Plex-Token": s.token },
        label,
        name: label,
        lang: t.languageCode || t.languageTag || "und",
        format: t.codec
      };
    })
    .filter(Boolean);
}
// "copy" keeps the original video and converts only what the TV cannot play.
// "full" re-encodes to 1080p H.264, which any supported TV can play.
function conversion(s, target, index, part, mode) {
  const session = sessionId();
  const burn = selectedEmbeddedSubtitle(part);
  const copy = mode === "copy";
  const query = new URLSearchParams({
    path: "/library/metadata/" + target.itemId,
    mediaIndex: String(index),
    partIndex: "0",
    protocol: "hls",
    fastSeek: "1",
    directPlay: "0",
    directStream: copy ? "1" : "0",
    directStreamAudio: copy ? "1" : "0",
    videoResolution: copy ? "3840x2160" : "1920x1080",
    maxVideoBitrate: copy ? "200000" : "10000",
    videoQuality: "100",
    subtitleSize: "100",
    audioBoost: "100",
    subtitles: burn ? "burn" : "none",
    ...(burn ? { subtitleStreamID: String(burn.id) } : {}),
    session,
    "X-Plex-Session-Identifier": session,
    hasMDE: "1",
    "X-Plex-Client-Profile-Extra":
      "add-transcode-target(type=videoProfile&context=streaming&protocol=hls&container=mpegts" +
      "&videoCodec=" +
      (copy ? "h264,hevc" : "h264") +
      "&audioCodec=" +
      (copy ? "aac,ac3,eac3" : "aac") +
      "&replace=true)"
  });
  for (const [k, v] of Object.entries(headers())) if (k !== "Accept") query.set(k, v);
  return { session, query };
}
// Subtitles inside the file have no address of their own and are lost when the
// file is converted. Burn one in only if the Plex user has it switched on.
function selectedEmbeddedSubtitle(part) {
  return (part.Stream || []).find((t) => Number(t.streamType) === 3 && t.selected && !t.key);
}
function copiesVideo(decision) {
  return (decision?.Metadata || []).some((x) =>
    (x.Media || []).some((m) =>
      (m.Part || []).some((p) =>
        (p.Stream || []).some((t) => Number(t.streamType) === 1 && t.decision === "copy")
      )
    )
  );
}
const accepted = (decision) => !!decision && !(Number(decision.generalDecisionCode) >= 2000);
async function convert(s, target, index, media, part, allowCopy) {
  const copyable =
    allowCopy &&
    !s.relay &&
    /^(h264|hevc)$/i.test(media.videoCodec || "") &&
    !selectedEmbeddedSubtitle(part);
  if (copyable) {
    const attempt = conversion(s, target, index, part, "copy");
    try {
      const decision = await get(s, universal + "decision?" + attempt.query);
      if (accepted(decision) && copiesVideo(decision))
        return { ...attempt, playMethod: "DirectStream" };
    } catch (e) {
      if (e.message === "HTTP 401") throw e;
    }
  }
  const attempt = conversion(s, target, index, part, "full");
  if (!accepted(await get(s, universal + "decision?" + attempt.query)))
    throw new Error("Plex declined conversion");
  return { ...attempt, playMethod: "Transcode" };
}
export async function resolve(
  s,
  target,
  stream,
  pid,
  allowDirectPlay = true,
  allowDirectStream = true
) {
  if (!s) return { status: "unavailable" };
  const x = await item(s, target.itemId);
  const index = (x.Media || []).findIndex((m) =>
    m.Part?.some((p) => String(p.id) === target.mediaSourceId)
  );
  const media = x.Media?.[index];
  const part = media?.Part?.find((p) => String(p.id) === target.mediaSourceId);
  if (!part) return { status: "unavailable" };
  let url,
    playMethod = "DirectPlay",
    playSessionId = sessionId();
  if (s.transcode || !allowDirectPlay) {
    const converted = await convert(
      s,
      target,
      index,
      media,
      part,
      !s.transcode && allowDirectStream
    );
    playMethod = converted.playMethod;
    playSessionId = converted.session;
    converted.query.set("X-Plex-Token", s.token);
    url = origin(s) + universal + "start.m3u8?" + converted.query;
  } else url = asset(s, part.key || "/library/parts/" + part.id + "/file");
  if (!url) return { status: "unavailable" };
  const subtitles = subtitleTracks(s, part);
  const playback = {
    ...target,
    profileId: pid,
    playSessionId,
    playMethod,
    duration: x.duration || media.duration,
    origin: origin(s)
  };
  return successStream({
    ...stream,
    url,
    subtitles,
    serverUserState: userState(x),
    serverPlayback: playback,
    raw: { ...stream.raw, subtitles, serverPlayback: playback },
    mimeType: playMethod === "DirectPlay" ? null : "application/x-mpegURL"
  });
}
function successStream(stream) {
  return { status: "success", stream };
}
async function notify(s, address, path, query, session) {
  if (!s || !s.addresses.includes(address)) throw new Error("Unknown Plex endpoint");
  const h = headers(s.token);
  if (session) h["X-Plex-Session-Identifier"] = session;
  const response = await plexFetch(address + path + "?" + new URLSearchParams(query), {
    headers: h,
    timeoutMs: 6500
  });
  if (!response.ok) throw new Error("Plex update failed");
}
export function watched(s, n, played) {
  if (!/^\d+$/.test(n)) throw new Error("Bad Plex item");
  return notify(s, origin(s), played ? "/:/scrobble" : "/:/unscrobble", {
    key: n,
    identifier: "com.plexapp.plugins.library"
  });
}
export async function report(s, p, event, position, paused) {
  if (!s || s.id !== p.connectionId || !/^\d+$/.test(p.itemId)) return;
  const stopped = event === "stop",
    time = Math.max(0, Math.round(Number(position) || 0));
  const q = {
    ratingKey: p.itemId,
    key: "/library/metadata/" + p.itemId,
    state: stopped ? "stopped" : paused ? "paused" : "playing",
    time: String(time),
    hasMDE: "1"
  };
  if (p.duration > 0) q.duration = String(Math.round(p.duration));
  const converted = p.playMethod !== "DirectPlay";
  try {
    if (time > 0 || !stopped) await notify(s, p.origin, "/:/timeline", q, p.playSessionId);
  } finally {
    if (event === "keepalive" && converted)
      await notify(s, p.origin, universal + "ping", { session: p.playSessionId }, p.playSessionId);
    if (stopped && converted)
      await notify(s, p.origin, universal + "stop", { session: p.playSessionId }, p.playSessionId);
  }
}
