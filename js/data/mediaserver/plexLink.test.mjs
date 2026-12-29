import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";

const store = new Map();
globalThis.localStorage = {
  get length() {
    return store.size;
  },
  key: (index) => [...store.keys()][index] ?? null,
  getItem: (key) => store.get(key) ?? null,
  setItem: (key, value) => void store.set(key, String(value)),
  removeItem: (key) => void store.delete(key)
};

const link = await import("./plexLink.js");
const { sweepPlexTokens } = await import("./plexTokens.js");
const { MediaServerRepository } = await import("./mediaServerRepository.js");
const { MediaServerScrobbleService } = await import("./mediaServerScrobbleService.js");
const { projectServerUserState } = await import("./mediaServerUserState.js");
const { WatchedItemsStore } = await import("../local/watchedItemsStore.js");
const { WatchProgressStore } = await import("../local/watchProgressStore.js");
const { clearProfileLocalData } = await import("../../core/profile/profileLocalDataReset.js");
const { clearAccountLocalData } = await import("../../core/auth/accountLocalDataReset.js");
const { packProfileEnvelope, unpackProfileEnvelope } =
  await import("../../core/storage/profileEnvelopePacking.js");
const { getConsoleDebugEvents } = await import("../../core/diagnostics/consoleDebugBuffer.js");
const { createPlayerScreenMethods35 } =
  await import("../../ui/screens/player/playerScreenMethods-35-play-stream-candidate.js");

const json = (data, status = 200) => new Response(JSON.stringify(data), { status });
const server = (extra = {}) => ({
  id: "plex-a",
  machine: "a",
  name: "Server",
  address: "https://a.test",
  addresses: ["https://a.test"],
  token: "SECRET",
  enabled: true,
  libraries: [{ id: "1", kind: "movie", name: "Films", selected: true }],
  ...extra
});
const film = (extra = {}) => ({
  ratingKey: "9",
  type: "movie",
  title: "Film",
  duration: 6000000,
  viewCount: 1,
  lastViewedAt: 1700000000,
  thumb: "/library/metadata/9/thumb/1",
  art: "/library/metadata/9/art/1",
  Media: [
    { videoCodec: "hevc", Part: [{ id: 3, key: "/library/parts/3/1/film.mkv", Stream: [] }] }
  ],
  ...extra
});
const target = { connectionId: "plex-a", itemId: "9", mediaSourceId: "3" };

function mockPlex(item, videoDecision = "copy") {
  const calls = [];
  globalThis.fetch = async (url) => {
    const u = new URL(url);
    calls.push(u);
    if (!u.pathname.endsWith("/decision")) return json({ MediaContainer: { Metadata: [item] } });
    const Stream = [{ streamType: 1, decision: videoDecision }];
    return json({
      MediaContainer: {
        generalDecisionCode: 1001,
        Metadata: [{ Media: [{ Part: [{ Stream }] }] }]
      }
    });
  };
  return calls;
}

beforeEach(() => store.clear());

test("removing a profile or the account removes its Plex login", () => {
  link.save("1", [server({ token: "KEEP" })]);
  link.save("2", [server()]);
  clearProfileLocalData("2");
  assert.deepEqual(link.servers("2"), []);
  assert.equal(link.servers("1").length, 1);
  clearAccountLocalData();
  assert.deepEqual(link.servers("1"), []);
});

test("disconnecting strips the token from history, encoded links and packed data", () => {
  link.save("1", [server()]);
  const url = "https://a.test/x?X-Plex-Token=SECRET&w=1";
  store.set("watchProgressItems", JSON.stringify([{ contentId: "server:plex-a:9", poster: url }]));
  store.set("someCache", JSON.stringify({ [encodeURIComponent(url)]: 1 }));
  store.set("packed", JSON.stringify(packProfileEnvelope({ profiles: { 1: { poster: url } } })));
  link.save("1", []);
  assert.equal([...store.values()].join().includes("SECRET"), false);
  const packed = unpackProfileEnvelope(JSON.parse(store.get("packed")));
  assert.equal(packed.profiles["1"].poster, "https://a.test/x?X-Plex-Token=&w=1");
  assert.equal(JSON.parse(store.get("watchProgressItems"))[0].contentId, "server:plex-a:9");
});

