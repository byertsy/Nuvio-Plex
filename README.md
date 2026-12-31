# Byertsy webOS Homebrew repository

Open **Homebrew Channel → Settings → Repositories → Add repository** and save this URL. Leave the default repository enabled.

```text
https://raw.githubusercontent.com/byertsy/Nuvio-Plex/homebrew/apps.json
```

Return to the catalogue and select **Nuvio Link**. If the list is stale, close Homebrew Channel and open it again.

## Nuvio Link 1.2.3 beta

[Source and installation notes](https://github.com/byertsy/Nuvio-Plex/blob/49260c26c3a3c8b5490b1e817c77acaa53e60d88/LINK-README.md) · [Direct IPK](https://raw.githubusercontent.com/byertsy/Nuvio-Plex/49260c26c3a3c8b5490b1e817c77acaa53e60d88/installer/Nuvio-Link-1.2.3-beta.ipk)

The LG package ID is `org.local.tvlink` and its update version is **1.9.5**. It upgrades earlier Nuvio Link builds alongside the official Nuvio app. This is an independent beta, unaffiliated with Nuvio, Plex or LG.

After installation open Settings → Content & Discovery → Media servers → Plex. Link using [plex.tv/link](https://plex.tv/link). Authorise only a code displayed by your own TV. The selected Plex user stays linked and server tokens are stored locally. Disconnect before handing over the TV. Avoid sharing logs.

## Publishing updates

This branch holds the catalogue. The installer URL is pinned to a reviewed commit so its bytes remain stable. For each new release check the IPK control data and appinfo.json, keep the same application ID, increment the webOS version, then update the source link, installer URL, size in bytes and SHA-256 in apps.json together. Do not replace a binary under an existing version. Homebrew Channel checks the package version and offers manual installation of published updates.

Glasshouse add-ons require Glasshouse registration. See [Compact Inputs](https://github.com/byertsy/glasshouse-input) for its separate installation process.
