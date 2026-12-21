/** Потік-працівник: грає матчі, які йому дає train.mjs (щоб рахувати на кількох ядрах) */
import { parentPort } from "worker_threads";
import { loadEngine } from "./engine.mjs";
import { playMatch } from "./match.mjs";

const engine = await loadEngine();
let overlayVersion = -1;

parentPort.on("message", async (job) => {
  try {
    if (job.overlay && job.overlayVersion !== overlayVersion) {
      engine.applyOverlay(job.overlay);
      overlayVersion = job.overlayVersion;
    }
    const result = job.kind === "battle" ? await engine.runBattle(job.p1, job.p2, job.opts) : await playMatch(engine, job.a, job.b, job.opts);
    parentPort.postMessage({ id: job.id, result });
  } catch (e) {
    parentPort.postMessage({ id: job.id, error: String(e?.stack || e) });
  }
});
parentPort.postMessage({ ready: true });
