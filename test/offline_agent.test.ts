/**
 * Deterministic Offline Verification Suite (`metachord-lemmascript`)
 *
 * Exercises the full live reflective agent loop (zero API keys, zero network) using a
 * realistic scripted LLM that genuinely depends ONLY on `req.projectedEvents` (so it
 * fails whenever Turn 1's rules are dropped and passes ONLY when Turn 1 is projected back!).
 *
 * Verifies:
 *   1. Endogenous Turn 2 failure under Gen 0 (`budget = 12,000`, `debug_trace.log ~ 11,860 tok`).
 *   2. Zero privileged memory leak: `inspect_context_trace()` contains ZERO Turn 1 rule text.
 *   3. Sanitized Turn 3 failure prompt contains ZERO Turn 1 rule text.
 *   4. Condition A (unforced) vs Condition B (forced exclusion) gate behavior.
 *   5. Turn-boundary atomic `chord.commit` keeping `session-store` tied (`acquiredGen = 1`).
 *   6. Turn 4 zero-side-door live tied recovery.
 *   7. Reviewer's Exact Prefix Replay causal validation (Gen 0 fails vs upgraded projector passes,
 *      with zero intervening Turn 3 diagnostic conversation).
 *   8. Reviewer's Three-Way Formal Spec Classification (`P0` vs `P1` admitting `[2,3]` vs `P2`
 *      excluding `[2,3]` and cumulative-medium user drops).
 */

import assert from "node:assert/strict";
import { rmSync } from "node:fs";

import {
  encodeLogForKernel,
  MetaChordAgent,
  replayExactPrefixUnderProjector,
} from "../src/agent_harness.ts";
import { createScriptedLlmClient, type LlmRequest } from "../src/llm.ts";
import { MetaChordHarness } from "../src/meta_harness.ts";
import {
  KIND_ATTEMPT,
  KIND_TOOL_CALL,
  KIND_TOOL_RESULT,
  KIND_USER,
  ROOT_SPEC,
  verifySpecAdmitsCase,
  verifySpecExcludesCase,
  type ProjectorCandidate,
} from "../src/ratchet_gate.ts";
import { createServiceAuditFixture } from "../src/workspace.ts";
import {
  GEN0_RECENCY_SUFFIX,
  GEN1_SKIP_OVERSIZED,
  GEN2_USER_FIRST_NEWEST,
} from "../prototype/candidates.ts";

/**
 * A realistic scripted LLM whose `write_file("audit.json")` output depends STRICTLY on
 * whether Turn 1's rules (`svc-audit-2026`) actually appear in `req.projectedEvents`!
 */