test("a token another profile still uses is kept, and a relink updates saved artwork", () => {
  link.save("1", [server()]);
  link.save("2", [server()]);
  store.set(
    "watchProgressItems",
    JSON.stringify([{ poster: "https://a.test/?X-Plex-Token=SECRET" }])
  );
  link.save("2", []);
  assert.match(store.get("watchProgressItems"), /Token=SECRET/);
  link.save("1", [server({ token: "RENEWED" })]);
  assert.match(store.get("watchProgressItems"), /Token=RENEWED/);
  sweepPlexTokens();
  assert.match(store.get("watchProgressItems"), /Token=RENEWED/);
});

test("playback failures do not log the token", () => {
  const url = "https://a.test/f.mkv?X-Plex-Token=SECRET";
  console.warn("Playback failed during startup", { url });
  console.error(`Failed ${url}`, new Error(url));
  const logged = JSON.stringify(getConsoleDebugEvents());
  assert.match(logged, /redacted/);
  assert.equal(logged.includes("SECRET"), false);
});

test("rewatching keeps the watched mark and still imports the resume point", async () => {
  const contentId = "server:plex-a:9";
  WatchedItemsStore.upsert({ contentId, contentType: "movie", title: "Film", watchedAt: 1 }, "1");
  const project = (meta, items) => projectServerUserState(meta, items, "1");
  mockPlex(film({ viewOffset: 60000 }));
  await link.meta(server(), "9", undefined, project);
  assert.equal(WatchedItemsStore.listForProfile("1").length, 1);
  assert.equal(WatchProgressStore.listForProfile("1")[0].positionMs, 60000);
  // Marked unwatched in Plex: the local mark still goes.
  mockPlex(film({ viewCount: 0 }));
  await link.meta(server(), "9", undefined, project);
  assert.equal(WatchedItemsStore.listForProfile("1").length, 0);
});

test("conversion keeps the original video when Plex can copy it", async () => {
  const calls = mockPlex(film());
  const { stream } = await link.resolve(server(), target, {}, "1", false);
  const url = new URL(stream.url);
  assert.equal(stream.serverPlayback.playMethod, "DirectStream");
  assert.equal(url.searchParams.get("directStream"), "1");
  assert.equal(url.searchParams.get("videoResolution"), "3840x2160");
  await link.report(server(), stream.serverPlayback, "stop", 0, true);
  assert.ok(calls.at(-1).pathname.endsWith("/universal/stop"));
  assert.equal(calls.at(-1).searchParams.get("session"), url.searchParams.get("session"));
});

test("full conversion is used when Plex would re-encode, on request, and as a last resort", async () => {
  const method = async (s, item, decision, allowCopy) => {
    mockPlex(item, decision);
    const { stream } = await link.resolve(s, target, {}, "1", false, allowCopy);
    const query = new URL(stream.url).searchParams;
    assert.equal(query.get("videoResolution"), "1920x1080");
    return stream.serverPlayback.playMethod;
  };
  assert.equal(await method(server(), film(), "transcode"), "Transcode");
  assert.equal(await method(server({ transcode: true }), film()), "Transcode");
  assert.equal(await method(server({ relay: true }), film()), "Transcode");
  assert.equal(await method(server(), film(), "copy", false), "Transcode");
});

test("an embedded subtitle that is switched on in Plex is burned into a conversion", async () => {
  const item = film();
  item.Media[0].Part[0].Stream = [{ streamType: 3, id: 7, codec: "pgs", selected: true }];
  mockPlex(item);
  const { stream } = await link.resolve(server(), target, {}, "1", false);
  const query = new URL(stream.url).searchParams;
  assert.equal(query.get("subtitles"), "burn");
  assert.equal(query.get("subtitleStreamID"), "7");
});

test("a paused conversion is kept alive for a limited time, direct play is not", async (t) => {
  t.mock.timers.enable({ apis: ["setInterval"] });
  const events = [];
  t.mock.method(MediaServerRepository, "report", async (_playback, event, _position, paused) => {
    events.push([event, paused]);
  });
  const settle = () => new Promise((resolve) => setImmediate(resolve));
  const context = (playMethod) => ({
    positionMs: 5000,
    serverPlayback: { ...target, profileId: "1", playSessionId: playMethod, playMethod }
  });
  MediaServerScrobbleService.start(context("Transcode"));
  MediaServerScrobbleService.pause(context("Transcode"));
  t.mock.timers.tick(60000);
  await settle();
  assert.deepEqual(events.slice(1), [
    ["pause", true],
    ["keepalive", true],
    ["keepalive", true]
  ]);
  t.mock.timers.tick(3 * 60 * 60 * 1000);
  await settle();
  assert.equal(events.filter(([event]) => event === "keepalive").length, 120);
  MediaServerScrobbleService.start(context("DirectPlay"));
  MediaServerScrobbleService.pause(context("DirectPlay"));
  await settle();
  events.length = 0;
  t.mock.timers.tick(120000);
  await settle();
  assert.deepEqual(events, []);
  MediaServerScrobbleService.stop(context("DirectPlay"));
  await settle();
});

