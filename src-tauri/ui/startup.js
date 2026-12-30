const byId = (id) => document.getElementById(id);
const invoke = (command) => window.__TAURI__.core.invoke(command);
const stages = {
  "checking-settings": "Checking settings",
  "starting-outbeat": "Starting Outbeat",
  "upgrading-data": "Upgrading your data. This can take a few minutes.",
  opening: "Opening",
};

function render({ stage, message }) {
  const failed = stage === "error";
  if (!failed && !Object.hasOwn(stages, stage)) return;
  byId("progress").hidden = failed;
  byId("error").hidden = !failed;
  if (failed) byId("detail").textContent = message;
  else byId("stage").textContent = stages[stage];
}

const unavailable = () =>
  render({
    stage: "error",
    message:
      "Outbeat couldn't check its startup progress. Quit and reopen Outbeat.",
  });
byId("open-settings").addEventListener("click", () => {
  invoke("startup_open_settings").catch(() => {
    byId("detail").textContent =
      "Settings couldn't open. Quit and reopen Outbeat.";
  });
});
byId("quit").addEventListener("click", () => {
  invoke("startup_quit").catch(() => {
    byId("detail").textContent = "Use the window close button to quit.";
  });
});
let updates = 0;
window.__TAURI__.event
  .listen("startup-stage", ({ payload }) => {
    updates += 1;
    render(payload);
  })
  .then(() => {
    const before = updates;
    return invoke("startup_status").then((status) => {
      if (updates === before) render(status);
    });
  })
  .catch(unavailable);