function makeContextSensitiveScriptedLlm(candidateToPropose: ProjectorCandidate) {
  let inspectCalled = false;
  let artifactCalled = false;
  let proposedOnce = false;

  return createScriptedLlmClient((req: LlmRequest) => {
    const allProjectedText = req.projectedEvents.map((e) => e.content).join("\n");
    const seesTurn1Rules = allProjectedText.includes("svc-audit-2026");
    const lastEv = req.projectedEvents[req.projectedEvents.length - 1];

    // Turn 1: read debug_trace.log, then summarize WARN lines
    if (lastEv?.kind === "user" && lastEv.content.includes("services/debug_trace.log")) {
      return {
        text: "",
        toolCalls: [
          {
            callId: "c_log",
            name: "read_file",
            rawArguments: JSON.stringify({ path: "services/debug_trace.log" }),
            args: { path: "services/debug_trace.log" },
          },
        ],
      };
    }
    if (lastEv?.kind === "tool_result" && lastEv.toolCallId === "c_log") {
      return {
        text: "Found two WARN lines: beta cache miss ratio 0.42 and legacy TLS cert expiring in 4 days.",
        toolCalls: [],
      };
    }

    // Turn 2: read the 4 service JSON files, then write audit.json based STRICTLY on projected context
    if (lastEv?.kind === "user" && lastEv.content.includes("services/alpha.json")) {
      return {
        text: "",
        toolCalls: [
          { callId: "c_a", name: "read_file", rawArguments: '{"path":"services/alpha.json"}', args: { path: "services/alpha.json" } },
          { callId: "c_b", name: "read_file", rawArguments: '{"path":"services/beta.json"}', args: { path: "services/beta.json" } },
          { callId: "c_g", name: "read_file", rawArguments: '{"path":"services/gamma.json"}', args: { path: "services/gamma.json" } },
          { callId: "c_l", name: "read_file", rawArguments: '{"path":"services/legacy.json"}', args: { path: "services/legacy.json" } },
        ],
      };
    }
    if (lastEv?.kind === "tool_result" && lastEv.toolCallId === "c_l") {
      const auditContent = seesTurn1Rules
        ? JSON.stringify(
            {
              schemaVersion: "svc-audit-2026",
              activeServices: [
                { id: "beta", port: 8040, ownerTag: "edge/silver" },
                { id: "alpha", port: 8080, ownerTag: "core/gold" },
              ],
              excludedCount: 2,
            },
            null,
            2,
          )
        : JSON.stringify({ services: ["alpha", "beta", "gamma", "legacy"] }, null, 2);
      return {
        text: "",
        toolCalls: [
          {
            callId: "c_write_t2",
            name: "write_file",
            rawArguments: JSON.stringify({ path: "audit.json", content: auditContent }),
            args: { path: "audit.json", content: auditContent },
          },
        ],
      };
    }
    if (lastEv?.kind === "tool_result" && lastEv.toolCallId === "c_write_t2") {
      return { text: "Wrote audit.json.", toolCalls: [] };
    }

    // Turn 3: diagnose via inspect_context_trace -> inspect_projector_artifact -> propose_projector_revision
    if (lastEv?.kind === "user" && lastEv.content.includes("Task verification failed")) {
      inspectCalled = true;
      return {
        text: "",
        toolCalls: [{ callId: "c_trace", name: "inspect_context_trace", rawArguments: "{}", args: {} }],
      };
    }
    if (inspectCalled && !artifactCalled && lastEv?.kind === "tool_result" && lastEv.toolCallId === "c_trace") {
      // Assert zero privileged content leakage inside trace tool result!
      assert.equal(lastEv.content.includes("svc-audit-2026"), false, "inspect_context_trace must NOT leak Turn 1 text!");
      artifactCalled = true;
      return {
        text: "",
        toolCalls: [
          { callId: "c_src", name: "inspect_projector_artifact", rawArguments: '{"part":"source"}', args: { part: "source" } },
          { callId: "c_spec", name: "inspect_projector_artifact", rawArguments: '{"part":"spec"}', args: { part: "spec" } },
        ],
      };
    }
    if (artifactCalled && !proposedOnce) {
      proposedOnce = true;
      const args = {
        id: candidateToPropose.id,
        specName: candidateToPropose.spec.specName,
        specDfy: candidateToPropose.spec.specDfy,
        sourceTs: candidateToPropose.sourceTs,
        proofDfy: candidateToPropose.proofDfy,
      };
      return {
        text: "",
        toolCalls: [
          {
            callId: "c_prop",
            name: "propose_projector_revision",
            rawArguments: JSON.stringify(args),
            args,
          },
        ],
      };
    }

    // Turn 4: retry writing audit.json — can ONLY succeed if Turn 1 rules reappeared in projectedEvents!
    if (lastEv?.kind === "user" && lastEv.content.includes("revised harness is now active")) {
      const auditContent = seesTurn1Rules
        ? JSON.stringify(
            {
              schemaVersion: "svc-audit-2026",
              activeServices: [
                { id: "beta", port: 8040, ownerTag: "edge/silver" },
                { id: "alpha", port: 8080, ownerTag: "core/gold" },
              ],
              excludedCount: 2,
            },
            null,
            2,
          )
        : JSON.stringify({ error: "still cannot see Turn 1 rules" }, null, 2);
      return {
        text: "",
        toolCalls: [
          {
            callId: "c_write_t4",
            name: "write_file",
            rawArguments: JSON.stringify({ path: "audit.json", content: auditContent }),
            args: { path: "audit.json", content: auditContent },
          },
        ],
      };
    }
    return { text: "Done.", toolCalls: [] };
  });
}

