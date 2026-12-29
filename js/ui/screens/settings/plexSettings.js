// Unofficial Nuvio Link extension, GPL-3.0, 29 December 2026.
import {
  servers,
  save,
  authorise,
  refresh,
  needsRelink
} from "../../../data/mediaserver/plexLink.js";
import { HomeCatalogSnapshotStore } from "../../../data/local/homeCatalogSnapshotStore.js";
import { MediaServerRepository } from "../../../data/mediaserver/mediaServerRepository.js";
export function plexSettings(ui, pid, current) {
  let html = "";
  const list = servers(pid);
  const row = (name, title, value, subtitle, action) => {
    const focusKey = "mediaServers:plex" + name;
    ui.actionMap.set(focusKey, action);
    html += ui.renderActionRow({ focusKey, title, value, subtitle });
  };
  const commit = (next) => {
    save(pid, next);
    MediaServerRepository.changed();
  };
  const job = ui.linkJob;
  if (job && job.pid === pid) {
    if (job.users) {
      for (const u of job.users) {
        row(
          "Home" + u.uuid,
          u.name,
          u.locked ? "PIN" : "Select",
          job.error || "Choose a Plex Home user",
          () => {
            if (!u.locked) return job.answer({ uuid: u.uuid });
            ui.openTextDialog({
              title: "Plex Home PIN",
              subtitle: u.name,
              secret: true,
              value: "",
              inputType: "password",
              placeholder: "Four digits",
              returnFocusKey: "mediaServers:plexLink",
              onSubmit: (pin) => {
                job.answer?.({ uuid: u.uuid, pin });
              }
            });
          }
        );
      }
      row("Link", "Cancel", "", "Return to media servers", () => {
        ui.linkJob = null;
        job.answer?.(null);
      });
      return html;
    }
    row(
      "Link",
      job.code ? "Enter this code at plex.tv/link" : job.message,
      job.code || "",
      job.code
        ? "Sign in on your phone. Complete two-factor authentication if asked. Select here to cancel."
        : "Select to cancel",
      () => {
        ui.linkJob = null;
      }
    );
    return html;
  }
  row(
    "Link",
    list.length ? "Plex · Refresh or relink" : "Plex · Link account",
    "plex.tv/link",
    ui.linkStatus || "Add your own and shared movie and TV libraries with a four-character code.",
    () => {
      const work = { pid, message: "Requesting a Plex code…" };
      ui.linkJob = work;
      const active = () => current() && ui.linkJob === work;
      const redraw = () => ui.render({ refreshModel: false });
      (async () => {
        try {
          const resources = await authorise(
            (code) => {
              work.code = code;
              work.message = "Checking secure server connections…";
              void redraw();
            },
            active,
            (users, error) =>
              new Promise((resolve) => {
                if (!active()) return resolve(null);
                work.users = users;
                work.error = error;
                const timer = setInterval(() => {
                  if (!active()) work.answer?.(null);
                }, 500);
                work.answer = (value) => {
                  clearInterval(timer);
                  work.users = null;
                  work.answer = null;
                  ui.contentFocusKey = "mediaServers:plexLink";
                  resolve(value);
                };
                ui.contentFocusKey = "mediaServers:plexHome" + users[0].uuid;
                void redraw();
              })
          );
          if (!active()) return;
          const results = await Promise.all(resources.map((s) => refresh(s, list)));
          if (!active()) return;
          const linked = results.filter((entry) => entry.server);
          const online = results.filter((entry) => entry.online).length;
          const problems = results.map((entry) => entry.problem).filter(Boolean);
          if (linked.length) {
            commit(linked.map((entry) => entry.server));
            void HomeCatalogSnapshotStore.clearProfile(pid);
            const kept = linked.length - online;
            ui.linkStatus = [
              online + " of " + resources.length + " servers connected.",
              kept ? "Kept " + kept + " that did not answer." : "",
              ...problems,
              "Return Home to browse."
            ]
              .filter(Boolean)
              .join(" ");
          } else
            ui.linkStatus = problems.length
              ? "No server could be used. " + problems.join(" ")
              : "This Plex user has no servers. Check Plex access and try again.";
        } catch (e) {
          if (active())
            ui.linkStatus =
              e.message === "Code expired"
                ? "Code expired. Select to retry."
                : "Could not link. Check your network and try again. " +
                  (/^HTTP \d+$/.test(e.message) ? e.message : "");
        } finally {
          if (active()) {
            ui.linkJob = null;
            await redraw();
          }
        }
      })();
    }
  );
  for (const s of list) {
    row(
      s.id,
      s.name,
      s.enabled ? "On" : "Off",
      (s.home ? s.home + " · " : "") +
        (s.owned ? "Owned" : "Shared") +
        (s.relay ? " · Relay" : "") +
        (needsRelink(s) ? " · Sign-in expired, relink above" : "") +
        " · " +
        s.libraries.map((l) => l.name).join(", ") +
        " · Select to toggle",
      () => commit(list.map((x) => (x.id === s.id ? { ...x, enabled: !x.enabled } : x)))
    );
    if (s.enabled)
      row(
        "Mode" + s.id,
        s.name + " · Playback",
        s.transcode ? "Transcode" : "Automatic",
        s.transcode
          ? "Always convert to H.264 and AAC up to 1080p. Select for Automatic."
          : "Play the original, converting only if the TV cannot. Select to always convert.",
        () => commit(list.map((x) => (x.id === s.id ? { ...x, transcode: !x.transcode } : x)))
      );
  }
  if (list.length)
    row("Remove", "Disconnect Plex", "", "Forget all linked Plex servers on this profile", () => {
      commit([]);
      void HomeCatalogSnapshotStore.clearProfile(pid);
      ui.linkStatus = "Disconnected. You can also revoke Nuvio Link in Plex Authorised Devices.";
      ui.contentFocusKey = "mediaServers:plexLink";
    });
  return html;
}
