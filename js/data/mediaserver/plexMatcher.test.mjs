import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";

globalThis.localStorage = { getItem: () => null, setItem() {}, removeItem() {} };
const link = await import("./plexLink.js");
const { forgetPlexMatches, plexExternalIds } = await import("./plexMatcher.js");

const server = {
  id: "plex-a",
  name: "Home",
  machine: "a",
  address: "https://a.test",
  addresses: ["https://a.test"],
  token: "t",
  enabled: true,
  libraries: [
    { id: "1", kind: "movie", name: "Films" },
    { id: "2", kind: "movie", name: "4K" },
    { id: "3", kind: "series", name: "TV" }
  ]
};
const media = (id) => [{ container: "mkv", Part: [{ id, key: `/library/parts/${id}/1/f.mkv` }] }];
const guids = (...ids) => ids.map((id) => ({ id }));

let calls;
// `sections` maps a library id to (query) => items. Everything else is by rating key.
function plex(sections, items = {}, leaves = {}) {
  calls = [];
  globalThis.fetch = async (url) => {
    const u = new URL(url);
    calls.push(u);
    const section = /^\/library\/sections\/(\d+)\/all$/.exec(u.pathname);
    const episodes = /^\/library\/metadata\/(\d+)\/allLeaves$/.exec(u.pathname);
    const one = /^\/library\/metadata\/(\d+)$/.exec(u.pathname);
    const Metadata = section
      ? sections[section[1]](u.searchParams)
      : episodes
        ? leaves[episodes[1]]
        : [items[one[1]]];
    if (!Metadata) return new Response("", { status: 500 });
    return Response.json({ MediaContainer: { totalSize: Metadata.length, Metadata } });
  };
}
const find = (type, videoId, about) =>
  link.streams(server, null, undefined, {
    type,
    videoId,
    describe: async () => ({ ids: {}, title: "", year: null, ...about })
  });
const matrix = { ids: { imdb: "tt0133093" }, title: "The Matrix", year: 1999 };
const film = (ratingKey, ...ids) => ({
  ratingKey,
  type: "movie",
  title: "The Matrix",
  Guid: guids(...ids)
});

beforeEach(forgetPlexMatches);

test("a film from another catalogue is found in every library that has it", async () => {
  plex(
    {
      1: () => [film("10", "imdb://tt0133093"), film("11", "imdb://tt9999999")],
      2: () => [film("20", "imdb://tt0133093", "tmdb://603")]
    },
    {
      10: { ...film("10"), Media: media(100) },
      20: { ...film("20"), Media: media(200) }
    }
  );
  const { data } = await find("movie", "tt0133093", matrix);
  assert.deepEqual(
    data.map((stream) => stream.clientResolve.mediaServer),
    [
      { connectionId: "plex-a", itemId: "10", mediaSourceId: "100" },
      { connectionId: "plex-a", itemId: "20", mediaSourceId: "200" }
    ]
  );
  assert.equal(calls[0].searchParams.get("title"), "The Matrix");
  assert.equal(calls[0].searchParams.get("includeGuids"), "1");
  const before = calls.length;
  await find("movie", "tt0133093", matrix);
  assert.equal(calls.length - before, 2, "a found title is not searched for again");
});

test("the same title with another id is never offered", async () => {
  plex({ 1: () => [film("11", "imdb://tt9999999")], 2: () => [film("12")] });
  assert.deepEqual(await find("movie", "tt0133093", matrix), { status: "success", data: [] });
});

test("a differently spelled title is found by year", async () => {
  const other = { ...film("10", "imdb://tt0133093"), title: "Matrix" };
  plex(
    { 1: (query) => (query.get("title") ? [] : [other]), 2: () => [] },
    { 10: { ...other, Media: media(100) } }
  );
  assert.equal((await find("movie", "tt0133093", matrix)).data.length, 1);
  assert.ok(calls.some((u) => u.searchParams.get("year") === "1998,1999,2000"));
});

test("one failing library does not hide a match, but a full failure is reported", async () => {
  const items = { 20: { ...film("20"), Media: media(200) } };
  plex({ 1: () => null, 2: () => [film("20", "imdb://tt0133093")] }, items);
  assert.equal((await find("movie", "tt0133093", matrix)).data.length, 1);
  forgetPlexMatches();
  plex({ 1: () => null, 2: () => null });
  assert.equal((await find("movie", "tt0133093", matrix)).status, "error");
});

test("an episode is matched by its show, season and number", async () => {
  const show = { ratingKey: "30", type: "show", title: "Show", Guid: guids("tvdb://77") };
  const episode = (ratingKey, parentIndex, index) => ({ ratingKey, parentIndex, index });
  plex(
    { 3: () => [show] },
    { 32: { ratingKey: "32", type: "episode", title: "Two", Media: media(320) } },
    { 30: [episode("31", 1, 1), episode("32", 1, 2), episode("33", 2, 2)] }
  );
  const about = { ids: { imdb: "tt5", tvdb: "77" }, title: "Show" };
  const { data } = await find("series", "tt5:1:2", about);
  assert.deepEqual(
    data.map((stream) => stream.serverItem.itemId),
    ["32"]
  );
  assert.equal((await find("series", "tt5:1:9", about)).data.length, 0);
  assert.equal((await find("series", "tt5", about)).data.length, 0);
});

test("ids are read from current and older Plex libraries, others are ignored", async () => {
  assert.deepEqual(plexExternalIds({ Guid: guids("imdb://tt1", "tmdb://2", "tvdb://3") }), {
    imdb: "tt1",
    tmdb: "2",
    tvdb: "3"
  });
  const legacy = (guid) => plexExternalIds({ guid });
  assert.deepEqual(legacy("com.plexapp.agents.imdb://tt1?lang=en"), { imdb: "tt1" });
  assert.deepEqual(legacy("com.plexapp.agents.themoviedb://2?lang=en"), { tmdb: "2" });
  assert.deepEqual(legacy("plex://movie/5d77"), {});
  plex({});
  assert.deepEqual((await find("movie", "kitsu:1", {})).data, []);
  assert.equal(calls.length, 0);
});

test("Plex is offered as a source for titles from any catalogue", () => {
  const stream = link.plexAddons([server])[0].resources.find((entry) => entry.name === "stream");
  assert.equal(stream.idPrefixes, undefined);
  assert.deepEqual(stream.types, ["movie", "series"]);
});
