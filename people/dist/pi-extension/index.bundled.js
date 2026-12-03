// people/src/extension.ts
var PACKAGE_VERSION = "0.0.1";
function peopleExtension(pi) {
  pi.on("session_start", async (_event, ctx) => {
    console.log(
      `[vclaw-people] extension loaded (v${PACKAGE_VERSION})${ctx.hasUI ? "" : " [headless]"}`
    );
  });
  pi.registerCommand("vclaw-people", {
    description: "Report the People package version and loopback UI server status",
    handler: async (_args, ctx) => {
      ctx.ui.notify(
        `vclaw-people v${PACKAGE_VERSION}: no loopback UI server is configured in this seed \u2014 the UI server ships in S2. This command reports status only.`
      );
    }
  });
}
export {
  peopleExtension as default
};