test("the keepalive tells Plex both the paused state and that the conversion is in use", async () => {
  const calls = mockPlex(film());
  const { stream } = await link.resolve(server(), target, {}, "1", false);
  calls.length = 0;
  await link.report(server(), stream.serverPlayback, "keepalive", 5000, true);
  assert.equal(calls[0].searchParams.get("state"), "paused");
  assert.ok(calls[1].pathname.endsWith("/universal/ping"));
});

test("the player tries a full conversion after the copied video fails, then stops", (t) => {
  const reports = t.mock.method(MediaServerRepository, "report", async () => {});
  const attempts = [];
  const { tryServerPlaybackFallback } = createPlayerScreenMethods35();
  const screen = {
    activePlaybackUrl: "https://a.test/v",
    getPlaybackCurrentSeconds: () => 5,
    playStreamCandidate: (_candidate, options) => attempts.push(options.allowDirectStream)
  };
  const attempt = (playMethod) =>
    tryServerPlaybackFallback.call(screen, {
      clientResolve: { mediaServer: target },
      serverPlayback: { ...target, playMethod }
    });
  assert.equal(attempt("DirectPlay"), true);
  assert.equal(attempt("DirectStream"), true);
  assert.equal(attempt("Transcode"), false);
  assert.deepEqual(attempts, [true, false]);
  assert.equal(reports.mock.callCount(), 1);
});

test("artwork is requested at the size a TV needs", async () => {
  mockPlex(film());
  const result = await link.catalog(server(), { catalogId: "library-1", type: "movie" });
  const poster = new URL(result.data.items[0].poster);
  assert.equal(poster.pathname, "/photo/:/transcode");
  assert.equal(poster.searchParams.get("url"), "/library/metadata/9/thumb/1");
  assert.equal(poster.searchParams.get("height"), "600");
});

test("an expired login asks for a relink instead of saying unreachable", async () => {
  const s = server();
  globalThis.fetch = async () => json({}, 401);
  const result = await link.catalog(s, { catalogId: "library-1", type: "movie" });
  assert.equal(result.message, "servers_failure_auth");
  await assert.rejects(link.meta(s, "9"), /servers_failure_auth/);
  assert.equal(link.needsRelink(s), true);
  mockPlex(film());
  await link.catalog(s, { catalogId: "library-1", type: "movie" });
  assert.equal(link.needsRelink(s), false);
});

test("a relink keeps a server that is switched off but drops one that refuses access", async () => {
  const resource = {
    clientIdentifier: "a",
    accessToken: "RENEWED",
    connections: [{ uri: "https://new.test", local: true }]
  };
  const saved = server({ transcode: true });
  globalThis.fetch = async () => {
    throw new Error("network");
  };
  const kept = await link.refresh(resource, [saved]);
  assert.equal(kept.online, false);
  assert.equal(kept.server.token, "RENEWED");
  assert.equal(kept.server.transcode, true);
  assert.deepEqual(kept.server.addresses, ["https://new.test", "https://a.test"]);
  const unknown = await link.refresh({ ...resource, name: "Den" }, []);
  assert.deepEqual(unknown, { server: null, online: false, problem: "Den: connection failed." });
  globalThis.fetch = async (url) =>
    String(url).endsWith("/identity")
      ? json({ MediaContainer: { machineIdentifier: "a" } })
      : json({}, 403);
  const refused = await link.refresh({ ...resource, name: "Den" }, [saved]);
  assert.deepEqual(refused, { server: null, online: false, problem: "Den: refused access." });
});

test("linked Plex servers are listed in the Library tab", () => {
  link.save("1", [server()]);
  assert.deepEqual(
    MediaServerRepository.allServers().map((entry) => entry.id),
    ["plex-a"]
  );
});
