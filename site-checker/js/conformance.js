// conformance.html: runs the self-test with this site's runtime copy and shows results.
import { Engine } from "../runtime/engine.js";
import { runSelfTest } from "./selftest.js";
import { el, verdictBadge, clear } from "./render.js";

const button = document.getElementById("run-selftest");
const out = document.getElementById("selftest-results");
const status = document.getElementById("selftest-status");
button.addEventListener("click", async () => {
  button.disabled = true;
  status.textContent = "Running the self-test…";
  clear(out);
  try {
    const results = await runSelfTest(Engine);
    for (const r of results) {
      out.append(el("tr", {},
        el("td", { text: r.title }),
        el("td", { class: "small", text: r.clause }),
        el("td", {}, verdictBadge(r.ok ? "pass" : "fail")),
        el("td", { class: "small", dir: "auto", text: r.shown })));
    }
    const passed = results.filter((r) => r.ok).length;
    status.textContent = `Self-test finished: ${passed} of ${results.length} stopped as the spec requires.`;
    const badge = document.getElementById("selftest-badge");
    if (badge) badge.textContent = `Self-test: ${passed}/${results.length} stopped as required`;
  } catch (error) {
    status.textContent = `The self-test could not run: ${error.message}`;
  } finally {
    button.disabled = false;
  }
});
