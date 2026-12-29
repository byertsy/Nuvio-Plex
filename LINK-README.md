# Nuvio Link 1.2 beta for LG webOS

Unofficial local modification of [NuvioTVSmart 1.9.0](https://github.com/NuvioMedia/NuvioTVSmart), 29 December 2026. GPL v3, see LICENSE. No affiliation with Plex or Nuvio.

## Installation and setup

Install Nuvio-Link-1.2-beta.ipk using webOS Dev Manager on a computer paired with the TV. Its app ID org.local.tvlink upgrades Nuvio Link 1.0 or 1.1. The official Nuvio app is separate. The LG package version is 1.9.2. On a fresh installation choose a local profile, Advanced and Modern.

1. Open Settings → Content & Discovery → Media servers → Plex · Refresh or relink (or Link account). Existing users should relink once to select a Plex Home user.
2. Enter the four characters shown on the TV at https://plex.tv/link on your phone. Handle any two-factor authentication there. Never share the code.
3. Choose a Plex Home user when prompted. For a locked user, enter that user's four-digit Home PIN in the masked TV field. This is separate from account 2FA. A successful link replaces this local profile's server list with reachable servers for that Plex user. Select a server to hide or show its rows.
4. Return Home. Browse films and series from the Plex rows. If a new row is missing, quit and reopen. Relink when addresses, access or libraries change.

## Playback

- Leave each server on Automatic for original-quality Direct Play. If Nuvio detects a supported playback failure it can retry by requesting conversion. Select the server's Playback row for Transcode to force a Plex HLS request capped at 1080p and 10 Mbps, targeting H.264 and AAC. Select again for Automatic. Conversion depends on server capability and account permissions. Relay may have insufficient bandwidth. Conversion can reduce resolution, HDR and audio quality.
- Use the player's subtitle menu to select external text tracks from Plex. Supported candidates include SRT, WebVTT, SSA, ASS and SMI. Styling depends on the webOS player. Image-based PGS and VobSub are excluded.
- Opening details imports watched flags and dated resume positions for that title or its episodes. Playback sends progress to the linked server at start, approximately every ten seconds during playback, pause, resume and stop. Manual watched changes are sent to Plex. No full-library history import or offline retry queue. Different servers keep their own histories.

## Privacy and limits

Use on a trusted TV. The selected Plex user remains linked until disconnected, including after restart. The Home PIN is checked at linking, not on every app launch. Use separate local Nuvio profiles for different household members. Relinking does not erase previous local history or cached images. Local profiles are not a parental lock.

Server tokens are stored in app local storage. Authenticated playback and image URLs can appear in caches or diagnostic logs. Avoid sharing logs or installing untrusted extensions. To retire the build disconnect Plex, remove Nuvio Link from Plex Authorised Devices and uninstall the app to clear local files.

HTTPS only, per-server credentials, single-part media. The app tries local and remote direct endpoints before Relay. Normal Plex access and subscription requirements apply. No Nuvio cloud configuration, upstream automatic updates, external catalogue matching or music libraries.

## Verification and source

Mocked Plex tests use no real credentials. Test on the target LG for network access, 2FA, server conversion, actual subtitle display and watch history persistence. Try a short video, pause after 30 seconds, return to Details, then check the resume position in the official Plex app using the same user. Set Transcode temporarily and look for the conversion in the Plex dashboard if you administer the server.

This source tree includes package and service ID changes, guest startup, disabled upstream updates, settings and Plex media handling. See js/data/mediaserver/plexLink.js and js/ui/screens/settings/plexSettings.js, the media server repository, manual watched and scrobble modules. All changes dated 29 December 2026. Reviewed against the Android TV 1.2.0-beta.11 implementation. Build with Node 24 on Linux using the example configuration.

    npm ci
    node --test plex-link.test.mjs
    npm run package:webos

The generated org.local.tvlink_1.9.2_all.ipk is renamed for distribution.
