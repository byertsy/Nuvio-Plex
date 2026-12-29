// Unofficial webOS extension, 29 December 2026. GPL-3.0.
// Only Plex handles passwords, MFA, and approval. Keep the account token transient.
const api = "https://plex.tv/api/v2/";
const key = (pid) => "tvlink.plex.v1." + pid;
export function servers(pid) {
  try {
    return JSON.parse(localStorage.getItem(key(pid)) || "[]");
  } catch {
    return [];
  }
}
export function save(pid, list) {
  routes.clear();
  if (list.length) localStorage.setItem(key(pid), JSON.stringify(list));
  else localStorage.removeItem(key(pid));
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
    "X-Plex-Version": "1.2",
    "X-Plex-Device": "LG TV",
    "X-Plex-Device-Name": "Nuvio Link on LG TV",
    "X-Plex-Provides": "player",
    "X-Plex-Platform": "webOS",
    "X-Plex-Client-Identifier": client(),
    ...(token ? { "X-Plex-Token": token } : {})
  };
}
async function request(url, token, method = "GET", timeout = 10000, signal) {
  const ctrl = new AbortController();
  const abort = () => ctrl.abort();
  if (signal?.aborted) abort();
  signal?.addEventListener("abort", abort);
  const timer = setTimeout(abort, timeout);
  try {
    const response = await fetch(url, {
      method,
      headers: headers(token),
      signal: ctrl.signal,
      credentials: "omit",
      redirect: "error",
      cache: "no-store"
    });
    if (!response.ok) throw new Error("HTTP " + response.status);
    return await response.json();
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", abort);
  }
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
      if (!["HTTP 403", "HTTP 422"].includes(e.message)) throw e;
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
async function verify(address, machine) {
  const result = await request(address + "/identity", null, "GET", 4500);
  if (result?.MediaContainer?.machineIdentifier !== machine) throw new Error("Identity mismatch");
}
export async function discover(s) {
  const machine = s.clientIdentifier;
  if (!s.accessToken || !/^[a-zA-Z0-9_-]+$/.test(machine || "")) return null;
  const addresses = [...new Set(candidates(s))];
  for (const address of addresses) {
    try {
      await verify(address, machine);
      const response = await request(address + "/library/sections", s.accessToken);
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
          id: "plex-" + machine + (s.home ? "." + s.home.uuid : ""),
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
    } catch {}
  }
  return null;
}
const routes = new Map();
async function get(s, path, signal) {
  const address = routes.get(s.id) || s.address;
  try {
    return (await request(address + path, s.token, "GET", 9500, signal)).MediaContainer;
  } catch (e) {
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
          { name: "stream", types, idPrefixes: ["server:"] },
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
  const origin = routes.get(s.id) || s.address;
  const u = new URL(path, origin);
  if (u.origin !== origin || !u.pathname.startsWith("/library/")) return null;
  u.searchParams.set("X-Plex-Token", s.token);
  return u.href;
}
function card(s, x) {
  const type = x.type === "movie" ? "movie" : "series";
  return {
    id: id(s, x),
    type,
    apiType: type,
    name: x.title,
    description: x.summary || "",
    poster: asset(s, x.thumb),
    background: asset(s, x.art),
    genres: (x.Genre || []).map((g) => g.tag),
    releaseInfo: String(x.year || ""),
    released: x.originallyAvailableAt,
    runtimeMinutes: x.duration / 60000 || null,
    serverItem: ref(s, x),
    userData: { Played: !!x.viewCount, PlaybackPositionTicks: (x.viewOffset || 0) * 10000 }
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
    const pages = await Promise.all(
      libs.map((l) =>
        get(s, "/library/sections/" + encodeURIComponent(l.id) + "/all?" + query, signal)
      )
    );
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
  } catch {
    return { status: "error", message: "servers_failure_unreachable" };
  }
}
async function item(s, n, signal) {
  if (!/^\d+$/.test(n)) throw new Error("Invalid rating key");
  return (await get(s, "/library/metadata/" + n, signal)).Metadata[0];
}
export async function meta(s, n, signal, project) {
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
      thumbnail: asset(s, e.thumb),
      overview: e.summary,
      runtimeMinutes: e.duration / 60000,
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
          Played: !!y.viewCount && !y.viewOffset,
          PlaybackPositionTicks: (y.viewOffset || 0) * 10000,
          LastPlayedDate: y.lastViewedAt ? new Date(y.lastViewedAt * 1000).toISOString() : null
        }
      }))
    );
  return result;
}
export async function streams(s, target, signal) {
  if (!s || target?.connectionId !== s.id) return success([]);
  try {
    const x = await item(s, target.itemId, signal);
    return success(
      (x.Media || [])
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
            serverUserState: {
              played: !!x.viewCount,
              positionMs: x.viewOffset || 0,
              durationMs: x.duration || 0,
              updatedAt: x.lastViewedAt * 1000 || null
            },
            behaviorHints: { filename: part.file?.split(/[\\/]/).pop(), videoSize: part.size },
            serverItem: target
          };
        })
    );
  } catch {
    return { status: "error", message: "servers_failure_unreachable" };
  }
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
export async function resolve(s, target, stream, pid, allowDirectPlay = true) {
  if (!s) return { status: "unavailable" };
  const x = await item(s, target.itemId);
  const index = (x.Media || []).findIndex((m) =>
    m.Part?.some((p) => String(p.id) === target.mediaSourceId)
  );
  const part = x.Media?.[index]?.Part?.find((p) => String(p.id) === target.mediaSourceId);
  if (!part) return { status: "unavailable" };
  const convert = s.transcode || !allowDirectPlay;
  const playSessionId = sessionId();
  let url;
  if (convert) {
    const q = new URLSearchParams({
      path: "/library/metadata/" + target.itemId,
      mediaIndex: String(index),
      partIndex: "0",
      protocol: "hls",
      fastSeek: "1",
      directPlay: "0",
      directStream: "0",
      directStreamAudio: "0",
      videoResolution: "1920x1080",
      maxVideoBitrate: "10000",
      videoQuality: "100",
      subtitleSize: "100",
      audioBoost: "100",
      subtitles: "none",
      session: playSessionId,
      "X-Plex-Session-Identifier": playSessionId,
      hasMDE: "1",
      "X-Plex-Client-Profile-Extra":
        "add-transcode-target(type=videoProfile&context=streaming&protocol=hls&container=mpegts&videoCodec=h264&audioCodec=aac&replace=true)"
    });
    for (const [k, v] of Object.entries(headers())) if (k !== "Accept") q.set(k, v);
    const decision = await get(s, universal + "decision?" + q);
    if (!decision || Number(decision.generalDecisionCode) >= 2000)
      throw new Error("Plex declined conversion");
    q.set("X-Plex-Token", s.token);
    url = origin(s) + universal + "start.m3u8?" + q;
  } else url = asset(s, part.key || "/library/parts/" + part.id + "/file");
  if (!url) return { status: "unavailable" };
  const subtitles = subtitleTracks(s, part);
  const playback = {
    ...target,
    profileId: pid,
    playSessionId,
    playMethod: convert ? "Transcode" : "DirectPlay",
    duration: x.duration || x.Media[index].duration,
    origin: origin(s)
  };
  const serverUserState = {
    played: !!x.viewCount && !x.viewOffset,
    positionMs: x.viewOffset || 0,
    durationMs: x.duration || 0,
    updatedAt: x.lastViewedAt * 1000 || null
  };
  return successStream({
    ...stream,
    url,
    subtitles,
    serverUserState,
    serverPlayback: playback,
    raw: { ...stream.raw, subtitles, serverPlayback: playback },
    mimeType: convert ? "application/x-mpegURL" : null
  });
}
function successStream(stream) {
  return { status: "success", stream };
}
async function notify(s, address, path, query, session) {
  if (!s || !s.addresses.includes(address)) throw new Error("Unknown Plex endpoint");
  const ctrl = new AbortController(),
    timer = setTimeout(() => ctrl.abort(), 6500);
  try {
    const h = headers(s.token);
    if (session) h["X-Plex-Session-Identifier"] = session;
    const response = await fetch(address + path + "?" + new URLSearchParams(query), {
      headers: h,
      signal: ctrl.signal,
      redirect: "error",
      cache: "no-store",
      credentials: "omit"
    });
    if (!response.ok) throw new Error("Plex update failed");
  } finally {
    clearTimeout(timer);
  }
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
  try {
    if (time > 0 || !stopped) await notify(s, p.origin, "/:/timeline", q, p.playSessionId);
  } finally {
    if (stopped && p.playMethod === "Transcode")
      await notify(s, p.origin, universal + "stop", { session: p.playSessionId }, p.playSessionId);
  }
}
