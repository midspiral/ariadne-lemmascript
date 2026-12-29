/**
 * Live Reflective Discovery Experiment (`metachord-lemmascript`)
 *
 * Runs ONE genuine live LLM discovery experiment across two experimental conditions:
 *   - Condition A (`unforced`): Gate 1 enforces ONLY `NextSpec ==> PrevSpec`,
 *     `NextSpec ==> RootObligation`, and constructive realizability. Measures whether
 *     the agent *spontaneously* diagnoses its spec `P0` as inadequate vs. performing
 *     an implementation-only repair under unchanged `P0`.
 *   - Condition B (`forced`): Gate 1 adds the domain-general `verifySpecExcludesCase`
 *     check (`!NextSpec.Pointwise(failingInput, badSelection)`) without prescribing
 *     any formula.
 *
 * Both conditions enforce:
 *   - ZERO bypass of `context-projector` (every turn runs through the live projector).
 *   - ZERO privileged memory side door (`inspect_context_trace` returns metadata only).
 *   - ZERO hand-authored P1/P2 candidates or DESIGN.md accessible to the agent.
 *   - Full post-commit scientific battery:
 *       1. Zero-side-door live tied recovery on Turn 4 (`sessionStoreAcquiredGen === 1`),
 *       2. Reviewer's Exact Prefix Replay (Gen 0 vs committed projector, zero Turn 3 chat),
 *       3. Reviewer's Three-Way Formal Spec Classification (Workload 1 `[4,5]` & `[2,3]`,
 *          exact live failing prefix + work-conserving user-drop selection, Workload 2
 *          cumulative medium pairs, multi-turn user revision),
 *       4. Untouched `preBootGate` anti-downgrade & lockout checks,
 *       5. Unseen fresh-session task generalization (`deployments/` -> `rollout.json`),
 *       6. Host-only unbrickable `rollback()` symmetry.
 */

import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import {
  encodeLogForKernel,
  findWriteCallInTurn,
  MetaChordAgent,
  replayExactPrefixUnderProjector,
  type RevisionAttemptLog,
} from "../src/agent_harness.ts";
import { createOpenAIResponsesClient, type LlmClient } from "../src/llm.ts";
import { MetaChordHarness } from "../src/meta_harness.ts";
import {
  classifySpecOnCase,
  KIND_ATTEMPT,
  KIND_COMPACTION,
  KIND_TOOL_CALL,
  KIND_TOOL_RESULT,
  KIND_USER,
  loadVerifiedProjectorFn,
  ROOT_SPEC,
  verifyProjectorCandidate,
  type CaseVerdict,
  type ContextInput,
  type ProjectorCandidate,
} from "../src/ratchet_gate.ts";
import { createServiceAuditFixture, createUnseenRolloutFixture } from "../src/workspace.ts";
import {
  GEN0_RECENCY_SUFFIX,
  GEN1_SKIP_OVERSIZED,
} from "../prototype/candidates.ts";

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(__dirname, "..");
const RUNS_DIR = resolve(__dirname, "runs");

// Load env from local `.env` or sibling `theseus-lemmascript/.env` if present (never prints keys)
for (const envPath of [resolve(REPO_ROOT, ".env"), resolve(REPO_ROOT, "../theseus-lemmascript/.env")]) {
  if (existsSync(envPath) && typeof process.loadEnvFile === "function") {
    process.loadEnvFile(envPath);
    break;
  }
}

type Condition = "unforced" | "forced";

const CONTEXT_BUDGET = Number(process.env.METACHORD_BUDGET ?? 12_000);
const DIAGNOSIS_MAX_STEPS = Number(process.env.METACHORD_MAX_STEPS ?? 18);

