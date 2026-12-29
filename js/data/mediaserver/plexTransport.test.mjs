import assert from "node:assert/strict";
import http from "node:http";
import { createRequire } from "node:module";
import { afterEach, test } from "node:test";

const store = new Map();
globalThis.localStorage = {
  getItem: (key) => store.get(key) ?? null,
  setItem: (key, value) => void store.set(key, String(value)),
  removeItem: (key) => void store.delete(key)
};
const { plexFetch, isPlexDirectAccessBlocked } = await import("./plexTransport.js");
const link = await import("./plexLink.js");
const { createPluginHttpServer } = createRequire(import.meta.url)(
  "../../../services/plugin-http.cjs"
);

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
  delete globalThis.webOS;
});

// A browser reports a reply it may not read exactly like a failed connection.
const refuseDirect = () => {
  const urls = [];
  globalThis.fetch = async (url) => {
    urls.push(url);
    throw new TypeError("Failed to fetch");
  };
  return urls;
};
// Stands in for the TV's message bus and its background service.
const withService = (handler) => {
  const calls = [];
  globalThis.webOS = {
    service: {
      request(_service, { method, parameters, onSuccess, onFailure }) {
        calls.push({ method, ...parameters });
        Promise.resolve(handler(parameters)).then(onSuccess, onFailure);
        return { cancel() {} };
      }
    }
  };
  return calls;
};
const reply = (data, status = 200) => ({
  returnValue: true,
  status,
  body: JSON.stringify(data)
});

test("a blocked server is reached through the service, which is then used directly", async () => {
  const direct = refuseDirect();
  const calls = withService(() => reply({ ok: 1 }));
  const url = "https://blocked.test/identity";
  assert.equal(isPlexDirectAccessBlocked(url), false);
  const first = await plexFetch(url, { headers: { "X-Plex-Token": "t" }, timeoutMs: 1000 });
  assert.equal(first.text, '{"ok":1}');
  assert.equal(calls[0].redirect, "error");
  assert.equal(calls[0].headers["X-Plex-Token"], "t");
  await plexFetch(url, { timeoutMs: 1000 });
  assert.equal(direct.length, 1);
  assert.equal(calls.length, 2);
  assert.equal(isPlexDirectAccessBlocked("https://blocked.test/video/start.m3u8?x=1"), true);
});

test("the service is not used when the direct request is answered or times out", async () => {
  const calls = withService(() => reply({}));
  globalThis.fetch = async () => new Response("no", { status: 401 });
  assert.equal((await plexFetch("https://open.test/", { timeoutMs: 1000 })).status, 401);
  globalThis.fetch = (_url, { signal }) =>
    new Promise((_, reject) => signal.addEventListener("abort", () => reject(new Error("abort"))));
  await assert.rejects(
    plexFetch("https://slow.test/", { timeoutMs: 20 }),
    (error) => error.reason === "timeout"
  );
  assert.equal(calls.length, 0);
});

test("a failing service is not remembered as the working route", async () => {
  refuseDirect();
  withService(() => Promise.reject({ returnValue: false, errorText: "ECONNREFUSED" }));
  await assert.rejects(
    plexFetch("https://down.test/", { timeoutMs: 1000 }),
    (error) => error.reason === "network"
  );
  assert.equal(isPlexDirectAccessBlocked("https://down.test/"), false);
});

test("linking and browsing work when every direct Plex request is blocked", async () => {
  refuseDirect();
  withService(({ url }) => {
    const { pathname } = new URL(url);
    if (pathname === "/identity") return reply({ MediaContainer: { machineIdentifier: "m" } });
    if (pathname === "/library/sections")
      return reply({ MediaContainer: { Directory: [{ key: 1, title: "Films", type: "movie" }] } });
    return reply({ MediaContainer: { totalSize: 1, Metadata: [{ ratingKey: 5, type: "movie" }] } });
  });
  const { server, online } = await link.refresh(
    {
      name: "Home",
      clientIdentifier: "m",
      accessToken: "t",
      connections: [{ uri: "https://home.test", local: true }]
    },
    []
  );
  assert.equal(online, true);
  const rows = await link.catalog(server, { catalogId: "library-1", type: "movie" });
  assert.equal(rows.data.items.length, 1);
  await link.watched(server, "5", true);
});