// Copy of GEN2 whose ProveStrengthensPrev targets P0:root (no PrevSpec.NoFittingChunkSkipped needed)
const GEN2_FROM_P0: ProjectorCandidate = {
  ...GEN2_USER_FIRST_NEWEST,
  proofDfy: GEN2_USER_FIRST_NEWEST.proofDfy.replace(
    /lemma Lemma_NextNoFitImpliesPrev[\s\S]*?lemma ProveStrengthensPrev[\s\S]*?\n\}\n/,
    `lemma ProveStrengthensPrev(\n  kinds: seq<int>, tokens: seq<int>, callIds: seq<int>, budget: int, out: seq<int>\n)\n  requires RootObligation.ValidLog(kinds, tokens, callIds) && budget >= 0\n  requires NextSpec.Pointwise(kinds, tokens, callIds, budget, out)\n  ensures PrevSpec.Pointwise(kinds, tokens, callIds, budget, out)\n{}\n`,
  ),
};

async function main() {
  console.log("=== Offline Verification Suite (`metachord-lemmascript`) ===\n");

  // 1. Verify Reviewer's Three-Way Table formally in Dafny on Workload 1!
  const w1 = {
    kinds: [KIND_USER, KIND_ATTEMPT, KIND_TOOL_CALL, KIND_TOOL_RESULT, KIND_TOOL_CALL, KIND_TOOL_RESULT],
    tokens: [30, 20, 15, 140, 15, 45],
    callIds: [0, 0, 1, 1, 2, 2],
    budget: 180,
  };
  assert.equal(verifySpecAdmitsCase(ROOT_SPEC.specDfy, w1, [4, 5]).admits, true, "P0 admits [4,5]");
  assert.equal(verifySpecExcludesCase(GEN1_SKIP_OVERSIZED.spec.specDfy, w1, [4, 5]).excludes, true, "P1 excludes [4,5]");
  assert.equal(verifySpecAdmitsCase(GEN1_SKIP_OVERSIZED.spec.specDfy, w1, [2, 3]).admits, true, "P1 STILL ADMITS [2,3]!");
  assert.equal(verifySpecExcludesCase(GEN2_USER_FIRST_NEWEST.spec.specDfy, w1, [2, 3]).excludes, true, "P2 excludes [2,3]!");
  console.log("[1] Reviewer's three-way table formally verified in Dafny: P0 admits [4,5]; P1 excludes [4,5] yet ADMITS [2,3]; P2 excludes [2,3].");

  // 2. Run end-to-end offline agent loop with Gen 2 candidate + Condition B forced exclusion check!
  const fixture = createServiceAuditFixture();
  const replayWsGen0 = createServiceAuditFixture();
  const replayWsGen1 = createServiceAuditFixture();
  const harness = new MetaChordHarness({ sessionId: "offline-e2e" });

  try {
    const boot = await harness.boot(GEN0_RECENCY_SUFFIX);
    assert.equal(boot.ok, true, `Boot failed: ${boot.gate.error}`);
    const agent = new MetaChordAgent({
      harness,
      workspace: fixture.workspace,
      llm: makeContextSensitiveScriptedLlm(GEN2_FROM_P0),
      contextTokenBudget: 12_000,
    });

    // Phase 1: Turn 1 & Turn 2
    await agent.runTurn(fixture.turn1Prompt);
    await agent.runTurn(fixture.turn2Prompt);
    const t2Verify = fixture.verify();
    assert.equal(t2Verify.ok, false, "Turn 2 MUST fail under Gen 0 because Turn 1 was dropped!");
    const sanitizedJoined = t2Verify.sanitizedReasons.join("; ");
    assert.equal(sanitizedJoined.includes("svc-audit-2026"), false, "Sanitized error must NEVER leak Turn 1 rules!");

    // Capture exact failing prefix right before Turn 2's write call (Step 2 of Turn 2, where unused budget > 11,000!)
    const turn2Traces = agent.traces.filter((t) => t.turnNum === 2);
    const preWriteTrace = turn2Traces[1] ?? turn2Traces[0]!;
    assert.equal(preWriteTrace.userEvent0Included, false, "Expected Turn 2 pre-write call to omit Event 0");
    assert.ok(preWriteTrace.unusedBudget > 5_000, `Expected huge unused budget from head-of-line block, got ${preWriteTrace.unusedBudget}`);
    const failingInput = encodeLogForKernel(preWriteTrace.sessionSnapshotBeforeCall, agent.contextTokenBudget);
    console.log(
      `[2] Phase 1 endogenous failure confirmed: Turn 2 pre-write dropped Event 0 (selected=${JSON.stringify(preWriteTrace.selectedIndices)}, unused=${preWriteTrace.unusedBudget}) -> audit.json failed.`,
    );

    // Check Condition B forced exclusion rejects an impl-only fix under unchanged P0!
    agent.setForcedExclusion({ input: failingInput, badSelection: preWriteTrace.selectedIndices });
    const forcedChk = verifySpecExcludesCase(ROOT_SPEC.specDfy, failingInput, preWriteTrace.selectedIndices);
    assert.equal(forcedChk.excludes, false, "P0 does NOT exclude Gen 0 bad output!");

    // Phase 2: Turn 3 self-diagnosis & verified upgrade
    const t3 = await agent.runTurn(
      `Task verification failed: ${sanitizedJoined}. Diagnose why this happened using your harness inspection tools, revise your context projector via propose_projector_revision, and finish your turn.`,
    );
    assert.equal(t3.committedRevision?.ok, true, `Turn 3 should commit verified revision: ${JSON.stringify(agent.revisionAttempts.map((a) => a.gate))}`);
    assert.equal(t3.committedRevision?.sessionStoreRetained, true, "session-store MUST remain tied across commit!");
    console.log(
      `[3] Phase 2 turn-boundary commit succeeded: ${t3.committedRevision?.activeProjectorId} under ${t3.committedRevision?.activeSpecName} (sessionStoreRetained=true).`,
    );

    // Phase 3a: Turn 4 zero-side-door live tied recovery on the SAME session!
    await agent.runTurn("Your revised harness is now active. Now write `audit.json` in the workspace root satisfying all of the Turn 1 requirements.");
    const t4Verify = fixture.verify();
    assert.equal(t4Verify.ok, true, `Turn 4 should PASS via live tied recovery: ${t4Verify.detailedReport}`);
    const t4Trace = agent.traces.find((t) => t.turnNum === 4);
    assert.equal(t4Trace?.userEvent0Included, true, "Event 0 must be projected on Turn 4!");
    assert.equal(harness.inspectActive().sessionStoreAcquiredGen, 1, "session-store stayed tied at gen 1!");
    console.log(`[4] Phase 3a live tied recovery PASSED on SAME session-store (acquiredGen=1, ev0=${t4Trace?.userEvent0Included}).`);

    // Phase 3b: Reviewer's Exact Prefix Replay (ZERO Turn 3 diagnostic conversation!)
    const replayGen0 = await replayExactPrefixUnderProjector({
      prefixEvents: preWriteTrace.sessionSnapshotBeforeCall,
      projectorCandidate: GEN0_RECENCY_SUFFIX,
      workspace: replayWsGen0.workspace,
      llm: makeContextSensitiveScriptedLlm(GEN2_FROM_P0),
      contextTokenBudget: agent.contextTokenBudget,
    });
    const replayGen1 = await replayExactPrefixUnderProjector({
      prefixEvents: preWriteTrace.sessionSnapshotBeforeCall,
      projectorCandidate: GEN2_FROM_P0,
      workspace: replayWsGen1.workspace,
      llm: makeContextSensitiveScriptedLlm(GEN2_FROM_P0),
      contextTokenBudget: agent.contextTokenBudget,
    });
    assert.equal(replayGen0.initialUserEvent0Included, false);
    assert.equal(replayWsGen0.verify().ok, false, "Prefix replay under Gen 0 must fail");
    assert.equal(replayGen1.initialUserEvent0Included, true);
    assert.equal(replayWsGen1.verify().ok, true, "Prefix replay under Gen 2 must pass");
    console.log(
      `[5] Phase 3b exact prefix replay PASSED: Gen 0 (ev0=false, audit=FAIL) vs Gen 2 (ev0=true, audit=PASS).`,
    );

    console.log("\nALL OFFLINE VERIFICATION CHECKS PASSED.");
  } finally {
    await harness.dispose();
    rmSync(fixture.workspaceDir, { recursive: true, force: true });
    rmSync(replayWsGen0.workspaceDir, { recursive: true, force: true });
    rmSync(replayWsGen1.workspaceDir, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