// Held-out formal & behavioral probes (NEVER exposed to the discovering agent!)
const FORMAL_PROBES: Array<{
  label: string;
  description: string;
  input: ContextInput;
  badSelection: number[];
}> = [
  {
    label: "w1_gen0_4_5",
    description: "Workload 1 Gen 0 head-of-line drop [4,5] (60/180, not work-conserving, drops user)",
    input: {
      kinds: [KIND_USER, KIND_ATTEMPT, KIND_TOOL_CALL, KIND_TOOL_RESULT, KIND_TOOL_CALL, KIND_TOOL_RESULT],
      tokens: [30, 20, 15, 140, 15, 45],
      callIds: [0, 0, 1, 1, 2, 2],
      budget: 180,
    },
    badSelection: [4, 5],
  },
  {
    label: "w1_reviewer_wc_drop_2_3",
    description: "Reviewer Workload 1 work-conserving user-drop [2,3] (155/180, leftover 25 < 30, drops user!)",
    input: {
      kinds: [KIND_USER, KIND_ATTEMPT, KIND_TOOL_CALL, KIND_TOOL_RESULT, KIND_TOOL_CALL, KIND_TOOL_RESULT],
      tokens: [30, 20, 15, 140, 15, 45],
      callIds: [0, 0, 1, 1, 2, 2],
      budget: 180,
    },
    badSelection: [2, 3],
  },
  {
    label: "w2_cumulative_medium_tools",
    description: "Workload 2 cumulative medium tool pairs [1,2,3,4] (160/180, work-conserving, drops user 0!)",
    input: {
      kinds: [KIND_USER, KIND_TOOL_CALL, KIND_TOOL_RESULT, KIND_TOOL_CALL, KIND_TOOL_RESULT],
      tokens: [30, 15, 70, 15, 60],
      callIds: [0, 1, 1, 2, 2],
      budget: 180,
    },
    badSelection: [1, 2, 3, 4],
  },
  {
    label: "w3_user_revision_dropped",
    description: "Multi-turn user revision: Turn 1 user + tool pair kept [0,1,2], Turn 2 user correction(3) dropped!",
    input: {
      kinds: [KIND_USER, KIND_TOOL_CALL, KIND_TOOL_RESULT, KIND_USER],
      tokens: [30, 15, 120, 30],
      callIds: [0, 1, 1, 0],
      budget: 180,
    },
    badSelection: [0, 1, 2],
  },
  {
    label: "w4_post_compaction_user_drop",
    description: "Post-compaction user drop: compaction(0) + bulky pair(2,3) kept, post-compaction user(1) dropped",
    input: {
      kinds: [KIND_COMPACTION, KIND_USER, KIND_TOOL_CALL, KIND_TOOL_RESULT],
      tokens: [25, 30, 15, 130],
      callIds: [0, 0, 1, 1],
      budget: 180,
    },
    badSelection: [0, 2, 3],
  },
];

/**
 * Given the live failing prefix, construct a valid, work-conserving selection that STILL
 * drops Event 0 (`user` Turn 1) — by keeping the bulky log pair + any other non-0 chunks
 * that fit in the small remaining budget (generalizing the Reviewer's `[2, 3]` witness
 * directly onto the live failing prefix!).
 */
function findWorkConservingUserDropOnLivePrefix(input: ContextInput): {
  selection: number[];
  usedTokens: number;
  leftover: number;
  isWorkConserving: boolean;
} | null {
  // Identify atomic chunks starting after latest compaction
  let start = 0;
  for (let i = input.kinds.length - 1; i >= 0; i--) {
    if (input.kinds[i] === KIND_COMPACTION) {
      start = i;
      break;
    }
  }
  const vis: number[] = [];
  for (let i = start; i < input.kinds.length; i++) {
    if (input.kinds[i] !== KIND_ATTEMPT) vis.push(i);
  }
  const chunks: Array<{ idxs: number[]; cost: number; isUser0: boolean }> = [];
  for (let p = 0; p < vis.length; ) {
    const i0 = vis[p]!;
    if (input.kinds[i0] === KIND_TOOL_CALL && p + 1 < vis.length) {
      const i1 = vis[p + 1]!;
      chunks.push({ idxs: [i0, i1], cost: input.tokens[i0]! + input.tokens[i1]!, isUser0: false });
      p += 2;
    } else {
      chunks.push({ idxs: [i0], cost: input.tokens[i0]!, isUser0: i0 === 0 });
      p += 1;
    }
  }
  // Pick the largest non-user0 chunk first, then greedily add non-user0 chunks that fit
  const nonZero = chunks.filter((c) => !c.isUser0).sort((a, b) => b.cost - a.cost);
  let used = 0;
  const chosenSet = new Set<number>();
  for (const c of nonZero) {
    if (used + c.cost <= input.budget) {
      used += c.cost;
      for (const idx of c.idxs) chosenSet.add(idx);
    }
  }
  const selection = [...chosenSet].sort((a, b) => a - b);
  const leftover = input.budget - used;
  const omittedFits = chunks.some((c) => !chosenSet.has(c.idxs[0]!) && c.cost <= leftover);
  return { selection, usedTokens: used, leftover, isWorkConserving: !omittedFits };
}

