import { test } from "node:test";
import assert from "node:assert/strict";
import * as link from "./js/data/mediaserver/plexLink.js";
const store = new Map();
global.localStorage = {
  getItem: (k) => store.get(k) ?? null,
  setItem: (k, v) => store.set(k, v),
  removeItem: (k) => store.delete(k)
};
const json = (data) => new Response(JSON.stringify(data));
const resource = {
  name: "Friend",
  provides: "server",
  clientIdentifier: "friend",
  accessToken: "shared-credential",
  owned: false,
  connections: [
    { uri: "http://insecure.test" },
    { uri: "https://bad.test" },
    { uri: "https://friend.test" }
  ]
};
test("PIN sign-in, server isolation, TV episodes, direct play, disconnect", async () => {
  let count = 0;
  global.fetch = async (url, opts) => {
    const u = new URL(url),
      token = opts.headers["X-Plex-Token"];
    assert.equal(u.protocol, "https:");
    if (u.hostname === "plex.tv" || u.hostname === "clients.plex.tv") {
      if (u.pathname.endsWith("/pins")) {
        assert.equal(opts.method, "POST");
        assert.equal(u.search, "");
        return json({ id: 7, code: "Q7BT", expiresIn: 60 });
      }
      if (u.pathname.endsWith("/pins/7")) return json({ authToken: "temporary" });
      assert.equal(u.hostname, "clients.plex.tv");
      assert.equal(u.searchParams.get("includeRelay"), "1");
      assert.equal(u.searchParams.get("includeIPv6"), "1");
      assert.equal(token, "temporary");
      return json([resource]);
    }
    if (u.pathname === "/identity") {
      assert.equal(token, undefined);
      count++;
      return json({ MediaContainer: { machineIdentifier: u.hostname.split(".")[0] } });
    }
    assert.equal(u.hostname, "friend.test");
    assert.equal(token, "shared-credential");
    if (u.pathname.endsWith("sections"))
      return json({
        MediaContainer: {
          Directory: [
            { key: 1, title: "TV", type: "show" },
            { key: 2, type: "artist" }
          ]
        }
      });
    const episode = {
      ratingKey: "6",
      type: "episode",
      parentIndex: 1,
      index: 2,
      title: "Two",
      Media: [{ Part: [{ id: 1, key: "/library/parts/1/2/file.mp4" }] }]
    };
    const show = { ratingKey: "5", title: "A series", type: "show" };
    return json({
      MediaContainer: {
        Metadata: [u.pathname.endsWith("allLeaves") || u.pathname.endsWith("/6") ? episode : show]
      }
    });
  };
  const codes = [];
  const resources = await link.authorise(
    (c) => codes.push(c),
    () => true
  );
  assert.deepEqual(codes, ["Q7BT", null]);
  const s = await link.discover(resources[0]);
  assert.equal(count, 2);
  assert.equal(s.libraries.length, 1);
  link.save("1", [s]);
  assert.deepEqual(link.servers("2"), []);
  assert(!JSON.stringify([...store]).includes("temporary"));
  const addon = link.plexAddons([s])[0];
  const rows = await link.catalog(s, {
    addonBaseUrl: addon.baseUrl,
    catalogId: "library-1",
    type: "series"
  });
  assert.equal(rows.data.items[0].name, "A series");
  const details = await link.meta(s, "5");
  assert.equal(details.videos[0].id, "server:plex-friend:6");
  assert.equal((await link.streams(s, { connectionId: "other", itemId: "6" })).data.length, 0);
  const stream = (await link.streams(s, { connectionId: s.id, itemId: "6" })).data[0];
  const resolved = await link.resolve(s, stream.clientResolve.mediaServer, stream, "1");
  assert.equal(new URL(resolved.stream.url).origin, "https://friend.test");
  assert.equal(new URL(resolved.stream.url).searchParams.get("X-Plex-Token"), "shared-credential");
  link.save("1", []);
  assert.deepEqual(link.servers("1"), []);
});
test("cancelled link never discovers servers", async () => {
  let active = true;
  global.fetch = async () => json({ id: 9, code: "ABCD" });
  assert.equal(
    await link.authorise(
      () => queueMicrotask(() => (active = false)),
      () => active
    ),
    undefined
  );
});
test("Prefer local HTTPS, then remote direct, then relay. No token before a match", async () => {
  const attempts = [];
  const options = [
    { uri: "https://relay.test", relay: true },
    { uri: "https://direct.test" },
    { uri: "https://local.test", local: true }
  ];
  global.fetch = async (url, opts) => {
    const host = new URL(url).hostname;
    if (url.endsWith("/identity")) {
      attempts.push(host);
      assert.equal(opts.headers["X-Plex-Token"], undefined);
      return json({
        MediaContainer: { machineIdentifier: host === "relay.test" ? "friend" : "other" }
      });
    }
    assert.equal(host, "relay.test");
    assert.equal(opts.headers["X-Plex-Token"], "shared-credential");
    return json({
      MediaContainer: { Directory: [{ key: "3", type: "movie", title: "Shared films" }] }
    });
  };
  const s = await link.discover({ ...resource, connections: options });
  assert.equal(s.relay, true);
  assert.deepEqual(attempts, ["local.test", "direct.test", "relay.test"]);
  assert.equal(await link.discover({ ...resource, accessToken: null }), null);
});
test("Expired code renews, 404 waits and temporary error retries", async (t) => {
  let now = 10000,
    codes = 0,
    polls = 0;
  t.mock.method(Date, "now", () => now);
  const waits = [];
  const real = global.setTimeout;
  t.mock.method(global, "setTimeout", (callback, ms) => {
    if (ms === 10000) return real(callback, ms); // The request timeout.
    waits.push(ms);
    now += ms;
    queueMicrotask(callback);
  });
  global.fetch = async (url, opts) => {
    if (opts.method === "POST") {
      codes++;
      return json({
        id: codes,
        code: codes === 1 ? "A001" : "A002",
        expiresIn: codes === 1 ? 1 : 120
      });
    }
    if (url.includes("/pins/")) {
      polls++;
      if (polls === 1) return new Response("", { status: 404 });
      if (polls === 2) throw new Error("network interruption");
      return json({ authToken: "temporary" });
    }
    return json([resource]);
  };
  const shown = [];
  const found = await link.authorise(
    (c) => shown.push(c),
    () => true
  );
  assert.deepEqual(shown, ["A001", "A002", null]);
  assert.deepEqual(waits, [1000, 2000, 2000, 4000]);
  assert.equal(found.length, 1);
});

