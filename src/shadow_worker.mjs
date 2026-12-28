/**
 * Isolated shadow evaluator Worker Thread (borrowed selectively from Theseus).
 *
 * Spawned with `env: {}` and a strict wall-clock timeout by Gate 2 (`shadowGate`)
 * so candidate pure TypeScript is empirically exercised off the main event loop
 * before any cutover in Chord.
 */
import { stripTypeScriptTypes } from "node:module";
import { parentPort, workerData } from "node:worker_threads";

async function run() {
  const { sourceTs, probes } = workerData;
  const js = stripTypeScriptTypes(sourceTs, { mode: "strip" });
  const dataUrl = `data:text/javascript;base64,${Buffer.from(js, "utf8").toString("base64")}`;
  const mod = await import(dataUrl);
  if (typeof mod.selectContext !== "function") {
    throw new Error('Candidate module missing exported function "selectContext"');
  }
  const results = [];
  for (const probe of probes) {
    const out = mod.selectContext(structuredClone(probe.input));
    if (!Array.isArray(out) || !out.every((x) => Number.isInteger(x))) {
      throw new Error(`Probe "${probe.name}" returned non-integer array: ${JSON.stringify(out)}`);
    }
    results.push({ name: probe.name, out });
  }
  parentPort?.postMessage({ ok: true, results });
}

run().catch((err) => {
  parentPort?.postMessage({
    ok: false,
    error: err instanceof Error ? err.message : String(err),
  });
});