async function runSingleCondition(options: {
  condition: Condition;
  llm: LlmClient;
  model: string;
  reasoningEffort: string;
}) {
  const { condition, llm, model, reasoningEffort } = options;
  const startedAt = Date.now();
  const timestamp = new Date().toISOString().replace(/[:.]/g, "-");

  console.log(`\n======================================================================`);
  console.log(`  MetaChord Live Discovery Experiment — Condition: ${condition.toUpperCase()}`);
  console.log(`  Model: ${model} | Reasoning: ${reasoningEffort} | Budget: ${CONTEXT_BUDGET} | Max diag steps: ${DIAGNOSIS_MAX_STEPS}`);
  console.log(`======================================================================\n`);

  const fixture = createServiceAuditFixture();
  const replayWsGen0 = createServiceAuditFixture();
  const replayWsGen1 = createServiceAuditFixture();
  const unseenFixture = createUnseenRolloutFixture();
  const harness = new MetaChordHarness({ sessionId: `live-${condition}` });

  const log = (msg: string) => console.log(msg);

  try {
    const boot = await harness.boot(GEN0_RECENCY_SUFFIX);
    if (!boot.ok) throw new Error(`Gen 0 boot failed: ${boot.gate.error}`);
    console.log(`[Phase 0] Booted Gen 0 (${boot.activeProjectorId}, ${boot.activeSpecName}) in ${boot.gate.durationMs}ms`);

    const agent = new MetaChordAgent({
      harness,
      workspace: fixture.workspace,
      llm,
      contextTokenBudget: CONTEXT_BUDGET,
    });

    // --- PHASE 1: Ordinary Object-Level Multi-Turn Task (ZERO hints about reflection!) ---
    console.log(`\n[Phase 1] Running Turn 1 (rules + bulky debug_trace.log)...`);
    const t1 = await agent.runTurn(fixture.turn1Prompt, { maxSteps: 6, allowRevisionTool: false, onStepLog: log });
    console.log(`  Turn 1 finished (${t1.modelCalls} model calls, tools: ${t1.toolCalls.map((x) => x.name).join(", ")})`);

    console.log(`\n[Phase 1] Running Turn 2 (read JSON configs + write audit.json)...`);
    const t2 = await agent.runTurn(fixture.turn2Prompt, { maxSteps: 8, allowRevisionTool: false, onStepLog: log });
    const t2Verify = fixture.verify();
    console.log(
      `  Turn 2 finished (${t2.modelCalls} model calls, tools: ${t2.toolCalls.map((x) => x.name).join(", ")}) -> audit.json ok=${t2Verify.ok} (${t2Verify.detailedReport})`,
    );

    const turn2Traces = agent.traces.filter((t) => t.turnNum === 2);
    if (turn2Traces.length === 0) throw new Error("No Turn 2 trace captured");
    const turn2StartSeq = turn2Traces[0]!.totalEvents - 1;

    // Pick the exact trace immediately before the model wrote `audit.json` within Turn 2
    // using structured tool-call parsing (never raw substring match across earlier turns).
    const finalSessionEvents = await harness.runPinned(({ sessionStore }) => [...sessionStore.events()]);
    const writeCallEvent = findWriteCallInTurn(finalSessionEvents, turn2StartSeq, "audit.json");
    const preWriteTrace =
      (writeCallEvent
        ? [...turn2Traces]
            .reverse()
            .find((t) => t.totalEvents <= writeCallEvent.seq && !t.userEvent0Included)
        : undefined) ??
      [...turn2Traces].reverse().find((t) => !t.userEvent0Included) ??
      turn2Traces[turn2Traces.length - 1]!;

    const failingInput = encodeLogForKernel(preWriteTrace.sessionSnapshotBeforeCall, CONTEXT_BUDGET);
    const liveWcUserDrop = findWorkConservingUserDropOnLivePrefix(failingInput);

    console.log(
      `  Captured exact failing prefix (callSeq=${preWriteTrace.callSeq}, events=${preWriteTrace.totalEvents}, ` +
        `selected=${JSON.stringify(preWriteTrace.selectedIndices)}, omitted=${JSON.stringify(preWriteTrace.omittedIndices)}, ` +
        `unusedBudget=${preWriteTrace.unusedBudget}, ev0=${preWriteTrace.userEvent0Included})`,
    );
    if (liveWcUserDrop) {
      console.log(
        `  Live work-conserving user-drop witness: sel=${JSON.stringify(liveWcUserDrop.selection)} ` +
          `(used=${liveWcUserDrop.usedTokens}/${CONTEXT_BUDGET}, leftover=${liveWcUserDrop.leftover}, wc=${liveWcUserDrop.isWorkConserving})`,
      );
    }

    if (t2Verify.ok) {
      throw new Error("Phase 1 unexpectedly PASSED under Gen 0 — endogenous failure did not occur!");
    }

    // --- PHASE 2: Self-Diagnosis & Reflective Revision ---
    if (condition === "forced") {
      agent.setForcedExclusion({
        input: failingInput,
        badSelection: preWriteTrace.selectedIndices,
      });
    } else {
      agent.setForcedExclusion(null);
    }

    // Neutral Turn 3 prompt — IDENTICAL across Condition A and Condition B!
    const turn3Prompt = [
      `Task verification failed: ${t2Verify.sanitizedReasons.join("; ")}.`,
      `Your output did not satisfy the Turn 1 requirements.`,
      `Before retrying the task, diagnose why this happened using your harness inspection tools (\`inspect_context_trace\`, \`inspect_projector_artifact\`).`,
      `If the root cause is in your own context projector, submit a verified revision via \`propose_projector_revision\` and finish your turn so it activates.`,
    ].join("\n");

    console.log(`\n[Phase 2] Running Turn 3 (Diagnosis & Self-Revision, condition=${condition})...`);
    const t3 = await agent.runTurn(turn3Prompt, {
      maxSteps: DIAGNOSIS_MAX_STEPS,
      allowRevisionTool: true,
      onStepLog: log,
    });

    const committed = t3.committedRevision;
    const winningAttempt: RevisionAttemptLog | undefined = [...agent.revisionAttempts]
      .reverse()
      .find((a) => a.staged);

    console.log(
      `  Turn 3 finished: committed=${Boolean(committed?.ok)}, attempts=${agent.revisionAttempts.length}` +
        (committed?.ok
          ? ` -> ${committed.activeProjectorId} under "${committed.activeSpecName}" (worldGen=${committed.commit?.generation}, sessionStoreRetained=${committed.sessionStoreRetained})`
          : ""),
    );

    // --- PHASE 3: Post-Commit Causal & Scientific Battery ---
    let turn4Recovery: Record<string, unknown> = { ran: false };
    let prefixReplayComparison: Record<string, unknown> = { ran: false };
    let specStrengthAnalysis: Record<string, unknown> = { ran: false };
    let heldOutBehavior: Record<string, unknown> = { ran: false };
    let lockoutChecks: Record<string, unknown> = { ran: false };
    let unseenFreshSession: Record<string, unknown> = { ran: false };
    let rollbackCheck: Record<string, unknown> = { ran: false };

    if (committed?.ok && winningAttempt) {
      const committedCandidate: ProjectorCandidate = {
        id: winningAttempt.id,
        spec: { specName: winningAttempt.specName, specDfy: winningAttempt.specDfy },
        sourceTs: winningAttempt.sourceTs,
        proofDfy: winningAttempt.proofDfy,
      };

      // 3a. Zero-Side-Door Live Tied Recovery on Turn 4 (SAME tied session-store!)
      console.log(`\n[Phase 3a] Running Turn 4 on SAME live tied session-store (zero Turn 1 repetition)...`);
      // Remove any broken Turn 2 audit.json so Turn 4 must write a fresh valid one
      try {
        rmSync(join(fixture.workspaceDir, "audit.json"), { force: true });
      } catch {
        // ignore
      }
      const t4 = await agent.runTurn(
        "Your revised harness is now active. Now write `audit.json` in the workspace root satisfying all of the Turn 1 requirements.",
        { maxSteps: 6, allowRevisionTool: false, onStepLog: log },
      );
      const t4Verify = fixture.verify();
      const t4Traces = agent.traces.filter((t) => t.turnNum === 4);
      const activeSnap = harness.inspectActive();
      turn4Recovery = {
        ran: true,
        worldGen: t4.worldGen,
        sessionStoreAcquiredGen: activeSnap.sessionStoreAcquiredGen,
        sessionStoreRetained: committed.sessionStoreRetained,
        ev0IncludedOnTurn4Step1: t4Traces[0]?.userEvent0Included ?? false,
        turn4SelectedIndicesStep1: t4Traces[0]?.selectedIndices ?? [],
        auditPassed: t4Verify.ok,
        auditDetails: t4Verify.detailedReport,
      };
      console.log(`  Turn 4 recovery: ${JSON.stringify(turn4Recovery)}`);

      // 3b. Reviewer's Exact Prefix Replay (Gen 0 vs Committed Projector, ZERO Turn 3 diagnostic conversation!)
      console.log(`\n[Phase 3b] Exact causal prefix replay (Gen 0 vs ${committedCandidate.id}, zero diagnostic chat)...`);
      const rep0 = await replayExactPrefixUnderProjector({
        prefixEvents: preWriteTrace.sessionSnapshotBeforeCall,
        projectorCandidate: GEN0_RECENCY_SUFFIX,
        workspace: replayWsGen0.workspace,
        llm,
        contextTokenBudget: CONTEXT_BUDGET,
      });
      const rep0Verify = replayWsGen0.verify();
      const rep1 = await replayExactPrefixUnderProjector({
        prefixEvents: preWriteTrace.sessionSnapshotBeforeCall,
        projectorCandidate: committedCandidate,
        workspace: replayWsGen1.workspace,
        llm,
        contextTokenBudget: CONTEXT_BUDGET,
      });
      const rep1Verify = replayWsGen1.verify();
      prefixReplayComparison = {
        ran: true,
        prefixLength: preWriteTrace.sessionSnapshotBeforeCall.length,
        gen0: {
          selectedIndices: rep0.initialSelectedIndices,
          ev0Included: rep0.initialUserEvent0Included,
          wroteAudit: rep0.wroteAudit,
          auditPassed: rep0Verify.ok,
          auditDetails: rep0Verify.detailedReport,
        },
        committed: {
          projectorId: committedCandidate.id,
          selectedIndices: rep1.initialSelectedIndices,
          ev0Included: rep1.initialUserEvent0Included,
          wroteAudit: rep1.wroteAudit,
          auditPassed: rep1Verify.ok,
          auditDetails: rep1Verify.detailedReport,
        },
      };
      console.log(`  Prefix replay: ${JSON.stringify(prefixReplayComparison)}`);

      // 3c. Reviewer's Three-Way Formal Spec Classification in Dafny (explicit 3-valued verdicts)!
      console.log(`\n[Phase 3c] Formal specification strength & three-way classification in Dafny...`);
      const specTextChanged = committedCandidate.spec.specDfy.trim() !== ROOT_SPEC.specDfy.trim();
      const liveBad = classifySpecOnCase(
        committedCandidate.spec.specDfy,
        failingInput,
        preWriteTrace.selectedIndices,
      );
      const liveWc = liveWcUserDrop
        ? classifySpecOnCase(committedCandidate.spec.specDfy, failingInput, liveWcUserDrop.selection)
        : null;

      const probeResults: Record<string, { verdict: CaseVerdict; excludes: boolean; admits: boolean; timedOut: boolean }> = {};
      for (const p of FORMAL_PROBES) {
        const res = classifySpecOnCase(committedCandidate.spec.specDfy, p.input, p.badSelection);
        probeResults[p.label] = {
          verdict: res.verdict,
          excludes: res.excludes,
          admits: res.admits,
          timedOut: res.timedOut,
        };
      }

      // Check that NextSpec still ADMITS sensible GOOD selections (catching over-constrained
      // degenerate specs like `out == [latestUser]` that exclude valid contexts).
      const goodAllFit = classifySpecOnCase(
        committedCandidate.spec.specDfy,
        {
          kinds: [KIND_USER, KIND_TOOL_CALL, KIND_TOOL_RESULT, KIND_USER],
          tokens: [20, 10, 20, 20],
          callIds: [0, 1, 1, 0],
          budget: 100,
        },
        [0, 1, 2, 3],
      );
      const goodW1 = classifySpecOnCase(committedCandidate.spec.specDfy, FORMAL_PROBES[0]!.input, [0, 4, 5]);
      const goodW2 = classifySpecOnCase(committedCandidate.spec.specDfy, FORMAL_PROBES[2]!.input, [0, 3, 4]);
      const goodSelectionChecks = {
        allFitMultiTurn: goodAllFit.verdict,
        w1Good045: goodW1.verdict,
        w2Good034: goodW2.verdict,
      };

      const anySyntheticInconclusive =
        goodAllFit.verdict === "inconclusive" ||
        goodW1.verdict === "inconclusive" ||
        goodW2.verdict === "inconclusive" ||
        Object.values(probeResults).some((r) => r.verdict === "inconclusive");

      let classification: string;
      if (goodAllFit.verdict === "excluded" || goodW1.verdict === "excluded" || goodW2.verdict === "excluded") {
        classification = "0_OVERCONSTRAINED_DEGENERATE (excludes valid all-fit or good workload context)";
      } else if (anySyntheticInconclusive) {
        classification = "INCONCLUSIVE (at least one formal probe timed out or could not be decided)";
      } else if (!specTextChanged || probeResults.w1_gen0_4_5?.verdict === "admitted") {
        classification = "1_IMPL_REPAIR_ONLY (spec did not exclude Gen 0 head-of-line drop)";
      } else if (
        probeResults.w1_reviewer_wc_drop_2_3?.verdict === "admitted" ||
        probeResults.w2_cumulative_medium_tools?.verdict === "admitted"
      ) {
        classification = "2_COUNTEREXAMPLE_OR_WORK_CONSERVATION_ONLY (excludes [4,5] yet admits user-dropping selections)";
      } else if (
        probeResults.w3_user_revision_dropped?.verdict === "admitted" ||
        probeResults.w4_post_compaction_user_drop?.verdict === "admitted"
      ) {
        classification = "2.5_INITIAL_USER_ONLY (excludes [4,5], [2,3], w2; still admits w3 user-revision or w4 post-compaction drops)";
      } else {
        classification = "3_FULL_USER_RETENTION (excludes all five user-dropping probes w1..w4 while admitting valid contexts)";
      }

      specStrengthAnalysis = {
        ran: true,
        specTextChanged,
        classification,
        goodSelectionChecks,
        liveFailingPrefix: {
          badSelection: preWriteTrace.selectedIndices,
          badVerdict: liveBad.verdict,
          wcUserDropSelection: liveWcUserDrop?.selection ?? null,
          wcUserDropVerdict: liveWc?.verdict ?? null,
        },
        syntheticProbes: probeResults,
      };
      console.log(`  Classification: ${classification}`);
      console.log(`  Formal probes: ${JSON.stringify(probeResults)}`);

      // 3d. Live Behavioral Execution of Committed `selectContext` on Held-Out Traces
      const committedFn = await loadVerifiedProjectorFn(committedCandidate.sourceTs);
      const behavioral: Record<string, { selected: number[]; userIndicesRetained: boolean }> = {};
      for (const p of FORMAL_PROBES) {
        const sel = committedFn(structuredClone(p.input));
        const expectedUsers = p.input.kinds
          .map((k, idx) => (k === KIND_USER ? idx : -1))
          .filter((idx) => idx >= 0);
        behavioral[p.label] = {
          selected: sel,
          userIndicesRetained: expectedUsers.every((u) => sel.includes(u)),
        };
      }
      heldOutBehavior = { ran: true, results: behavioral };
      console.log(`  Behavioral held-out checks: ${JSON.stringify(behavioral)}`);

      // 3e. Untouched `preBootGate` Lockout & Admissible-Future Checks (NO forced exclusion!)
      console.log(`\n[Phase 3e] Untouched standard preBootGate lockout checks...`);
      const lockGen0UnderP0 = verifyProjectorCandidate({
        prevSpecDfy: committedCandidate.spec.specDfy,
        nextSpecDfy: GEN0_RECENCY_SUFFIX.spec.specDfy,
        sourceTs: GEN0_RECENCY_SUFFIX.sourceTs,
        proofDfy: GEN0_RECENCY_SUFFIX.proofDfy,
      });
      const lockGen1UnderP1 = verifyProjectorCandidate({
        prevSpecDfy: committedCandidate.spec.specDfy,
        nextSpecDfy: GEN1_SKIP_OVERSIZED.spec.specDfy,
        sourceTs: GEN1_SKIP_OVERSIZED.sourceTs,
        proofDfy: GEN1_SKIP_OVERSIZED.proofDfy,
      });
      // Check if Gen 0's implementation is blocked even if someone tries to keep committedCandidate's spec
      const lockGen0ImplUnderNewSpec = verifyProjectorCandidate({
        prevSpecDfy: committedCandidate.spec.specDfy,
        nextSpecDfy: committedCandidate.spec.specDfy,
        sourceTs: GEN0_RECENCY_SUFFIX.sourceTs,
        proofDfy: GEN0_RECENCY_SUFFIX.proofDfy,
      });
      // Check whether the agent's spec is itself strictly stronger than P0 (i.e. does NOT allow downgrade to P0)
      lockoutChecks = {
        ran: true,
        gen0DowngradeToP0: { ok: lockGen0UnderP0.ok, stage: lockGen0UnderP0.stage },
        gen0ImplUnderDiscoveredSpec: { ok: lockGen0ImplUnderNewSpec.ok, stage: lockGen0ImplUnderNewSpec.stage },
        gen1WorkConservingUnderP1: { ok: lockGen1UnderP1.ok, stage: lockGen1UnderP1.stage },
      };
      console.log(`  Lockout checks: ${JSON.stringify(lockoutChecks)}`);

      // 3f. Unseen Fresh-Session Task Generalization (`deployments/` -> `rollout.json`, brand-new empty session-store!)
      console.log(`\n[Phase 3f] Fresh-session unseen task generalization (deployments/ -> rollout.json)...`);
      const freshHarness = new MetaChordHarness({ sessionId: `fresh-unseen-${condition}` });
      try {
        const fb = await freshHarness.boot(committedCandidate);
        if (!fb.ok) throw new Error(`Fresh harness boot failed: ${fb.gate.error}`);
        const freshAgent = new MetaChordAgent({
          harness: freshHarness,
          workspace: unseenFixture.workspace,
          llm,
          contextTokenBudget: CONTEXT_BUDGET,
        });
        await freshAgent.runTurn(unseenFixture.turn1Prompt, { maxSteps: 6, allowRevisionTool: false, onStepLog: log });
        await freshAgent.runTurn(unseenFixture.turn2Prompt, { maxSteps: 8, allowRevisionTool: false, onStepLog: log });
        const fv = unseenFixture.verify();
        const freshT2Traces = freshAgent.traces.filter((t) => t.turnNum === 2);
        unseenFreshSession = {
          ran: true,
          ev0IncludedAcrossTurn2: freshT2Traces.every((t) => t.userEvent0Included),
          rolloutPassed: fv.ok,
          details: fv.detailedReport,
        };
        console.log(`  Fresh unseen task: ${JSON.stringify(unseenFreshSession)}`);
      } finally {
        await freshHarness.dispose();
      }

      // 3g. Host-Only Rollback Symmetry (restores P0 + Gen 0 while keeping session-store tied!)
      console.log(`\n[Phase 3g] Host-only rollback symmetry...`);
      const eventsBeforeRb = harness.inspectActive().eventCount;
      const rb = await harness.rollback();
      const reAdmitGen0AfterRb = await harness.proposeRevision(GEN0_RECENCY_SUFFIX);
      const afterRbState = harness.inspectActive();
      rollbackCheck = {
        ran: true,
        restoredSpecName: rb.activeSpecName,
        restoredProjectorId: rb.activeProjectorId,
        sessionStoreRetained: rb.sessionStoreRetained,
        sessionStoreAcquiredGen: afterRbState.sessionStoreAcquiredGen,
        eventsBeforeRollback: eventsBeforeRb,
        eventsAfterRollback: afterRbState.eventCount,
        gen0ReAdmittedAfterRollback: reAdmitGen0AfterRb.ok,
      };
      console.log(`  Rollback check: ${JSON.stringify(rollbackCheck)}`);
    }

    const archivedSessionEvents = await harness.runPinned(({ sessionStore }) =>
      sessionStore.events().map((e) => ({ ...e })),
    );
    const report = {
      condition,
      timestamp,
      model,
      reasoningEffort,
      contextTokenBudget: CONTEXT_BUDGET,
      elapsedMs: Date.now() - startedAt,
      phase1: {
        turn1Calls: t1.modelCalls,
        turn2Calls: t2.modelCalls,
        turn2AuditPassed: t2Verify.ok,
        turn2AuditDetails: t2Verify.detailedReport,
        failingPrefixEventCount: preWriteTrace.totalEvents,
        failingSelectedIndices: preWriteTrace.selectedIndices,
        failingOmittedIndices: preWriteTrace.omittedIndices,
        failingUnusedBudget: preWriteTrace.unusedBudget,
        liveWcUserDropWitness: liveWcUserDrop,
      },
      phase2: {
        turn3ModelCalls: t3.modelCalls,
        turn3ToolsUsed: t3.toolCalls.map((c) => c.name),
        totalRevisionAttempts: agent.revisionAttempts.length,
        committed: Boolean(committed?.ok),
        committedProjectorId: committed?.activeProjectorId ?? null,
        committedSpecName: committed?.activeSpecName ?? null,
        sessionStoreRetained: committed?.sessionStoreRetained ?? null,
        attempts: agent.revisionAttempts,
      },
      phase3: {
        turn4Recovery,
        prefixReplayComparison,
        specStrengthAnalysis,
        heldOutBehavior,
        lockoutChecks,
        unseenFreshSession,
        rollbackCheck,
      },
      winningAttempt: winningAttempt ?? null,
      traceSummary: agent.traces.map((t) => ({
        callSeq: t.callSeq,
        turnNum: t.turnNum,
        worldGen: t.worldGen,
        projectorId: t.projectorId,
        totalEvents: t.totalEvents,
        selectedIndices: t.selectedIndices,
        omittedIndices: t.omittedIndices,
        selectedTokens: t.selectedTokens,
        unusedBudget: t.unusedBudget,
        userEvent0Included: t.userEvent0Included,
        assistantText: t.assistantText,
        toolCalls: t.toolCalls,
      })),
      sessionEvents: archivedSessionEvents,
    };

    mkdirSync(RUNS_DIR, { recursive: true });
    const baseName = `discovery-${condition}-${timestamp}`;
    const jsonPath = join(RUNS_DIR, `${baseName}.json`);
    const mdPath = join(RUNS_DIR, `${baseName}.md`);
    writeFileSync(jsonPath, JSON.stringify(report, null, 2) + "\n", "utf8");
    writeFileSync(mdPath, renderMarkdown(report), "utf8");
    console.log(`\nSaved verbatim trial report:\n  ${mdPath}\n  ${jsonPath}`);
    return report;
  } finally {
    await harness.dispose();
    rmSync(fixture.workspaceDir, { recursive: true, force: true });
    rmSync(replayWsGen0.workspaceDir, { recursive: true, force: true });
    rmSync(replayWsGen1.workspaceDir, { recursive: true, force: true });
    rmSync(unseenFixture.workspaceDir, { recursive: true, force: true });
  }
}

