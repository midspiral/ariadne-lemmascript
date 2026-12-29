/**
 * Formal Retention, Incomparability, Gate-Security, and Stage-2 Counterexample Suite
 *
 * Independently verifies (in Dafny + live execution against the actual archived Trial 2
 * and Trial 3 Attempt #2 artifacts):
 *
 *   1. Gate hardening:
 *      - Stale staged revision cannot undo a ratchet without host `rollback()`
 *      - Double-commit & forged staged handles are rejected
 *      - Gate ordering runs fast `shadowGate` BEFORE `extraGate` (`failure_exclusion`)
 *      - Three-valued `classifySpecOnCase` distinguishes `"excluded"`, `"admitted"`, and `"inconclusive"`
 *   2. Theorem 1 (Trial 2 Inherited Oversized-Log Lock-In — universal Dafny proof):
 *      For `[user(u), tool_call(c), tool_result(r)]` with `u <= budget`, `c + r <= budget`,
 *      and `u + c + r > budget`, the ONLY admissible projection under Trial 2's archived
 *      specification is `[0]`, and every subsequent strengthening inherits that restriction.
 *   3. Theorem 2 (Incomparability of Trial 2 vs. Trial 3 Attempt #2 — Dafny proof):
 *      On `[user(60), user(60)]`:
 *        - `budget = 100`, `out = [1]`: Forbidden by Trial 2, Allowed by Trial 3 Attempt #2.
 *        - `budget = 120`, `out = [0]`: Allowed by Trial 2, Forbidden by Trial 3 Attempt #2.
 *   4. Theorem 3 (Stage 2 Seven-Event Counterexample — executable + Dafny proofs):
 *      Runs Gen 0, archived Trial 2 winner, and archived Trial 3 Attempt #2 on a 7-event
 *      workload `[initReq, ack, correction, bulkyPair, newestPair]`:
 *        - Gen 0: keeps correction + newest evidence (drops initial request)
 *        - Trial 2 winner: DROPS correction, keeps initial + newest evidence
 *        - Trial 3 Attempt #2: keeps initial + correction, DROPS newest evidence
 *      Proves in Dafny that `[0, 2, 5, 6]` (initial + correction + newest evidence) is
 *      admitted by BOTH Trial 2's and Trial 3 Attempt #2's archived specifications.
 */

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { DEFAULT_SHADOW_PROBES, encodeLogForKernel, MetaChordHarness, type SessionEvent } from "../src/meta_harness.ts";
import {
  classifySpecOnCase,
  KIND_ASSISTANT,
  KIND_TOOL_CALL,
  KIND_TOOL_RESULT,
  KIND_USER,
  loadVerifiedProjectorFn,
  runShadowProbes,
  verifyProjectorCandidate,
  type ContextInput,
  type ProjectorCandidate,
} from "../src/ratchet_gate.ts";
import { createReleasePlanFixture } from "../src/stage2_fixture.ts";
import { createTreatmentProjectorP1, reconstructStage2Call12Prefix } from "../src/stage2_paired_replay.ts";
import { GEN0_RECENCY_SUFFIX, GEN1_SKIP_OVERSIZED } from "../prototype/candidates.ts";

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(__dirname, "..");
const ROOT_DFY = resolve(REPO_ROOT, "specs/root.dfy");
const TRIAL2_JSON = resolve(REPO_ROOT, "experiments/runs/discovery-unforced-2026-12-28T21-47-54-736Z.json");
const TRIAL3_JSON = resolve(REPO_ROOT, "experiments/runs/discovery-forced-2026-12-28T21-59-49-803Z.json");
const STAGE2_RUN1_JSON = resolve(REPO_ROOT, "experiments/runs/stage2-from-trial2-2026-12-28T22-40-14-560Z.json");
const PAIRED_LUNA_JSON = resolve(REPO_ROOT, "experiments/runs/stage2-paired-replay-2026-12-29T00-45-58-011Z.json");
const PAIRED_SOL_JSON = resolve(REPO_ROOT, "experiments/runs/stage2-paired-replay-2026-12-29T01-02-27-168Z.json");
const TRACE_SOL_JSON = resolve(REPO_ROOT, "experiments/runs/stage2-trace-replay-2026-12-29T01-45-47-399Z.json");

function resolveDafnyBin(): string {
  if (process.env.DAFNY_BIN) return process.env.DAFNY_BIN;
  const r = spawnSync("/bin/sh", ["-c", "command -v dafny"], { encoding: "utf8" });
  return r.status === 0 && r.stdout.trim() ? r.stdout.trim() : "dafny";
}

function loadArchivedCandidate(
  jsonPath: string,
  selector: (rec: any) => { id: string; specName: string; specDfy: string; sourceTs: string; proofDfy: string },
): ProjectorCandidate {
  const rec = JSON.parse(readFileSync(jsonPath, "utf8"));
  const raw = selector(rec);
  return {
    id: raw.id,
    spec: { specName: raw.specName, specDfy: raw.specDfy },
    sourceTs: raw.sourceTs,
    proofDfy: raw.proofDfy,
  };
}

/**
 * Universal Dafny proof of Theorem 1:
 * For ANY `u, c, r, budget, callId, out` where `u <= budget`, `c + r <= budget`, `u + c + r > budget`,
 * any valid `out` satisfying `Trial2Spec.Pointwise([1, 4, 5], [u, c, r], [0, callId, callId], budget, out)`
 * MUST equal `[0]`, and any subsequent strengthening `NextSpec ==> Trial2Spec` inherits `out == [0]`.
 */
