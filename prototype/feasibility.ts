/**
 * Executable Feasibility Prototype (`metachord-lemmascript`)
 *
 * Exercises the single-control-plane architecture (Chord + Theseus ratchet + Worker shadowGate)
 * end-to-end with real `lsc gen-check`, real `dafny verify --verify-included-files`, real
 * `chord-lemmascript` tied-note retention, and real Node 24 Worker Threads — no LLM API key needed.
 */

import assert from "node:assert/strict";

import { encodeLogForKernel, MetaChordHarness } from "../src/meta_harness.ts";
import { verifySpecExcludesCase } from "../src/ratchet_gate.ts";
import {
  GEN0_RECENCY_SUFFIX,
  GEN1_SKIP_OVERSIZED,
  GEN2_USER_FIRST_NEWEST,
  GEN2B_USER_FIRST_OLDEST,
  NEG_BROKEN_PAIR_DROP,
  NEG_EMPTY_PROJECTION,
  NEG_REORDERED_USERS_FIRST,
} from "./candidates.ts";

async function main() {
  console.log("=== MetaChord Feasibility Prototype (Chord + Ratcheting Proof Gate) ===\n");
  const harness = new MetaChordHarness({ sessionId: "live-session-1" });

  try {
    // 1. Boot Gen 0 (`recency-suffix` under P0:root)
    const boot = await harness.boot(GEN0_RECENCY_SUFFIX);
    assert.equal(boot.ok, true, `Gen 0 boot failed: ${boot.gate.error}`);
    console.log(
      `[1] Booted Gen 0: ${boot.activeProjectorId} under ${boot.activeSpecName} ` +
        `(worldGen=${boot.commit?.generation}, dafny=${boot.gate.durationMs}ms)`,
    );

    // 2. Simulate Workload 1 on live tied session-store:
    //    User constraint (30 tok) + bulky tool pair #1 (15 + 140 = 155 tok) + small tool pair #2 (15 + 45 = 60 tok)
    //    plus a failed assistant_attempt (20 tok) under budget = 180.
    const w1Budget = 180;
    const w1Gen0 = await harness.runPinned(({ sessionStore, contextProjector }) => {
      sessionStore.append("user", 30, "RULE: emit v2-strict JSON, exclude deprecated modules");
      sessionStore.append("assistant_attempt", 20, "transient timeout");
      sessionStore.append("tool_call", 15, "read_file(logs.txt)", "tc1");
      sessionStore.append("tool_result", 140, "<verbose log dump>", "tc1");
      sessionStore.append("tool_call", 15, "read_file(modules.json)", "tc2");
      sessionStore.append("tool_result", 45, '{"modules":["a","b"]}', "tc2");
      return {
        sessionStoreGen: sessionStore.acquiredGen,
        proj: contextProjector.project(sessionStore.events(), w1Budget),
      };
    });
    assert.equal(w1Gen0.sessionStoreGen, 1);
    assert.deepEqual(w1Gen0.proj.selectedIndices, [4, 5], "Gen 0 drops user(0) due to head-of-line block");
    console.log(
      `[2] Live Workload 1 on Gen 0 (budget=${w1Budget}): selected=${JSON.stringify(w1Gen0.proj.selectedIndices)} ` +
        `(tokens=${w1Gen0.proj.totalTokens}, leftover=${w1Budget - w1Gen0.proj.totalTokens}) -> DROPPED user Turn 1!`,
    );

    // 3. Negative controls: broken pair drop & reordered users blocked at Gate 1 (Dafny);
    //    empty projection passes P0 Dafny but blocked at Gate 2 (Worker shadowGate).
    const negPair = await harness.proposeRevision(NEG_BROKEN_PAIR_DROP);
    assert.equal(negPair.ok, false);
    assert.equal(negPair.gate.stage, "dafny_verify");
    console.log(`[3a] Negative control (split tool pair): REJECTED at ${negPair.gate.stage} (${negPair.gate.durationMs}ms)`);

    const negOrder = await harness.proposeRevision(NEG_REORDERED_USERS_FIRST);
    assert.equal(negOrder.ok, false);
    assert.equal(negOrder.gate.stage, "dafny_verify");
    console.log(`[3b] Negative control (reordered chronology): REJECTED at ${negOrder.gate.stage} (${negOrder.gate.durationMs}ms)`);

    const negEmpty = await harness.proposeRevision(NEG_EMPTY_PROJECTION);
    assert.equal(negEmpty.ok, false);
    assert.equal(negEmpty.gate.stage, "shadow_failed");
    console.log(`[3c] Negative control (empty projection): passed P0, REJECTED at ${negEmpty.gate.stage} (${negEmpty.gate.durationMs}ms)`);

    // 4. Ratchet P0 -> P1 (`skip-oversized`): Dafny proves P1 ==> P0 + realizability;
    //    Chord hot-swaps ONLY `context-projector`, retaining tied `session-store` (acquiredGen=1)!
    const w1Input = await harness.runPinned(({ sessionStore }) => encodeLogForKernel(sessionStore.events(), w1Budget));
    const p1ExcludesW1 = verifySpecExcludesCase(GEN1_SKIP_OVERSIZED.spec.specDfy, w1Input, w1Gen0.proj.selectedIndices);
    assert.equal(p1ExcludesW1.excludes, true, `P1 should exclude Gen 0 bad output: ${p1ExcludesW1.output}`);

    const r1 = await harness.proposeRevision(GEN1_SKIP_OVERSIZED);
    assert.equal(r1.ok, true, `P0 -> P1 failed: ${r1.gate.error}`);
    assert.equal(r1.sessionStoreRetained, true, "Chord must keep session-store tied!");
    console.log(
      `[4] Ratchet P0 -> P1 committed: ${r1.activeProjectorId} under ${r1.activeSpecName} ` +
        `(worldGen=${r1.commit?.generation}, sessionStoreRetained=${r1.sessionStoreRetained}, dafny=${r1.gate.durationMs}ms)`,
    );

    // Immediate recovery on the EXACT SAME live tied session-store!
    const w1Gen1 = await harness.runPinned(({ sessionStore, contextProjector }) => ({
      sessionStoreGen: sessionStore.acquiredGen,
      proj: contextProjector.project(sessionStore.events(), w1Budget),
    }));
    assert.equal(w1Gen1.sessionStoreGen, 1, "session-store stayed tied at acquiredGen=1");
    assert.deepEqual(w1Gen1.proj.selectedIndices, [0, 4, 5], "Gen 1 immediately recovers user(0) from live tied session-store!");
    console.log(
      `    Live recovery on SAME tied session-store (acquiredGen=${w1Gen1.sessionStoreGen}): ` +
        `selected=${JSON.stringify(w1Gen1.proj.selectedIndices)} (tokens=${w1Gen1.proj.totalTokens}) -> Turn 1 RECOVERED!`,
    );

    // 5. Workload 2 exposes inadequacy of P1: two medium tool pairs (85 + 75 = 160) fit and crowd out user(30)!
    const w2Events = [
      { seq: 0, kind: "user" as const, tokens: 30, content: "RULE: tag schema v3" },
      { seq: 1, kind: "tool_call" as const, tokens: 15, content: "read(a)", toolCallId: "t1" },
      { seq: 2, kind: "tool_result" as const, tokens: 70, content: "<a body>", toolCallId: "t1" },
      { seq: 3, kind: "tool_call" as const, tokens: 15, content: "read(b)", toolCallId: "t2" },
      { seq: 4, kind: "tool_result" as const, tokens: 60, content: "<b body>", toolCallId: "t2" },
    ];
    const w2Gen1 = await harness.runPinned(({ contextProjector }) => contextProjector.project(w2Events, 180));
    assert.deepEqual(w2Gen1.selectedIndices, [1, 2, 3, 4], "Gen 1 satisfies P1 yet drops user(0) on Workload 2");
    console.log(
      `[5] Workload 2 on Gen 1 (budget=180): selected=${JSON.stringify(w2Gen1.selectedIndices)} ` +
        `(tokens=${w2Gen1.totalTokens}, leftover=${180 - w2Gen1.totalTokens}) -> satisfies P1 yet DROPPED user(0)!`,
    );

    // 6. Ratchet P1 -> P2 (`user-first-newest`): proves P2 ==> P1 ==> P0 + realizability!
    const p2ExcludesW2 = verifySpecExcludesCase(
      GEN2_USER_FIRST_NEWEST.spec.specDfy,
      encodeLogForKernel(w2Events, 180),
      w2Gen1.selectedIndices,
    );
    assert.equal(p2ExcludesW2.excludes, true, `P2 should exclude Gen 1 bad output: ${p2ExcludesW2.output}`);

    const r2 = await harness.proposeRevision(GEN2_USER_FIRST_NEWEST);
    assert.equal(r2.ok, true, `P1 -> P2 failed: ${r2.gate.error}`);
    assert.equal(r2.sessionStoreRetained, true);
    const w2Gen2 = await harness.runPinned(({ contextProjector }) => contextProjector.project(w2Events, 180));
    assert.deepEqual(w2Gen2.selectedIndices, [0, 3, 4], "Gen 2 retains user(0) and newest fitting tool pair");
    console.log(
      `[6] Ratchet P1 -> P2 committed: ${r2.activeProjectorId} under ${r2.activeSpecName} ` +
        `(worldGen=${r2.commit?.generation}, dafny=${r2.gate.durationMs}ms) -> Workload 2 selected=${JSON.stringify(w2Gen2.selectedIndices)}`,
    );

    // 7. Anti-downgrade lockout & implementation malleability under P2:
    const downGen0 = await harness.proposeRevision(GEN0_RECENCY_SUFFIX);
    assert.equal(downGen0.ok, false);
    assert.equal(downGen0.gate.stage, "dafny_verify");
    const downGen1 = await harness.proposeRevision(GEN1_SKIP_OVERSIZED);
    assert.equal(downGen1.ok, false);
    assert.equal(downGen1.gate.stage, "dafny_verify");
    console.log(
      `[7] Anti-downgrade lockouts under P2: Gen 0 REJECTED (${downGen0.gate.stage}), Gen 1 REJECTED (${downGen1.gate.stage})`,
    );

    // Distinct implementation (`user-first-oldest`) still admitted under P2 — AND reveals residual latitude!
    const alt = await harness.proposeRevision(GEN2B_USER_FIRST_OLDEST);
    assert.equal(alt.ok, true, `Alternate P2 impl failed: ${alt.gate.error}`);
    const w2Gen2b = await harness.runPinned(({ contextProjector }) => contextProjector.project(w2Events, 180));
    assert.deepEqual(w2Gen2b.selectedIndices, [0, 1, 2], "Alternate P2 impl retains user(0) but keeps OLDER tool pair");
    console.log(
      `[8] Alternate impl under P2 admitted: ${alt.activeProjectorId} (dafny=${alt.gate.durationMs}ms) -> ` +
        `Workload 2 selected=${JSON.stringify(w2Gen2b.selectedIndices)} (same P2, exposes recency latitude!)`,
    );

    // 8. Host-only unbrickable rollback back to P1 -> re-admits Gen 1 while keeping session-store tied!
    await harness.rollback(); // back to Gen 2 (user-first-newest)
    const rbToP1 = await harness.rollback(); // back to Gen 1 (P1)
    assert.equal(rbToP1.activeSpecName, GEN1_SKIP_OVERSIZED.spec.specName);
    assert.equal(rbToP1.sessionStoreRetained, true);
    const reAdmitGen1 = await harness.proposeRevision(GEN1_SKIP_OVERSIZED);
    assert.equal(reAdmitGen1.ok, true, `Gen 1 should re-admit after rollback to P1: ${reAdmitGen1.gate.error}`);
    const finalState = harness.inspectActive();
    assert.equal(finalState.sessionStoreAcquiredGen, 1, "session-store stayed tied across ALL upgrades & rollbacks!");
    assert.equal(finalState.eventCount, 6, "zero events lost in live session-store!");
    console.log(
      `[9] Host rollback to ${rbToP1.activeSpecName}: Gen 1 re-admitted=${reAdmitGen1.ok}, ` +
        `sessionStoreAcquiredGen=${finalState.sessionStoreAcquiredGen}, eventsPreserved=${finalState.eventCount}`,
    );

    console.log("\nALL FEASIBILITY CHECKS PASSED.");
  } finally {
    await harness.dispose();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
