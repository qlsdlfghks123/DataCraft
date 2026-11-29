// The start screen of the desktop window (ADR-035): shows the progress the
// main process reports and offers retrying or choosing the project folder.
"use strict";

(function () {
  const desktop = window.datacraftDesktop;
  const closing = new URLSearchParams(location.search).get("mode") === "closing";
  if (closing) document.body.classList.add("closing");

  const $ = (id) => document.getElementById(id);

  if (desktop) {
    $("minimize").addEventListener("click", () => desktop.minimize());
    $("maximize").addEventListener("click", () => desktop.toggleMaximize());
    $("close").addEventListener("click", () => desktop.close());
    $("retry").addEventListener("click", () => desktop.startScreen.retry());
    $("choose").addEventListener("click", () => desktop.startScreen.chooseProject());
  }

  function show(status) {
    if (!status) return;
    $("status").textContent = status.text;
    const detail = $("detail");
    detail.hidden = !status.detail;
    detail.textContent = status.detail || "";
    const busy = status.kind === "progress" || status.kind === "closing";
    $("progress").hidden = !busy;
    $("actions").hidden = busy;
    $("retry").hidden = status.kind !== "error";
    $("choose").hidden = status.kind !== "choose";
    const focus = status.kind === "error" ? $("retry") : status.kind === "choose" ? $("choose") : null;
    if (focus) focus.focus();
  }

  if (desktop && desktop.startScreen) {
    desktop.startScreen.onStatus(show);
    desktop.startScreen.getStatus().then(show);
  }
})();
