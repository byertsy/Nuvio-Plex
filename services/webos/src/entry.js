// Keep the Node 8 media bundle out of the Node 0.12 maintenance process.
if (process.versions.node.split(".")[0] === "0") {
  var Service = require("webos-service");
  var service = new Service("org.local.tvlink.service");
  require("./devModeRenewalService").registerDevModeRenewalCommands(service);
  require("./appUpdateService").registerAppUpdateCommands(service);
} else {
  require("./media-service.js");
}