test("Home PIN retry, user-specific resources and token isolation", async () => {
  const auth = [];
  global.fetch = async (url, opts) => {
    const u = new URL(url);
    if (u.pathname.endsWith("/pins")) return json({ id: 1, code: "AZ44", expiresIn: 120 });
    if (u.pathname.endsWith("/pins/1")) return json({ authToken: "owner" });
    auth.push(opts.headers["X-Plex-Token"]);
    if (u.pathname.endsWith("/home/users"))
      return json({
        users: [
          { uuid: "one", title: "One" },
          { uuid: "two", title: "Two", protected: true }
        ]
      });
    if (u.pathname.endsWith("/two/switch")) {
      assert.equal(opts.method, "POST");
      if (u.searchParams.get("pin") !== "1234") return new Response(null, { status: 403 });
      return json({ uuid: "two", authToken: "selected" });
    }
    if (u.pathname.endsWith("/resources")) return json([resource]);
    if (u.pathname === "/identity")
      return json({ MediaContainer: { machineIdentifier: u.hostname.split(".")[0] } });
    return json({ MediaContainer: { Directory: [{ type: "movie", key: 1, title: "Movies" }] } });
  };
  let calls = 0;
  const list = await link.authorise(
    () => {},
    () => true,
    (users, error) => {
      assert.equal(users.length, 2);
      assert.equal(!!error, calls > 0);
      return { uuid: "two", pin: ++calls === 1 ? "4321" : "1234" };
    }
  );
  const server = await link.discover(list[0]);
  assert.equal(server.id, "plex-friend.two");
  assert.equal(server.home, "Two");
  assert.equal(calls, 2);
  assert.deepEqual(auth.slice(0, 4), ["owner", "owner", "owner", "selected"]);
  assert.equal(auth.at(-1), "shared-credential");
  link.save("3", [server]);
  assert(!JSON.stringify([...store]).includes("1234"));
  assert(!JSON.stringify(server).includes("selected-token"));
});
test("No silent fallback to owner after Home cancellation", async () => {
  global.fetch = async () => json({ users: [{ uuid: "two", protected: true }] });
  assert.equal(
    await link.selectHome(
      "owner",
      () => null,
      () => true
    ),
    null
  );
});
test("Subtitles, resume, HLS decision and progress reporting", async () => {
  const s = {
    id: "plex-a",
    address: "https://unit.test",
    addresses: ["https://unit.test"],
    token: "test-key"
  };
  const calls = [];
  let failure = false;
  global.fetch = async (url, options) => {
    const u = new URL(url);
    assert.equal(u.origin, s.address);
    assert.equal(options.headers["X-Plex-Token"], s.token);
    calls.push(u);
    if (u.pathname.endsWith("/decision"))
      return json({ MediaContainer: { generalDecisionCode: failure ? 2001 : 1001 } });
    if (u.pathname.includes("/metadata/"))
      return json({
        MediaContainer: {
          Metadata: [
            {
              ratingKey: "10",
              title: "Film",
              type: "movie",
              duration: 900000,
              viewOffset: 42000,
              lastViewedAt: 1700000000,
              Media: [
                {
                  Part: [
                    {
                      id: 3,
                      key: "/library/parts/3/1/film.mp4",
                      Stream: [
                        {
                          streamType: 3,
                          id: 9,
                          key: "/library/streams/9",
                          codec: "srt",
                          languageCode: "eng",
                          title: "English"
                        },
                        { streamType: 3, id: 10, key: "https://elsewhere.test", codec: "srt" },
                        { streamType: 3, id: 11, key: "/library/streams/11", codec: "pgs" }
                      ]
                    }
                  ]
                }
              ]
            }
          ]
        }
      });
    return new Response(null, { status: 204 });
  };
  const target = { connectionId: s.id, itemId: "10", mediaSourceId: "3" };
  const direct = (await link.resolve(s, target, {}, "1")).stream;
  assert.equal(direct.subtitles.length, 1);
  assert.equal(direct.raw.subtitles[0].headers["X-Plex-Token"], s.token);
  assert.equal(direct.serverUserState.positionMs, 42000);
  assert.equal(direct.serverPlayback.playMethod, "DirectPlay");
  const converted = (await link.resolve(s, target, {}, "1", false)).stream;
  const hls = new URL(converted.url);
  assert(hls.pathname.endsWith("/start.m3u8"));
  assert.equal(hls.searchParams.get("directPlay"), "0");
  assert.equal(hls.searchParams.get("session"), calls.at(-1).searchParams.get("session"));
  const p = converted.serverPlayback;
  await link.report(s, p, "start", 42000, false);
  await link.report(s, p, "pause", 50300, true);
  await link.report(s, p, "stop", 50300, true);
  assert.deepEqual(
    calls.slice(-4).map((u) => u.searchParams.get("state")),
    ["playing", "paused", "stopped", null]
  );
  assert.equal(calls.at(-2).searchParams.get("time"), "50300");
  assert(calls.at(-1).pathname.endsWith("/stop"));
  await link.watched(s, "10", true);
  await link.watched(s, "10", false);
  assert.deepEqual(
    calls.slice(-2).map((u) => u.pathname),
    ["/:/scrobble", "/:/unscrobble"]
  );
  failure = true;
  await assert.rejects(link.resolve({ ...s, transcode: true }, target, {}, "1"), /declined/);
});
test("Same Plex machine and film use separate history IDs across Home users", async () => {
  global.fetch = async (url) => {
    if (url.endsWith("/identity")) return json({ MediaContainer: { machineIdentifier: "friend" } });
    if (url.endsWith("/sections"))
      return json({ MediaContainer: { Directory: [{ key: 1, title: "Films", type: "movie" }] } });
    return json({
      MediaContainer: {
        Metadata: [
          {
            ratingKey: "22",
            type: "movie",
            title: "Film",
            lastViewedAt: 1700000000,
            viewOffset: 20000,
            duration: 900000
          }
        ]
      }
    });
  };
  const records = [];
  for (const uuid of ["one", "two"]) {
    const s = await link.discover({ ...resource, home: { uuid, name: uuid } });
    await link.meta(s, "22", null, (card, states) =>
      records.push([card.id, states[0].UserData.PlaybackPositionTicks])
    );
  }
  assert.notEqual(records[0][0], records[1][0]);
  assert.equal(records[1][1], 200000000);
});