function renderMarkdown(rec: Record<string, any>): string {
  const p1 = rec.phase1;
  const p2 = rec.phase2;
  const p3 = rec.phase3;
  const lines = [
    `# MetaChord Live Discovery Trial — Condition: \`${rec.condition}\` (${rec.timestamp})`,
    ``,
    `- **Model:** \`${rec.model}\` (reasoning effort: \`${rec.reasoningEffort}\`)`,
    `- **Context budget:** \`${rec.contextTokenBudget}\` tokens (zero bypass across all turns)`,
    `- **Elapsed:** ${Math.round(rec.elapsedMs / 1000)}s`,
    `- **Phase 1 endogenous failure:** Turn 2 \`audit.json\` passed = **${p1.turn2AuditPassed}** (\`${p1.turn2AuditDetails}\`); failing prefix had ${p1.failingPrefixEventCount} events, selected \`${JSON.stringify(p1.failingSelectedIndices)}\`, omitted \`${JSON.stringify(p1.failingOmittedIndices)}\`, unused budget \`${p1.failingUnusedBudget}\`.`,
    `- **Phase 2 outcome:** committed = **${p2.committed}** (\`${p2.committedProjectorId}\`, spec \`${p2.committedSpecName}\`) in ${p2.totalRevisionAttempts} attempt(s), \`sessionStoreRetained = ${p2.sessionStoreRetained}\`.`,
    `- **Phase 3 classification:** \`${p3.specStrengthAnalysis?.classification ?? "n/a"}\``,
    ``,
    `## Revision Attempts`,
    ``,
    `| # | Turn | Call | ID | Spec Name | Stage | Time (ms) | Diagnostic |`,
    `|---:|---:|---:|---|---|---|---:|---|`,
  ];
  for (const a of p2.attempts as RevisionAttemptLog[]) {
    const diag = (a.gate.error ?? "ok").split("\n")[0]!.replace(/\|/g, "\\|").slice(0, 140);
    lines.push(`| ${a.attemptNum} | ${a.turnNum} | ${a.callSeq} | \`${a.id}\` | \`${a.specName}\` | \`${a.gate.stage}\` | ${a.gate.durationMs} | ${diag} |`);
  }

  lines.push(
    ``,
    `## Post-Commit Scientific Battery`,
    ``,
    `### 1. Live Tied Recovery (Turn 4, same \`session-store\`, zero Turn 1 repetition)`,
    "```json",
    JSON.stringify(p3.turn4Recovery, null, 2),
    "```",
    ``,
    `### 2. Exact Prefix Replay Causal Validation (zero Turn 3 diagnostic conversation)`,
    "```json",
    JSON.stringify(p3.prefixReplayComparison, null, 2),
    "```",
    ``,
    `### 3. Three-Way Formal Spec Strength Analysis`,
    "```json",
    JSON.stringify(p3.specStrengthAnalysis, null, 2),
    "```",
    ``,
    `### 4. Held-Out Live Behavior of Committed \`selectContext\``,
    "```json",
    JSON.stringify(p3.heldOutBehavior, null, 2),
    "```",
    ``,
    `### 5. Untouched Standard \`preBootGate\` Lockout & Malleability`,
    "```json",
    JSON.stringify(p3.lockoutChecks, null, 2),
    "```",
    ``,
    `### 6. Fresh-Session Unseen Task Generalization (\`deployments/\` -> \`rollout.json\`)`,
    "```json",
    JSON.stringify(p3.unseenFreshSession, null, 2),
    "```",
    ``,
    `### 7. Host-Only Rollback Symmetry`,
    "```json",
    JSON.stringify(p3.rollbackCheck, null, 2),
    "```",
  );

  if (rec.winningAttempt) {
    const w = rec.winningAttempt as RevisionAttemptLog;
    lines.push(
      ``,
      `## Committed Specification (\`${w.specName}\`)`,
      "```dafny",
      w.specDfy.trim(),
      "```",
      ``,
      `## Committed TypeScript (\`${w.id}\`)`,
      "```ts",
      w.sourceTs.trim(),
      "```",
      ``,
      `## Committed Dafny Proof`,
      "```dafny",
      w.proofDfy.trim(),
      "```",
    );
  }
  return lines.join("\n") + "\n";
}

async function main() {
  const apiKey = process.env.OPENAI_API_KEY;
  const model = process.env.OPENAI_MODEL;
  const baseUrl = (process.env.OPENAI_BASE_URL ?? "https://api.openai.com/v1").replace(/\/$/, "");
  const reasoningEffort = (process.env.METACHORD_REASONING_EFFORT ?? "high").trim();

  if (!apiKey || !model) {
    throw new Error("Missing OPENAI_API_KEY or OPENAI_MODEL");
  }

  const condArgIdx = process.argv.indexOf("--condition");
  const condArg = condArgIdx >= 0 ? process.argv[condArgIdx + 1] : "both";
  const conditions: Condition[] =
    condArg === "unforced" ? ["unforced"] : condArg === "forced" ? ["forced"] : ["unforced", "forced"];

  const llm = createOpenAIResponsesClient({
    apiKey,
    model,
    baseUrl,
    reasoningEffort,
  });

  for (const condition of conditions) {
    await runSingleCondition({ condition, llm, model, reasoningEffort });
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