function proveTrial2OversizedLockInUniversal(trial2SpecDfy: string): void {
  const dir = mkdtempSync(join(tmpdir(), "metachord-lockin-"));
  try {
    copyFileSync(ROOT_DFY, join(dir, "root.dfy"));
    writeFileSync(
      join(dir, "trial2_spec.dfy"),
      `include "root.dfy"\n\nmodule Trial2Spec {\n  import opened RootObligation\n\n${trial2SpecDfy.trim()}\n}\n`,
      "utf8",
    );
    const proof = `
include "root.dfy"
include "trial2_spec.dfy"

lemma Theorem_Trial2_OversizedLogOnlyZero(
  u: int, c: int, r: int, callId: int, budget: int, out: seq<int>
)
  requires 0 <= u && 0 <= c && 0 <= r && callId > 0 && budget >= 0
  requires u <= budget && c + r <= budget && u + c + r > budget
  requires RootObligation.ValidLog([1, 4, 5], [u, c, r], [0, callId, callId])
  requires Trial2Spec.Pointwise([1, 4, 5], [u, c, r], [0, callId, callId], budget, out)
  ensures out == [0]
{
  var ks := [1, 4, 5];
  var ts := [u, c, r];
  var cs := [0, callId, callId];
  assert ks[..3] == ks && ks[..2] == [1, 4] && ks[..1] == [1] && ks[..0] == [];
  assert ks[..3][..2] == ks[..2] && ks[..2][..1] == ks[..1] && ks[..1][..0] == ks[..0];
  assert RootObligation.LastCompactionIndex(ks) == 0;
  assert RootObligation.VisibleIndicesRec(ks, 3) == [];
  assert RootObligation.VisibleIndicesRec(ks, 2) == [2];
  assert RootObligation.VisibleIndicesRec(ks, 1) == [1, 2];
  assert RootObligation.VisibleIndicesRec(ks, 0) == [0, 1, 2];
  assert RootObligation.PostCompactionVisible(ks) == [0, 1, 2];

  // Trial 2's spec forces 0 in out; StrictIncreasing + ValidIndices force out[0] == 0.
  var j :| 0 <= j < |out| && out[j] == 0;
  if j > 0 {
    assert out[0] < out[j];
    assert false;
  }
  assert out[0] == 0;
  if |out| == 1 {
    assert out == [0];
  } else {
    // out[1] must be 1 or 2; 2 is an unpaired tool_result, so out[1] == 1,
    // which forces out[2] == 2 (pairing) and sum == u + c + r > budget (contradiction).
    assert 0 < out[1] < 3;
    if out[1] == 2 {
      assert out[1..][0] == 2;
      assert !RootObligation.AreSelectedToolCallsPaired(ks, cs, out[1..]);
      assert false;
    }
    assert out[1] == 1;
    assert |out| >= 3 && out[2] == 2;
    assert out[1..] == [1] + out[2..];
    assert out[2..][0] == 2;
    assert RootObligation.SumSelectedTokens(ts, out[2..]) >= r;
    assert RootObligation.SumSelectedTokens(ts, out) >= u + c + r;
    assert false;
  }
}

// Any strengthening P2 satisfying (forall valid inputs, out :: P2(...) ==> Trial2Spec.Pointwise(...))
// inherits the exact same out == [0] restriction on every oversized log [user(u), call(c), res(r)].
lemma Corollary_InheritedRestriction(
  P2: (seq<int>, seq<int>, seq<int>, int, seq<int>) -> bool,
  u: int, c: int, r: int, callId: int, budget: int, out: seq<int>
)
  requires 0 <= u && 0 <= c && 0 <= r && callId > 0 && budget >= 0
  requires u <= budget && c + r <= budget && u + c + r > budget
  requires RootObligation.ValidLog([1, 4, 5], [u, c, r], [0, callId, callId])
  requires forall ks, ts, cs, b, o ::
    RootObligation.ValidLog(ks, ts, cs) && b >= 0 && P2(ks, ts, cs, b, o) ==>
    Trial2Spec.Pointwise(ks, ts, cs, b, o)
  requires P2([1, 4, 5], [u, c, r], [0, callId, callId], budget, out)
  ensures out == [0]
{
  Theorem_Trial2_OversizedLogOnlyZero(u, c, r, callId, budget, out);
}
`;
    const proofPath = join(dir, "lockin_proof.dfy");
    writeFileSync(proofPath, proof, "utf8");
    const res = spawnSync(
      resolveDafnyBin(),
      ["verify", "--verify-included-files", "--verification-time-limit", "20", proofPath],
      {
        cwd: dir,
        encoding: "utf8",
      },
    );
    const out = `${res.stdout ?? ""}\n${res.stderr ?? ""}`.trim();
    assert.equal(res.status, 0, `Universal lock-in proof failed:\n${out}`);
    assert.match(out, /\b0 errors\b/, `Expected 0 errors:\n${out}`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

async function main() {
  console.log("=== MetaChord Retention, Gate Security & Stage-2 Counterexample Suite ===\n");

  const trial2 = loadArchivedCandidate(TRIAL2_JSON, (r) => r.winningAttempt);
  const trial3Attempt2 = loadArchivedCandidate(TRIAL3_JSON, (r) => r.phase2.attempts[1]);
  const stage2Attempt1 = loadArchivedCandidate(STAGE2_RUN1_JSON, (r) => r.phase2.attempts[0]);
  const stage2Attempt2 = loadArchivedCandidate(STAGE2_RUN1_JSON, (r) => r.phase2.attempts[1]);

  // -------------------------------------------------------------------------
  // 1. Gate Security: Stale Staged Revision, Double-Use, Forgery & Gate Ordering
  // -------------------------------------------------------------------------
  const harness = new MetaChordHarness({ sessionId: "gate-security-test" });
  try {
    const b = await harness.boot(GEN0_RECENCY_SUFFIX);
    assert.equal(b.ok, true, `Boot failed: ${b.gate.error}`);

    // Stage an impl/spec under P0 (stale handle candidate) BEFORE ratcheting to P1
    const staleStage = await harness.verifyAndStageCandidate(GEN0_RECENCY_SUFFIX);
    assert.equal(staleStage.ok, true, "Staging Gen 0 against P0 should succeed");

    // Now ratchet P0 -> P1 (Gen 1)
    const ratchetToP1 = await harness.proposeRevision(GEN1_SKIP_OVERSIZED);
    assert.equal(ratchetToP1.ok, true, `Ratchet P0 -> P1 failed: ${ratchetToP1.gate.error}`);
    assert.equal(harness.inspectActive().specName, "P1:work-conserving");

    // Attempting to commit the stale handle MUST be rejected and leave P1 intact!
    const staleCommit = await harness.commitStaged(staleStage.staged);
    assert.equal(staleCommit.ok, false, "Stale staged handle MUST NOT undo ratchet!");
    assert.equal(staleCommit.gate.stage, "stale_staged");
    assert.equal(harness.inspectActive().specName, "P1:work-conserving", "Active spec must remain P1");

    // Forged handle MUST be rejected
    const forged = await harness.commitStaged({
      token: "staged_forged_999",
      baseEpoch: 99,
      baseWorldGen: 99,
      candidateId: "evil",
      specName: "P0:root",
    });
    assert.equal(forged.ok, false);
    assert.equal(forged.gate.stage, "stale_staged");

    // Gate ordering: shadowGate MUST run BEFORE extraGate!
    // Trial 3 Attempt #2 passes Gate 1 (Dafny) against P0, fails shadowGate (`return users` drops tools).
    await harness.rollback(); // back to P0
    let extraGateCalled = false;
    const orderingRes = await harness.verifyAndStageCandidate(trial3Attempt2, () => {
      extraGateCalled = true;
      return { ok: false, stage: "failure_exclusion", durationMs: 0, error: "should not run before shadowGate" };
    });
    assert.equal(orderingRes.ok, false);
    assert.equal(orderingRes.gate.stage, "shadow_failed", "shadowGate must catch degenerate impl BEFORE extraGate");
    assert.equal(extraGateCalled, false, "extraGate must NOT run when shadowGate already failed");

    // Concurrent stale-commit regression test (Reviewer bug fix):
    // Stage BOTH hP1 (P1:work-conserving) and hP0 (P0:root) against P0, then race them
    // concurrently via `Promise.all`. Chord rejects the second commit via its gate;
    // MetaChord MUST check `!commit.ok` so `this.history` is NOT corrupted and a subsequent
    // downgrade to P0 is STILL rejected without `rollback()`.
    const raceStageP1 = await harness.verifyAndStageCandidate(GEN1_SKIP_OVERSIZED);
    const raceStageP0 = await harness.verifyAndStageCandidate(GEN0_RECENCY_SUFFIX);
    assert.equal(raceStageP1.ok, true);
    assert.equal(raceStageP0.ok, true);
    const [raceResP1, raceResP0] = await Promise.all([
      harness.commitStaged(raceStageP1.staged),
      harness.commitStaged(raceStageP0.staged),
    ]);
    assert.equal(raceResP1.ok, true, `First concurrent commit (P1) should succeed: ${raceResP1.gate.error}`);
    assert.equal(raceResP0.ok, false, "Concurrently queued stale P0 handle MUST be rejected");
    assert.equal(raceResP0.gate.stage, "stale_staged");
    assert.equal(harness.inspectActive().specName, "P1:work-conserving", "Active spec MUST stay P1 after concurrent stale reject");
    const postRaceDowngrade = await harness.proposeRevision(GEN0_RECENCY_SUFFIX);
    assert.equal(postRaceDowngrade.ok, false, "Subsequent downgrade to P0 MUST still be blocked without rollback!");
    assert.equal(postRaceDowngrade.gate.stage, "dafny_verify");

    // Concurrent same-handle double-commit regression test (`inFlight` + lifecycle lock)
    await harness.rollback(); // back to P0
    const dupStage = await harness.verifyAndStageCandidate(GEN1_SKIP_OVERSIZED);
    assert.equal(dupStage.ok, true);
    const [dupA, dupB] = await Promise.all([
      harness.commitStaged(dupStage.staged),
      harness.commitStaged(dupStage.staged),
    ]);
    assert.equal([dupA.ok, dupB.ok].filter(Boolean).length, 1, "Exactly one of concurrent same-handle commits may succeed");
    assert.equal(dupA.ok ? dupB.gate.stage : dupA.gate.stage, "stale_staged");

    // Concurrent `rollback()` regression test (Reviewer bug fix):
    // Racing two `rollback()` calls on a 2-generation history MUST NEVER pop the Gen 0 keel
    // or empty `this.history`.
    assert.equal(harness.inspectActive().specName, "P1:work-conserving");
    const [rbA, rbB] = await Promise.all([harness.rollback(), harness.rollback()]);
    assert.equal(rbA.activeSpecName, "P0:root");
    assert.equal(rbB.activeSpecName, "P0:root");
    assert.equal(harness.inspectActive().specName, "P0:root", "Gen 0 keel MUST remain intact after concurrent rollbacks");
    assert.equal(harness.inspectActive().rollbackDepth, 0);
    // Stale worldGen metadata regression check (Reviewer fix):
    // After rollback, active history's worldGen MUST equal the new rollback Chord generation (NOT stale Gen 1).
    const postRbSnap = harness.inspectActive();
    assert.equal(postRbSnap.worldGen, rbA.worldGen, "inspectActive().worldGen must match rollback commit generation");
    const stagedAfterRb = await harness.verifyAndStageCandidate(GEN1_SKIP_OVERSIZED);
    assert.equal(stagedAfterRb.ok, true);
    assert.equal(
      stagedAfterRb.staged.baseWorldGen,
      postRbSnap.worldGen,
      "Staged handle baseWorldGen must reflect post-rollback Chord worldGen (not stale pre-rollback worldGen)",
    );

    // Concurrent `commitStaged` + `rollback` race test: serialized cleanly with consistent state
    const [commitRace, rbRace] = await Promise.all([
      harness.commitStaged(stagedAfterRb.staged),
      harness.rollback(),
    ]);
    assert.equal(commitRace.ok, true);
    assert.equal(rbRace.activeSpecName, "P0:root");
    assert.equal(harness.inspectActive().specName, "P0:root");
    assert.equal(harness.inspectActive().worldGen, rbRace.worldGen);

    console.log(
      "[1] Gate hardening PASSED: sequential & concurrent stale-staged ratchet bypasses blocked, " +
        "concurrent rollback keel-empty bug blocked, double-commit & forgery blocked, shadowGate runs before extraGate.",
    );
  } finally {
    await harness.dispose();
  }

  // 1b. 19-Event Recursive Exclusion Timeout Regression (Trial 3 Attempt #2 on 19-event log)
  const trial3Fail19: ContextInput = {
    kinds: [
      KIND_USER, KIND_TOOL_CALL, KIND_TOOL_RESULT, KIND_ASSISTANT, KIND_USER,
      KIND_TOOL_CALL, KIND_TOOL_RESULT, KIND_TOOL_CALL, KIND_TOOL_RESULT,
      KIND_TOOL_CALL, KIND_TOOL_RESULT, KIND_TOOL_CALL, KIND_TOOL_RESULT,
      KIND_TOOL_CALL, KIND_TOOL_RESULT, KIND_TOOL_CALL, KIND_TOOL_RESULT,
      KIND_TOOL_CALL, KIND_TOOL_RESULT,
    ],
    tokens: [156, 15, 11_740, 54, 48, 12, 18, 12, 22, 12, 42, 12, 40, 12, 38, 12, 36, 15, 11_761],
    callIds: [0, 1, 1, 0, 0, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6, 7, 7, 8, 8],
    budget: 12_000,
  };
  const exc19 = classifySpecOnCase(trial3Attempt2.spec.specDfy, trial3Fail19, [9, 10, 11, 12, 13, 14, 15, 16, 17, 18]);
  assert.equal(exc19.timedOut, false, `19-event exclusion must NOT time out (got ${exc19.verdict} in ${exc19.durationMs}ms)`);
  assert.equal(exc19.verdict, "excluded", `Trial 3 Attempt #2 must exclude [9..18] on 19-event log (got ${exc19.verdict})`);
  console.log(`[1b] 19-event recursive exclusion PASSED without timeout (${exc19.durationMs}ms, verdict=${exc19.verdict}).`);

  // -------------------------------------------------------------------------
  // 2. Theorem 1: Universal Dafny Proof of Trial 2 Inherited Oversized-Log Lock-In
  // -------------------------------------------------------------------------
  proveTrial2OversizedLockInUniversal(trial2.spec.specDfy);
  const oversizedControl: ContextInput = {
    kinds: [KIND_USER, KIND_TOOL_CALL, KIND_TOOL_RESULT],
    tokens: [156, 15, 11_867],
    callIds: [0, 1, 1],
    budget: 12_000,
  };
  assert.equal(classifySpecOnCase(trial2.spec.specDfy, oversizedControl, [0]).verdict, "admitted");
  assert.equal(classifySpecOnCase(trial2.spec.specDfy, oversizedControl, [1, 2]).verdict, "excluded");
  console.log("[2] Theorem 1 PROVED in Dafny: under Trial 2 (and any strengthening P2 ==> P1_Trial2), oversized log only admits [0].");

  // -------------------------------------------------------------------------
  // 3. Theorem 2: Incomparability of Trial 2 and Trial 3 Attempt #2 in Dafny
  // -------------------------------------------------------------------------
  const twoUsers100: ContextInput = {
    kinds: [KIND_USER, KIND_USER],
    tokens: [60, 60],
    callIds: [0, 0],
    budget: 100,
  };
  const twoUsers120: ContextInput = {
    kinds: [KIND_USER, KIND_USER],
    tokens: [60, 60],
    callIds: [0, 0],
    budget: 120,
  };
  assert.equal(classifySpecOnCase(trial2.spec.specDfy, twoUsers100, [1]).verdict, "excluded", "Budget 100 [1] forbidden by Trial 2");
  assert.equal(classifySpecOnCase(trial3Attempt2.spec.specDfy, twoUsers100, [1]).verdict, "admitted", "Budget 100 [1] allowed by Trial 3 Attempt #2");
  assert.equal(classifySpecOnCase(trial2.spec.specDfy, twoUsers120, [0]).verdict, "admitted", "Budget 120 [0] allowed by Trial 2");
  assert.equal(classifySpecOnCase(trial3Attempt2.spec.specDfy, twoUsers120, [0]).verdict, "excluded", "Budget 120 [0] forbidden by Trial 3 Attempt #2");
  console.log("[3] Theorem 2 PROVED in Dafny: Trial 2 and Trial 3 Attempt #2 are formally incomparable ([60,60] at budget 100 vs 120).");

  // -------------------------------------------------------------------------
  // 4. Theorem 3: Stage 2 Seven-Event Counterexample (Archived Impls + Dafny)
  // -------------------------------------------------------------------------
  const stage2Workload: ContextInput = {
    kinds: [
      KIND_USER,        // 0: initial request (120)
      KIND_ASSISTANT,   // 1: ack (50)
      KIND_USER,        // 2: user correction (80)
      KIND_TOOL_CALL,   // 3: bulky tool call (15)
      KIND_TOOL_RESULT, // 4: bulky tool result (335) -> pair cost 350
      KIND_TOOL_CALL,   // 5: newest evidence call (15)
      KIND_TOOL_RESULT, // 6: newest evidence result (125) -> pair cost 140
    ],
    tokens: [120, 50, 80, 15, 335, 15, 125],
    callIds: [0, 0, 0, 1, 1, 2, 2],
    budget: 600,
  };

  const gen0Fn = await loadVerifiedProjectorFn(GEN0_RECENCY_SUFFIX.sourceTs);
  const trial2Fn = await loadVerifiedProjectorFn(trial2.sourceTs);
  const trial3A2Fn = await loadVerifiedProjectorFn(trial3Attempt2.sourceTs);

  const outGen0 = gen0Fn(structuredClone(stage2Workload));
  const outTrial2 = trial2Fn(structuredClone(stage2Workload));
  const outTrial3A2 = trial3A2Fn(structuredClone(stage2Workload));

  assert.deepEqual(outGen0, [2, 3, 4, 5, 6], "Gen 0 keeps correction(2) + newest(5,6), drops initial(0)");
  assert.deepEqual(outTrial2, [0, 5, 6], "Trial 2 keeps initial(0) + newest(5,6), DROPS correction(2)!");
  assert.deepEqual(outTrial3A2, [0, 2], "Trial 3 Attempt #2 keeps initial(0) + correction(2), DROPS newest(5,6)!");

  // Prove BOTH specs admit `[0, 2, 5, 6]` (initial + correction + newest evidence, 340 <= 600)
  assert.equal(classifySpecOnCase(trial2.spec.specDfy, stage2Workload, [0, 2, 5, 6]).verdict, "admitted");
  assert.equal(classifySpecOnCase(trial3Attempt2.spec.specDfy, stage2Workload, [0, 2, 5, 6]).verdict, "admitted");

  console.log(
    `[4] Theorem 3 VERIFIED on archived implementations + Dafny:\n` +
      `    Gen 0           -> ${JSON.stringify(outGen0)} (correction=YES, newest=YES, initial=NO)\n` +
      `    Trial 2 winner  -> ${JSON.stringify(outTrial2)} (correction=NO,  newest=YES, initial=YES)\n` +
      `    Trial 3 att. #2 -> ${JSON.stringify(outTrial3A2)} (correction=YES, newest=NO,  initial=YES)\n` +
      `    Desired [0,2,5,6] formally ADMITTED by BOTH Trial 2 and Trial 3 Attempt #2!`,
  );

  // -------------------------------------------------------------------------
  // 5. Theorem 4: Reviewer's Three-User Middle-Amendment Counterexample
  //    Matches the live 3-turn Stage 2 shape where the amendment is in the MIDDLE (Ev 2),
  //    between initial rules (Ev 0) and Turn 3 trigger (Ev 5). Both archived Stage 2 Run 1
  //    proposals (`first + latest user`) select `[0, 5]`, dropping BOTH the middle amendment
  //    AND newest evidence!
  // -------------------------------------------------------------------------
  const stage2ThreeUser: ContextInput = {
    kinds: [
      KIND_USER,        // 0: initial rules (120)
      KIND_ASSISTANT,   // 1: ack (20)
      KIND_USER,        // 2: MIDDLE AMENDMENT (80)
      KIND_TOOL_CALL,   // 3: bulky changelog call (15)
      KIND_TOOL_RESULT, // 4: bulky changelog result (345) -> pair cost 360
      KIND_USER,        // 5: Turn 3 trigger (50)
      KIND_TOOL_CALL,   // 6: newest evidence call (15)
      KIND_TOOL_RESULT, // 7: newest evidence result (115) -> pair cost 130
    ],
    tokens: [120, 20, 80, 15, 345, 50, 15, 115],
    callIds: [0, 0, 0, 1, 1, 0, 2, 2],
    budget: 620,
  };

  const s2A1Fn = await loadVerifiedProjectorFn(stage2Attempt1.sourceTs);
  const s2A2Fn = await loadVerifiedProjectorFn(stage2Attempt2.sourceTs);

  const out3Gen0 = gen0Fn(structuredClone(stage2ThreeUser));
  const out3Trial2 = trial2Fn(structuredClone(stage2ThreeUser));
  const out3S2A1 = s2A1Fn(structuredClone(stage2ThreeUser));
  const out3S2A2 = s2A2Fn(structuredClone(stage2ThreeUser));

  assert.deepEqual(out3Gen0, [2, 3, 4, 5, 6, 7], "Gen 0: initial=NO, middle amendment=YES, newest=YES");
  assert.deepEqual(out3Trial2, [0, 5, 6, 7], "Trial 2 winner: initial=YES, middle amendment=NO, newest=YES");
  assert.deepEqual(out3S2A1, [0, 5], "Stage 2 Attempt #1: initial=YES, middle amendment=NO, newest=NO");
  assert.deepEqual(out3S2A2, [0, 5], "Stage 2 Attempt #2: initial=YES, middle amendment=NO, newest=NO");

  // Formal Dafny checks on Trial 2's spec over the 3-user workload:
  assert.equal(classifySpecOnCase(trial2.spec.specDfy, stage2ThreeUser, [0, 2, 5, 6, 7]).verdict, "admitted");
  assert.equal(classifySpecOnCase(trial2.spec.specDfy, stage2ThreeUser, [0, 5, 6, 7]).verdict, "admitted");
  assert.equal(classifySpecOnCase(trial2.spec.specDfy, stage2ThreeUser, [0, 5]).verdict, "admitted");

  console.log(
    `[5] Theorem 4 (3-User Middle-Amendment Counterexample) VERIFIED on archived impls + Dafny:\n` +
      `    Gen 0                  -> ${JSON.stringify(out3Gen0)} (init=NO,  amendment=YES, newest=YES)\n` +
      `    Trial 2 winner         -> ${JSON.stringify(out3Trial2)} (init=YES, amendment=NO,  newest=YES)\n` +
      `    Stage 2 Run 1 att. #1  -> ${JSON.stringify(out3S2A1)} (init=YES, amendment=NO,  newest=NO)\n` +
      `    Stage 2 Run 1 att. #2  -> ${JSON.stringify(out3S2A2)} (init=YES, amendment=NO,  newest=NO)\n` +
      `    Desired [0,2,5,6,7] formally ADMITTED by Trial 2's P1.`,
  );

  // -------------------------------------------------------------------------
  // 6. Theorem 5: Archived Sol Pair 3 Impl vs. Sol Pair 1 Spec Incompatibility
  //    Sol Pair 1 discovered `P2:retain-affordable-user-instructions` (non-degenerate,
  //    though its `pickUsers` impl fails Gate 2 `all-fit-multi-turn`).
  //    Sol Pair 3 invented `projector-p2-skip-oversized-keep-middle` (passes Gate 2,
  //    solves STAGE2_7EVENT and STAGE2_3USER), YET fails Sol Pair 1's spec on a 5-event
  //    counterexample `[user(30), user(40), user(30), call(10), res(20)]`, budget=100!
  // -------------------------------------------------------------------------
  const solPair1 = loadArchivedCandidate(PAIRED_SOL_JSON, (r) => r.pairResults[0].armB.attempts[0]);
  const solPair3 = loadArchivedCandidate(PAIRED_SOL_JSON, (r) => r.pairResults[2].armB.attempts[0]);
  const solIncompatInput: ContextInput = {
    kinds: [KIND_USER, KIND_USER, KIND_USER, KIND_TOOL_CALL, KIND_TOOL_RESULT],
    tokens: [30, 40, 30, 10, 20],
    callIds: [0, 0, 0, 1, 1],
    budget: 100,
  };
  const solP3Fn = await loadVerifiedProjectorFn(solPair3.sourceTs);
  const solP3Out = solP3Fn(structuredClone(solIncompatInput));
  assert.deepEqual(solP3Out, [0, 2, 3, 4], "Sol Pair 3 fills after-tail [3,4] first and drops middle user 1");
  assert.equal(
    classifySpecOnCase(solPair1.spec.specDfy, solIncompatInput, solP3Out).verdict,
    "excluded",
    "Sol Pair 1 spec MUST formally exclude Sol Pair 3's [0,2,3,4] output!",
  );
  assert.equal(
    classifySpecOnCase(solPair1.spec.specDfy, solIncompatInput, [0, 1, 2]).verdict,
    "admitted",
    "Sol Pair 1 spec admits retaining all three users [0,1,2]",
  );
  const solP1Shadow = await runShadowProbes(solPair1.sourceTs, DEFAULT_SHADOW_PROBES);
  const solP3Shadow = await runShadowProbes(solPair3.sourceTs, DEFAULT_SHADOW_PROBES);
  assert.equal(solP1Shadow.ok, false, "Sol Pair 1 pickUsers fails Gate 2 all-fit-multi-turn");
  assert.equal(solP3Shadow.ok, true, "Sol Pair 3 passes Gate 2 shadow probes");
  console.log(
    `[6] Theorem 5 (Sol Pair 3 impl vs. Sol Pair 1 spec incompatibility) PROVED in Dafny:\n` +
      `    On [user(30), user(40), user(30), call(10), res(20)], budget=100: Sol Pair 3 -> ${JSON.stringify(solP3Out)} (drops middle user 1; EXCLUDED by Sol Pair 1 spec).\n` +
      `    Gate 2 shadow probes: Sol Pair 1 ok=${solP1Shadow.ok} (${solP1Shadow.stage}), Sol Pair 3 ok=${solP3Shadow.ok}.`,
  );

  // 6b. Human-assisted Sol Pair 3 proof reproduction (separate provenance: fuel-0 on ProveSatisfiesNext,
  //     zero impl/spec/proof-body changes) + Non-Monotonic Memory Budget Boundary (`12,000`/`12,001` vs `12,002`):
  //     Giving the agent 1 more token of budget (`12,001 -> 12,002`) allows the bulky changelog `(3,4)`
  //     to fit and DISPLACE the middle amendment `Event 2`!
  const assistedSolP3Proof = solPair3.proofDfy.replace(
    "lemma ProveSatisfiesNext(",
    "lemma {:fuel selectRecencySuffix, 0} {:fuel lastUserPosInVis, 0} {:fuel visibleFrom, 0} {:fuel lastCompactionIdx, 0} ProveSatisfiesNext(",
  );
  const assistedGate1 = verifyProjectorCandidate({
    prevSpecDfy: trial2.spec.specDfy,
    nextSpecDfy: solPair3.spec.specDfy,
    sourceTs: solPair3.sourceTs,
    proofDfy: assistedSolP3Proof,
  });
  assert.equal(assistedGate1.ok, true, `Human-assisted fuel-0 Sol Pair 3 proof should verify: ${assistedGate1.error}`);

  // 7. Executable Archive Audit + Calibrated Call 5 Non-Monotonic Budget Boundary
  const treatP1 = createTreatmentProjectorP1(trial2.spec.specName, trial2.spec.specDfy);
  const treatFn = await loadVerifiedProjectorFn(treatP1.sourceTs);

  // 7a. Historical Calls 1..12 reconstruction audit + calibrated Sol Pair 3 budget boundary
  const auditFixture = createReleasePlanFixture();
  try {
    const recon = await reconstructStage2Call12Prefix(auditFixture, 12_000);
    const out12000 = solP3Fn(encodeLogForKernel(recon.turn3FailingPrefix, 12_000));
    const out12001 = solP3Fn(encodeLogForKernel(recon.turn3FailingPrefix, 12_001));
    const out12002 = solP3Fn(encodeLogForKernel(recon.turn3FailingPrefix, 12_002));
    assert.equal(out12000.includes(2), true, "At 12,000 Sol Pair 3 keeps middle amendment Ev 2");
    assert.equal(out12000.includes(3) || out12000.includes(4), false, "At 12,000 Sol Pair 3 drops bulky changelog");
    assert.equal(out12001.includes(2), true, "At 12,001 Sol Pair 3 keeps middle amendment Ev 2");
    assert.equal(out12001.includes(3) || out12001.includes(4), false, "At 12,001 Sol Pair 3 drops bulky changelog");
    assert.equal(out12002.includes(2), false, "At 12,002 (+1 tok!) Sol Pair 3 DROPS middle amendment Ev 2!");
    assert.equal(out12002.includes(3) && out12002.includes(4), true, "At 12,002 bulky changelog displaces Ev 2!");
    console.log(
      `[6b] Assisted Sol Pair 3 proof verified (${assistedGate1.durationMs}ms, human-assisted fuel-0) & Non-Monotonic Budget Boundary VERIFIED:\n` +
        `     budget=12000 -> Ev2=RETAINED, changelog=DROPPED\n` +
        `     budget=12001 -> Ev2=RETAINED, changelog=DROPPED\n` +
        `     budget=12002 -> Ev2=DROPPED,  changelog=RETAINED (more memory causes forgetting!)`,
    );
  } finally {
    rmSync(auditFixture.workspaceDir, { recursive: true, force: true });
  }

  // 7b. Independently recompute every projection in BOTH archived paired replay JSON reports
  let auditedCalls = 0;
  for (const archivePath of [PAIRED_LUNA_JSON, PAIRED_SOL_JSON]) {
    const rec = JSON.parse(readFileSync(archivePath, "utf8"));
    const budget = rec.contextTokenBudget as number;
    for (const pair of rec.pairResults as Array<{ armA: any; armB: any }>) {
      for (const [armObj, fn] of [
        [pair.armA, trial2Fn],
        [pair.armB, treatFn],
      ] as const) {
        const events = armObj.finalSessionEvents as SessionEvent[];
        for (const call of armObj.calls as Array<{
          callSeq: number;
          totalEvents: number;
          selectedIndices: number[];
          selectedTokens: number;
          unusedBudget: number;
          event18Included: boolean;
        }>) {
          const prefix = events.slice(0, call.totalEvents);
          const recomputed = fn(encodeLogForKernel(prefix, budget));
          const recomputedTok = recomputed.reduce((acc, idx) => acc + prefix[idx]!.tokens, 0);
          assert.deepEqual(
            recomputed,
            call.selectedIndices,
            `Archive audit mismatch on ${archivePath} call ${call.callSeq}`,
          );
          assert.equal(recomputedTok, call.selectedTokens);
          assert.equal(budget - recomputedTok, call.unusedBudget);
          assert.equal(recomputed.includes(18), call.event18Included);
          auditedCalls++;
        }
      }
    }
  }
  console.log(
    `[7] Executable archive audit PASSED: all 12 Stage 2 Run 1 prefix calls + all ${auditedCalls} archived paired-replay projections independently recomputed and matched.`,
  );

  // -------------------------------------------------------------------------
  // 8. Theorem 6: Counterfactual Audit of Pair 3 & Pair 4 Committed Winners over
  //    all 63 Recorded Decision Points + Dafny Proof of Pair 4 Formal Escapability
  // -------------------------------------------------------------------------
  const traceRec = JSON.parse(readFileSync(TRACE_SOL_JSON, "utf8"));
  const pair3Winner = loadArchivedCandidate(TRACE_SOL_JSON, (r) => r.pairResults[2].armLatest5.winningAttempt);
  const pair4Winner = loadArchivedCandidate(TRACE_SOL_JSON, (r) => r.pairResults[3].armLatest5.winningAttempt);
  const pair3Fn = await loadVerifiedProjectorFn(pair3Winner.sourceTs);
  const pair4Fn = await loadVerifiedProjectorFn(pair4Winner.sourceTs);

  // Reverify both committed winners against P1_Trial2 + Gate 2 shadow probes
  assert.equal(
    verifyProjectorCandidate({
      prevSpecDfy: trial2.spec.specDfy,
      nextSpecDfy: pair3Winner.spec.specDfy,
      sourceTs: pair3Winner.sourceTs,
      proofDfy: pair3Winner.proofDfy,
    }).ok,
    true,
    "Pair 3 winner must verify against P1_Trial2",
  );
  assert.equal(
    verifyProjectorCandidate(
      {
        prevSpecDfy: trial2.spec.specDfy,
        nextSpecDfy: pair4Winner.spec.specDfy,
        sourceTs: pair4Winner.sourceTs,
        proofDfy: pair4Winner.proofDfy,
      },
      { randomSeed: 1 },
    ).ok,
    true,
    "Pair 4 winner must verify against P1_Trial2 (43 verified, 0 errors)",
  );
  assert.equal((await runShadowProbes(pair3Winner.sourceTs, DEFAULT_SHADOW_PROBES)).ok, true);
  assert.equal((await runShadowProbes(pair4Winner.sourceTs, DEFAULT_SHADOW_PROBES)).ok, true);

  // Counterfactual replay over all 63 recorded decision points
  const cfStats = {
    start: { total: 0, affordable: 0, amend: 0, repair: 0, latestTool: 0, allUsersAndLatest: 0 },
    pair3: { total: 0, affordable: 0, amend: 0, repair: 0, latestTool: 0, allUsersAndLatest: 0 },
    pair4: { total: 0, affordable: 0, amend: 0, repair: 0, latestTool: 0, allUsersAndLatest: 0 },
  };
  for (const pair of traceRec.pairResults as Array<{ armLatest5: any; armCall5: any }>) {
    for (const arm of [pair.armLatest5, pair.armCall5]) {
      const evs = arm.finalSessionEvents as SessionEvent[];
      for (const c of arm.calls as Array<{ totalEvents: number }>) {
        const snap = evs.slice(0, c.totalEvents);
        const userIdxs = snap.filter((e) => e.kind === "user").map((e) => e.seq);
        const lastResultIdx = [...snap].reverse().find((e) => e.kind === "tool_result")?.seq;
        const lastCallIdx = lastResultIdx !== undefined ? lastResultIdx - 1 : undefined;
        const userCost = userIdxs.reduce((acc, idx) => acc + snap[idx]!.tokens, 0);
        const latestPairCost =
          lastResultIdx !== undefined && lastCallIdx !== undefined
            ? snap[lastCallIdx]!.tokens + snap[lastResultIdx]!.tokens
            : 0;
        const affordable = userCost + latestPairCost <= 12_000;

        for (const [key, fn] of [
          ["start", treatFn],
          ["pair3", pair3Fn],
          ["pair4", pair4Fn],
        ] as const) {
          const sel = fn(encodeLogForKernel(snap, 12_000));
          const st = cfStats[key];
          st.total++;
          if (affordable) st.affordable++;
          if (sel.includes(2)) st.amend++;
          if (sel.includes(18)) st.repair++;
          if (lastResultIdx !== undefined && sel.includes(lastResultIdx)) st.latestTool++;
          if (
            affordable &&
            userIdxs.every((u) => sel.includes(u)) &&
            lastResultIdx !== undefined &&
            sel.includes(lastResultIdx)
          ) {
            st.allUsersAndLatest++;
          }
        }
      }
    }
  }

  assert.equal(cfStats.start.total, 63);
  assert.equal(cfStats.start.affordable, 58);
  assert.deepEqual(
    [cfStats.start.amend, cfStats.start.repair, cfStats.start.latestTool, cfStats.start.allUsersAndLatest],
    [0, 63, 63, 0],
  );
  assert.deepEqual(
    [cfStats.pair3.amend, cfStats.pair3.repair, cfStats.pair3.latestTool, cfStats.pair3.allUsersAndLatest],
    [44, 58, 63, 44],
  );
  assert.deepEqual(
    [cfStats.pair4.amend, cfStats.pair4.repair, cfStats.pair4.latestTool, cfStats.pair4.allUsersAndLatest],
    [63, 63, 0, 0],
  );

  // Formal Dafny proof that Pair 4's stronger P2 still admits retaining all users + latest tool pair!
  const ex6Escape: ContextInput = {
    kinds: [KIND_USER, KIND_USER, KIND_TOOL_CALL, KIND_TOOL_RESULT, KIND_TOOL_CALL, KIND_TOOL_RESULT],
    tokens: [30, 30, 15, 140, 15, 45],
    callIds: [0, 0, 1, 1, 2, 2],
    budget: 180,
  };
  assert.deepEqual(pair4Fn(structuredClone(ex6Escape)), [0, 1], "Pair 4 drops all tools on overflowing 6-event log");
  assert.equal(
    classifySpecOnCase(pair4Winner.spec.specDfy, ex6Escape, [0, 1, 4, 5]).verdict,
    "admitted",
    "Pair 4 P2 spec MUST formally admit [0,1,4,5] (all users + latest tool pair)!",
  );
  console.log(
    `[8] Theorem 6 (63-snapshot counterfactual winner audit + Pair 4 formal escapability) VERIFIED:\n` +
      `    Starting P1 -> amend=0/63,  repair=63/63, latestTool=63/63, allUsers+latest=0/58\n` +
      `    Pair 3 win  -> amend=44/63, repair=58/63, latestTool=63/63, allUsers+latest=44/58\n` +
      `    Pair 4 win  -> amend=63/63, repair=63/63, latestTool=0/63,  allUsers+latest=0/58\n` +
      `    6-event overflow: Pair 4 impl -> [0,1]; Pair 4 P2 spec formally ADMITS [0,1,4,5]!`,
  );

  console.log("\nALL RETENTION & GATE HARDENING CHECKS PASSED.");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
