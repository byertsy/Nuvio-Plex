// Unofficial Nuvio Link extension, GPL-3.0.
// Finds a title opened from an ordinary Nuvio row (tt0133093, tmdb:603) in Plex.
// Title and year only narrow the search. A shared database id decides the match.
import { watchedExternalIds, externalIdsMatch } from "./serverWatchedMatcher.js";

const PAGE_SIZE = 200;
const MAX_ENTRIES_PER_YEAR = 1000;
const REMEMBER_MS = 10 * 60 * 1000;
const MAX_REMEMBERED = 200;
const remembered = new Map();
export const forgetPlexMatches = () => remembered.clear();

const LEGACY_AGENTS = {
  imdb: "imdb",
  themoviedb: "tmdb",
  tmdb: "tmdb",
  thetvdb: "tvdb",
  tvdb: "tvdb",
  thetvdbdvdorder: "tvdb"
};

/** Ids from Plex's Guid list, or from the single guid that older libraries keep. */
export function plexExternalIds(item) {
  const ids = {};
  for (const { id } of item.Guid || []) {
    const match = /^(imdb|tmdb|tvdb):\/\/([^/?]+)/i.exec(id || "");
    if (match) ids[match[1].toLowerCase()] ??= match[2];
  }
  const legacy = /^com\.plexapp\.agents\.([a-z0-9]+):\/\/([^/?]+)/i.exec(item.guid || "");
  const name = legacy && LEGACY_AGENTS[legacy[1].toLowerCase()];
  if (name) ids[name] ??= legacy[2];
  return watchedExternalIds({ ids });
}

export function parseTitleRequest(videoId) {
  const match = /^(tt\d+|(?:tmdb|tvdb):\d+)(?::(\d+):(\d+))?$/i.exec(String(videoId || ""));
  if (!match) return null;
  return {
    id: match[1],
    season: match[2] == null ? null : Number(match[2]),
    episode: match[3] == null ? null : Number(match[3])
  };
}

/**
 * Rating keys of every copy of the title, for example one in a 4K library and one
 * in an HD library. `get` reads a path from the server, `describe` returns
 * { ids, title, year } for the request.
 */
export async function findPlexTitles({ server, type, id, get, describe }) {
  const libraries = server.libraries.filter((library) => library.kind === type);
  if (!libraries.length) return [];
  const key = JSON.stringify([server.id, type, id.toLowerCase()]);
  const known = remembered.get(key);
  if (known && Date.now() - known.at < REMEMBER_MS) return known.found;

  const { ids, title, year } = await describe(id);
  if (!Object.keys(ids).length) return [];
  const read = (library, extra, start = 0) =>
    get(
      "/library/sections/" +
        encodeURIComponent(library.id) +
        "/all?" +
        new URLSearchParams({
          type: type === "movie" ? "1" : "2",
          includeGuids: "1",
          excludeElements: "Media,Genre,Country,Director,Writer,Role",
          excludeFields: "summary,tagline",
          "X-Plex-Container-Start": String(start),
          "X-Plex-Container-Size": String(PAGE_SIZE),
          ...extra
        })
    );
  // One broken library must not hide a match in another.
  let failure = null;
  const search = async (load) => {
    const results = await Promise.allSettled(libraries.map(load));
    const matches = new Set();
    for (const result of results) {
      if (result.status === "rejected") failure = result.reason;
      else
        for (const item of result.value)
          if (externalIdsMatch(ids, plexExternalIds(item))) matches.add(String(item.ratingKey));
    }
    return [...matches];
  };

  let found = [];
  if (title)
    found = await search(async (library) => (await read(library, { title })).Metadata || []);
  // The two catalogues may spell or translate a title differently.
  if (!found.length && year)
    found = await search(async (library) => {
      const items = [];
      while (items.length < MAX_ENTRIES_PER_YEAR) {
        const page = await read(
          library,
          { year: [year - 1, year, year + 1].join(",") },
          items.length
        );
        const entries = page.Metadata || [];
        items.push(...entries);
        if (!entries.length || items.length >= Number(page.totalSize || 0)) break;
      }
      return items;
    });
  if (!found.length && failure) throw failure;
  // A miss is asked again next time: the film may just have been added.
  if (found.length) {
    if (remembered.size >= MAX_REMEMBERED) remembered.delete(remembered.keys().next().value);
    remembered.set(key, { at: Date.now(), found });
  }
  return found;
}