test("dead addresses are tried together and do not hide a working one", async () => {
  let open = 0;
  let most = 0;
  globalThis.fetch = async (url) => {
    const { hostname, pathname } = new URL(url);
    if (pathname === "/identity") {
      most = Math.max(most, ++open);
      await new Promise((resolve) => setTimeout(resolve, 5));
      open -= 1;
      if (hostname !== "wan.test") throw new TypeError("Failed to fetch");
      return new Response('{"MediaContainer":{"machineIdentifier":"m"}}');
    }
    return new Response('{"MediaContainer":{"Directory":[{"key":1,"title":"F","type":"movie"}]}}');
  };
  const connections = ["a", "b", "c", "wan"].map((name) => ({
    uri: `https://${name}.test`,
    local: name !== "wan"
  }));
  const server = await link.discover({ clientIdentifier: "m", accessToken: "t", connections });
  assert.equal(server.address, "https://wan.test");
  assert.equal(most, 4);
});

test("the network service refuses a redirect when asked, so the token stays put", async () => {
  const seen = [];
  const plex = http.createServer((request, response) => {
    seen.push(request.url);
    response.writeHead(302, { Location: "/elsewhere" });
    response.end();
  });
  const service = createPluginHttpServer({ port: 0, logger: null });
  const listen = (server) =>
    new Promise((resolve) =>
      server.listen(0, "127.0.0.1", () => resolve(`http://127.0.0.1:${server.address().port}`))
    );
  const [plexUrl, serviceUrl] = [await listen(plex), await listen(service)];
  try {
    const response = await realFetch(`${serviceUrl}/fetch`, {
      method: "POST",
      body: JSON.stringify({ requestId: "r1", url: `${plexUrl}/identity`, redirect: "error" })
    });
    const result = await response.json();
    assert.equal(result.returnValue, false);
    assert.match(result.errorText, /Redirect refused/);
    assert.deepEqual(seen, ["/identity"]);
  } finally {
    plex.closeAllConnections();
    service.closeAllConnections();
    plex.close();
    service.close();
  }
});

test("a converted video uses the TV player when scripts cannot read the server", async () => {
  const { Platform } = await import("../../platform/index.js");
  const { createPlayerControllerMethods12 } =
    await import("../../core/player/playerControllerMethods-12-get-playback-engine-candidates.js");
  const previous = Platform.current;
  const { isWebOS, getWebOsMajorVersion } = Platform;
  Platform.isWebOS = () => true;
  Platform.getWebOsMajorVersion = () => 6;
  try {
    const engines = (url) =>
      createPlayerControllerMethods12().getPlaybackEngineCandidates.call(
        {
          isLikelyHlsMimeType: () => true,
          isLikelyDashMimeType: () => false,
          getPlatformAvplayEngineName: () => "avplay",
          isLivePlaybackItemType: () => false,
          canUseAvPlay: () => false,
          shouldPreferTvNativePipeline: () => false,
          canUseHlsJs: () => true,
          canUseDashJs: () => false,
          canPlayNatively: () => true
        },
        url,
        "application/x-mpegURL"
      );
    refuseDirect();
    withService(() => reply({}));
    await plexFetch("https://video.test/identity", { timeoutMs: 1000 });
    assert.equal(engines("https://video.test/start.m3u8")[0], "native-hls");
    assert.equal(engines("https://other.test/start.m3u8")[0], "hls.js");
  } finally {
    Object.assign(Platform, { current: previous, isWebOS, getWebOsMajorVersion });
  }
});
