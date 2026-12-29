# Nuvio-Plex

**Nuvio Link 1.2 beta** adds Plex to the LG webOS edition of Nuvio. This unofficial build installs alongside the official app as `org.local.tvlink`. Its webOS package version is 1.9.2.

[Installation and privacy notes](LINK-README.md) · [Plex implementation](js/data/mediaserver/plexLink.js) · [Settings](js/ui/screens/settings/plexSettings.js) · [Tests](plex-link.test.mjs)

## Review the changes

The history separates an upstream snapshot, the Plex integration and the installer. Review the integration commit to see the changes without the upstream import or installer binaries.

- **Sign-in and profiles.** Check short-code expiry, Plex Home PIN retry, user-specific tokens, disconnect behaviour and isolation between local profiles.
- **Connections.** Check HTTPS endpoint selection, server identity checks, and fallback from direct connections to Relay.
- **Player.** Check playback fallback, HLS session cleanup, authenticated subtitle loading, progress reporting and manual watched changes. The integration points are in [mediaServerRepository.js](js/data/mediaserver/mediaServerRepository.js), [manualServerWatched.js](js/data/mediaserver/manualServerWatched.js) and [mediaServerScrobbleService.js](js/data/mediaserver/mediaServerScrobbleService.js).
- **Privacy.** Server tokens persist in local storage. Playback and image URLs can contain credentials. A linked Home profile remains accessible after restart. Do not share raw logs or screenshots containing codes.

Run the focused tests from the repository root with Node 24. These tests use simulated Plex responses and require no credentials or npm install.

```sh
node --test plex-link.test.mjs
```

The packaged UI was exercised in Chromium against simulated servers. Live Plex authentication, remote access, server conversion and LG hardware playback still need testing.

## Install the beta

Download and extract the complete repository or clone it. With Node 24, run the following from the root.

```sh
node installer/assemble.mjs
```

The script joins three parts locally, verifies SHA-256 and writes `installer/Nuvio-Link-1.2-beta.ipk`. Install that single file with webOS Dev Manager. In Nuvio Link open **Settings → Content & Discovery → Media servers → Plex**. Link or relink at [plex.tv/link](https://plex.tv/link) and choose a Home user if prompted.

Installer SHA-256 is `76ce2a9dd7732a0dfc166c827c0ebd0e9fd7c928b5b809a10bc07bef3c23c136`.

## Build and provenance

Use Node 24 on Linux. Run `npm ci` followed by `npm run package:webos`. The distributed beta was packaged with the LG CLI's `--no-minify` option on the already bundled application and services. See [build notes](LINK-README.md).

Based on [NuvioTVSmart 1.9.0](https://github.com/NuvioMedia/NuvioTVSmart/tree/b46cb504adb63913132e88be88be7b76681cb34e). See the [original README](UPSTREAM.md) and [GPL licence](LICENSE). Original upstream workflows are archived in `upstream-workflows/` to avoid running upstream release jobs in this independent repository. This project is unaffiliated with Plex and Nuvio.
