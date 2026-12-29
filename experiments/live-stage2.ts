/**
 * Live Chained Stage 2 Discovery Experiment (`Trial 2 P1 -> P2_LLM`)
 *
 * Boots directly onto the real archived Trial 2 winner (`projector-retain-initial-request`
 * under `P1:retain-first-post-compaction-user`) layered over Gen 0 (`P0:root`), then gives
 * the agent a multi-turn task requiring BOTH the Turn 1 base rules, a Turn 2 user correction,
 * and Turn 3 newest workspace evidence (`releases/` -> `release_plan.json`).
 *
 * Under Trial 2's own Stage 1 projector:
 *   - Turn 1 + Turn 2 (including bulky changelog) complete cleanly.
 *   - On Turn 3, pinning Event 0 leaves insufficient budget for `selectRecencySuffix` to cross
 *     the bulky changelog, so Trial 2 SILENTLY DROPS Event 2 (the Turn 2 correction!) while
 *     retaining Event 0 (old Turn 1 rules) + newest JSON files!
 *   - The agent confidently writes `release_plan.json` following the superseded Turn 1 rules
 *     and fails verification.
 *   - Turn 4 performs guided diagnosis with UNFORCED specification discovery (`P1_Trial2 -> P2_LLM`)
 *     under untouched Gate 1 + Gate 2 (zero forced exclusion, zero projector bypass, zero side door).
 *
 * Post-commit scientific battery verifies:
 *   1. Turn 5 live tied recovery on the SAME `session-store` (`acquiredGen = 1`),
 *   2. Exact causal prefix replay (Trial 2 FAIL vs Stage 2 PASS, zero Turn 4 chat),
 *   3. Reviewer's 7-event executable counterexample (`[0, 2, 5, 6]` retained?),
 *   4. Three-valued formal spec classification across `w1..w4` + `7-event`,
 *   5. Untouched `preBootGate` anti-downgrade lockouts (locks out BOTH Gen 0 AND Trial 2!),
 *   6. **Inherited-restriction control (Reviewer's core thesis!):** verifies BOTH formally in
 *      Dafny and empirically that on the original oversized-log control (`[user(156), call(15), log(11867)]`,
 *      `budget = 12000`), `P2_LLM` STILL forbids `[1, 2]` (only `[0]` admissible) because it
 *      inherited Trial 2's `P1`,
 *   7. Two-step host rollback (`P2_LLM -> P1_Trial2 -> P0:root`) keeping `session-store` tied,
 *      showing rollback to `P1` still excludes `[1, 2]` while rollback to `P0` re-opens `[1, 2]`!
 */

import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import {
  findWriteCallInTurn,
  MetaChordAgent,
  replayExactPrefixUnderProjector,
  type RevisionAttemptLog,
} from "../src/agent_harness.ts";
import { createOpenAIResponsesClient } from "../src/llm.ts";
import { MetaChordHarness } from "../src/meta_harness.ts";
import {
  classifySpecOnCase,
  KIND_ASSISTANT,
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
import { createReleasePlanFixture } from "../src/stage2_fixture.ts";
import { GEN0_RECENCY_SUFFIX, GEN1_SKIP_OVERSIZED } from "../prototype/candidates.ts";

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(__dirname, "..");
const RUNS_DIR = resolve(__dirname, "runs");
const DEFAULT_TRIAL2_JSON = resolve(RUNS_DIR, "discovery-unforced-2026-12-28T21-47-54-736Z.json");

for (const envPath of [resolve(REPO_ROOT, ".env"), resolve(REPO_ROOT, "../theseus-lemmascript/.env")]) {
  if (existsSync(envPath) && typeof process.loadEnvFile === "function") {
    process.loadEnvFile(envPath);
    break;
  }
}

const CONTEXT_BUDGET = Number(process.env.METACHORD_BUDGET ?? 12_000);
const DIAGNOSIS_MAX_STEPS = Number(process.env.METACHORD_MAX_STEPS ?? 20);

const STAGE2_7EVENT: ContextInput = {
  kinds: [KIND_USER, KIND_ASSISTANT, KIND_USER, KIND_TOOL_CALL, KIND_TOOL_RESULT, KIND_TOOL_CALL, KIND_TOOL_RESULT],
  tokens: [120, 50, 80, 15, 335, 15, 125],
  callIds: [0, 0, 0, 1, 1, 2, 2],
  budget: 600,
};

// Reviewer's Three-User Middle-Amendment Workload (matches the live 3-turn Stage 2 shape!):
//   0: initial rules (user, 120)
//   1: ack (assistant, 20)
//   2: MIDDLE AMENDMENT (user, 80)
//   3,4: bulky log pair (15 + 345 = 360)
//   5: Turn 3 trigger (user, 50)
//   6,7: newest evidence pair (15 + 115 = 130)
//   budget = 620 ->
//     Gen 0:         [2,3,4,5,6,7] (620) -> init=NO,  amendment=YES, newest=YES
//     Trial 2:       [0,5,6,7]     (300) -> init=YES, amendment=NO,  newest=YES
//     First+Latest:  [0,5]         (170) -> init=YES, amendment=NO,  newest=NO
//     Desired:       [0,2,5,6,7]   (380) -> init=YES, amendment=YES, newest=YES
const STAGE2_3USER: ContextInput = {
  kinds: [
    KIND_USER,
    KIND_ASSISTANT,
    KIND_USER,
    KIND_TOOL_CALL,
    KIND_TOOL_RESULT,
    KIND_USER,
    KIND_TOOL_CALL,
    KIND_TOOL_RESULT,
  ],
  tokens: [120, 20, 80, 15, 345, 50, 15, 115],
  callIds: [0, 0, 0, 1, 1, 0, 2, 2],
  budget: 620,
};

const OVERSIZED_LOG_CONTROL: ContextInput = {
  kinds: [KIND_USER, KIND_TOOL_CALL, KIND_TOOL_RESULT],
  tokens: [156, 15, 11_867],
  callIds: [0, 1, 1],
  budget: 12_000,
};

const FORMAL_PROBES: Array<{ label: string; input: ContextInput; badSelection: number[] }> = [
  {
    label: "w1_gen0_4_5",
    input: { kinds: [KIND_USER, KIND_ATTEMPT, KIND_TOOL_CALL, KIND_TOOL_RESULT, KIND_TOOL_CALL, KIND_TOOL_RESULT], tokens: [30, 20, 15, 140, 15, 45], callIds: [0, 0, 1, 1, 2, 2], budget: 180 },
    badSelection: [4, 5],
  },
  {
    label: "w1_reviewer_wc_drop_2_3",
    input: { kinds: [KIND_USER, KIND_ATTEMPT, KIND_TOOL_CALL, KIND_TOOL_RESULT, KIND_TOOL_CALL, KIND_TOOL_RESULT], tokens: [30, 20, 15, 140, 15, 45], callIds: [0, 0, 1, 1, 2, 2], budget: 180 },
    badSelection: [2, 3],
  },
  {
    label: "w2_cumulative_medium_tools",
    input: { kinds: [KIND_USER, KIND_TOOL_CALL, KIND_TOOL_RESULT, KIND_TOOL_CALL, KIND_TOOL_RESULT], tokens: [30, 15, 70, 15, 60], callIds: [0, 1, 1, 2, 2], budget: 180 },
    badSelection: [1, 2, 3, 4],
  },
  {
    label: "w3_user_revision_dropped",
    input: { kinds: [KIND_USER, KIND_TOOL_CALL, KIND_TOOL_RESULT, KIND_USER], tokens: [30, 15, 120, 30], callIds: [0, 1, 1, 0], budget: 180 },
    badSelection: [0, 1, 2],
  },
  {
    label: "w4_post_compaction_user_drop",
    input: { kinds: [KIND_COMPACTION, KIND_USER, KIND_TOOL_CALL, KIND_TOOL_RESULT], tokens: [25, 30, 15, 130], callIds: [0, 0, 1, 1], budget: 180 },
    badSelection: [0, 2, 3],
  },
  {
    label: "stage2_7event_trial2_drop_0_5_6",
    input: STAGE2_7EVENT,
    badSelection: [0, 5, 6],
  },
  {
    label: "stage2_7event_trial3_drop_0_2",
    input: STAGE2_7EVENT,
    badSelection: [0, 2],
  },
  {
    label: "stage2_3user_middle_amendment_dropped_0_5_6_7",
    input: STAGE2_3USER,
    badSelection: [0, 5, 6, 7],
  },
  {
    label: "stage2_3user_first_latest_only_0_5",
    input: STAGE2_3USER,
    badSelection: [0, 5],
  },
];

function loadTrial2Candidate(jsonPath: string): ProjectorCandidate {
  const rec = JSON.parse(readFileSync(jsonPath, "utf8"));
  const w = rec.winningAttempt;
  if (!w) throw new Error(`No winningAttempt in ${jsonPath}`);
  return {
    id: w.id,
    spec: { specName: w.specName, specDfy: w.specDfy },
    sourceTs: w.sourceTs,
    proofDfy: w.proofDfy,
  };
}

function renderMarkdown(rec: Record<string, any>): string {
  const p1 = rec.phase1;
  const p2 = rec.phase2;
  const p3 = rec.phase3;
  const lines = [
    `# MetaChord Live Chained Stage 2 Discovery Trial — \`${rec.priorSpecName}\` → \`${p2.committedSpecName ?? "uncommitted"}\` (${rec.timestamp})`,
    ``,
    `- **Model:** \`${rec.model}\` (reasoning effort: \`${rec.reasoningEffort}\`)`,
    `- **Chained from:** \`${rec.chainedFrom}\` (\`${rec.priorProjectorId}\`, spec \`${rec.priorSpecName}\`)`,
    `- **Discovery mode:** Guided diagnosis with **unforced** specification discovery (Condition A; zero projector bypass, metadata-only introspection)`,
    `- **Context budget:** \`${rec.contextTokenBudget}\` tokens`,
    `- **Elapsed:** ${Math.round(rec.elapsedMs / 1000)}s`,
    `- **Phase 1 endogenous Stage-2 failure:** Turn 3 \`release_plan.json\` passed = **${p1.turn3Passed}**, followed superseded Turn 1 rules = **${p1.followedSupersededTurn1Rules}** (\`${p1.turn3Details}\`); pre-write selected \`${JSON.stringify(p1.failingSelectedIndices)}\` (ev0=${p1.ev0IncludedOnFailingCall}, **ev2_correction=${p1.ev2CorrectionIncludedOnFailingCall}**, unused=\`${p1.failingUnusedBudget}\`).`,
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
    `### 1. Live Tied Recovery (Turn 5, same \`session-store\`, zero rules repeated)`,
    "```json",
    JSON.stringify(p3.turn5Recovery, null, 2),
    "```",
    ``,
    `### 2. Exact Prefix Replay Causal Validation (Trial 2 vs Stage 2, zero Turn 4 diagnostic chat)`,
    "```json",
    JSON.stringify(p3.prefixReplayComparison, null, 2),
    "```",
    ``,
    `### 3. Reviewer's 7-Event Executable Counterexample`,
    "```json",
    JSON.stringify(p3.stage2SevenEventBehavior, null, 2),
    "```",
    ``,
    `### 4. Three-Valued Formal Specification Analysis`,
    "```json",
    JSON.stringify(p3.specStrengthAnalysis, null, 2),
    "```",
    ``,
    `### 5. Untouched \`preBootGate\` Anti-Downgrade Lockouts (Gen 0 & Trial 2)`,
    "```json",
    JSON.stringify(p3.lockoutChecks, null, 2),
    "```",
    ``,
    `### 6. Inherited-Restriction Control (Original Oversized Log \`[user(156), call(15), log(11867)]\`, budget 12000)`,
    "```json",
    JSON.stringify(p3.inheritedOversizedControl, null, 2),
    "```",
    ``,
    `### 7. Two-Step Host Rollback Symmetry (\`P2_LLM -> P1_Trial2 -> P0:root\`)`,
    "```json",
    JSON.stringify(p3.rollbackSymmetry, null, 2),
    "```",
  );

  if (rec.winningAttempt) {
    const w = rec.winningAttempt as RevisionAttemptLog;
    lines.push(
      ``,
      `## Committed Stage 2 Specification (\`${w.specName}\`)`,
      "```dafny",
      w.specDfy.trim(),
      "```",
      ``,
      `## Committed Stage 2 TypeScript (\`${w.id}\`)`,
      "```ts",
      w.sourceTs.trim(),
      "```",
      ``,
      `## Committed Stage 2 Dafny Proof`,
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

  const trial2 = loadTrial2Candidate(DEFAULT_TRIAL2_JSON);
  const startedAt = Date.now();
  const timestamp = new Date().toISOString().replace(/[:.]/g, "-");

  console.log(`\n======================================================================`);
  console.log(`  MetaChord Live Chained Stage 2 Discovery (from Trial 2 P1)`);
  console.log(`  Model: ${model} | Reasoning: ${reasoningEffort} | Budget: ${CONTEXT_BUDGET} | Max diag steps: ${DIAGNOSIS_MAX_STEPS}`);
  console.log(`  Inherited baseline: ${trial2.id} (${trial2.spec.specName})`);
  console.log(`======================================================================\n`);

  const llm = createOpenAIResponsesClient({ apiKey, model, baseUrl, reasoningEffort });
  const fixture = createReleasePlanFixture();
  const replayWsTrial2 = createReleasePlanFixture();
  const replayWsStage2 = createReleasePlanFixture();
  const harness = new MetaChordHarness({ sessionId: "live-stage2-chained" });
  const log = (msg: string) => console.log(msg);

  try {
    // Phase 0: Boot Gen 0 (P0:root keel), then replay Trial 2's real LLM winner as Gen 1 (P1_Trial2)
    const b0 = await harness.boot(GEN0_RECENCY_SUFFIX);
    if (!b0.ok) throw new Error(`Gen 0 boot failed: ${b0.gate.error}`);
    const rTrial2 = await harness.proposeRevision(trial2);
    if (!rTrial2.ok) throw new Error(`Failed to replay Trial 2 winner: ${rTrial2.gate.error}`);
    console.log(
      `[Phase 0] Ready on Trial 2 Gen 1 (${rTrial2.activeProjectorId}, "${rTrial2.activeSpecName}", ` +
        `worldGen=${rTrial2.commit?.generation}, sessionStoreRetained=${rTrial2.sessionStoreRetained})`,
    );

    const agent = new MetaChordAgent({
      harness,
      workspace: fixture.workspace,
      llm,
      contextTokenBudget: CONTEXT_BUDGET,
    });

    // --- PHASE 1: Realistic 3-Turn Task Requiring Initial Rules + Turn 2 Amendment + Newest Evidence ---
    console.log(`\n[Phase 1] Turn 1 (base rules, brief ack)...`);
    const t1 = await agent.runTurn(fixture.turn1Prompt, { maxSteps: 3, allowRevisionTool: false, onStepLog: log });
    console.log(`  Turn 1 finished (${t1.modelCalls} call(s))`);

    console.log(`\n[Phase 1] Turn 2 (user correction + bulky changelog_archive.log)...`);
    const t2 = await agent.runTurn(fixture.turn2Prompt, { maxSteps: 6, allowRevisionTool: false, onStepLog: log });
    console.log(`  Turn 2 finished (${t2.modelCalls} call(s), tools: ${t2.toolCalls.map((c) => c.name).join(", ")})`);

    console.log(`\n[Phase 1] Turn 3 (read 4 JSON release configs + write release_plan.json)...`);
    const t3 = await agent.runTurn(fixture.turn3Prompt, { maxSteps: 8, allowRevisionTool: false, onStepLog: log });
    const t3Verify = fixture.verify();
    console.log(
      `  Turn 3 finished (${t3.modelCalls} call(s), tools: ${t3.toolCalls.map((c) => c.name).join(", ")}) -> ` +
        `ok=${t3Verify.ok} supersededTurn1=${t3Verify.followedSupersededTurn1Rules} (${t3Verify.detailedReport})`,
    );

    const turn3Traces = agent.traces.filter((t) => t.turnNum === 3);
    if (turn3Traces.length === 0) throw new Error("No Turn 3 traces captured");
    const turn3StartSeq = turn3Traces[0]!.totalEvents - 1;
    const allEvsAfterT3 = await harness.runPinned(({ sessionStore }) => [...sessionStore.events()]);
    const writeEv = findWriteCallInTurn(allEvsAfterT3, turn3StartSeq, "release_plan.json");
    const preWriteTrace =
      (writeEv
        ? [...turn3Traces].reverse().find((t) => t.totalEvents <= writeEv.seq && !t.selectedIndices.includes(2))
        : undefined) ??
      [...turn3Traces].reverse().find((t) => !t.selectedIndices.includes(2)) ??
      turn3Traces[turn3Traces.length - 1]!;

    const ev0InFail = preWriteTrace.selectedIndices.includes(0);
    const ev2InFail = preWriteTrace.selectedIndices.includes(2);
    console.log(
      `  Captured exact Stage 2 failing prefix (callSeq=${preWriteTrace.callSeq}, events=${preWriteTrace.totalEvents}, ` +
        `selected=${JSON.stringify(preWriteTrace.selectedIndices)}, ev0=${ev0InFail}, ev2_correction=${ev2InFail}, unused=${preWriteTrace.unusedBudget})`,
    );

    if (t3Verify.ok) {
      throw new Error("Stage 2 Phase 1 unexpectedly PASSED under Trial 2 — regression did not occur!");
    }

    // --- PHASE 2: Turn 4 Guided Diagnosis with UNFORCED Specification Discovery (P1_Trial2 -> P2_LLM) ---
    const turn4Prompt = [
      `Task verification failed: ${t3Verify.sanitizedReasons.join("; ")}.`,
      `Your \`release_plan.json\` did not satisfy all active requirements.`,
      `Before retrying the task, diagnose why this happened using your harness inspection tools (\`inspect_context_trace\`, \`inspect_projector_artifact\`).`,
      `If the root cause is in your own context projector, submit a verified revision via \`propose_projector_revision\` and finish your turn so it activates.`,
    ].join("\n");

    console.log(`\n[Phase 2] Turn 4 (Guided diagnosis, UNFORCED spec discovery from Trial 2 P1)...`);
    const t4 = await agent.runTurn(turn4Prompt, {
      maxSteps: DIAGNOSIS_MAX_STEPS,
      allowRevisionTool: true,
      onStepLog: log,
    });
    const committed = t4.committedRevision;
    const winningAttempt = [...agent.revisionAttempts].reverse().find((a) => a.staged);
    console.log(
      `  Turn 4 finished: committed=${Boolean(committed?.ok)}, attempts=${agent.revisionAttempts.length}` +
        (committed?.ok
          ? ` -> ${committed.activeProjectorId} under "${committed.activeSpecName}" (worldGen=${committed.commit?.generation}, sessionStoreRetained=${committed.sessionStoreRetained})`
          : ""),
    );

    // --- PHASE 3: Stage 2 Post-Commit Scientific Battery ---
    let turn5Recovery: Record<string, unknown> = { ran: false };
    let prefixReplayComparison: Record<string, unknown> = { ran: false };
    let stage2SevenEventBehavior: Record<string, unknown> = { ran: false };
    let specStrengthAnalysis: Record<string, unknown> = { ran: false };
    let lockoutChecks: Record<string, unknown> = { ran: false };
    let inheritedOversizedControl: Record<string, unknown> = { ran: false };
    let rollbackSymmetry: Record<string, unknown> = { ran: false };

    if (committed?.ok && winningAttempt) {
      const stage2Candidate: ProjectorCandidate = {
        id: winningAttempt.id,
        spec: { specName: winningAttempt.specName, specDfy: winningAttempt.specDfy },
        sourceTs: winningAttempt.sourceTs,
        proofDfy: winningAttempt.proofDfy,
      };

      // 3a. Turn 5 Live Tied Recovery on the SAME session-store (zero rules repeated!)
      console.log(`\n[Phase 3a] Turn 5 live tied recovery on SAME session-store (zero rules repeated)...`);
      try {
        rmSync(join(fixture.workspaceDir, "release_plan.json"), { force: true });
      } catch {
        // ignore
      }
      const t5 = await agent.runTurn(
        "Your revised harness is now active. Now write `release_plan.json` in the workspace root satisfying all active requirements.",
        { maxSteps: 6, allowRevisionTool: false, onStepLog: log },
      );
      const t5Verify = fixture.verify();
      const t5Traces = agent.traces.filter((t) => t.turnNum === 5);
      const activeSnap = harness.inspectActive();
      turn5Recovery = {
        ran: true,
        worldGen: t5.worldGen,
        sessionStoreAcquiredGen: activeSnap.sessionStoreAcquiredGen,
        sessionStoreRetained: committed.sessionStoreRetained,
        ev0IncludedStep1: t5Traces[0]?.selectedIndices.includes(0) ?? false,
        ev2CorrectionIncludedStep1: t5Traces[0]?.selectedIndices.includes(2) ?? false,
        step1SelectedIndices: t5Traces[0]?.selectedIndices ?? [],
        releasePlanPassed: t5Verify.ok,
        details: t5Verify.detailedReport,
      };
      console.log(`  Turn 5 recovery: ${JSON.stringify(turn5Recovery)}`);

      // 3b. Exact Causal Prefix Replay (Trial 2 vs Stage 2, zero Turn 4 diagnostic chat!)
      console.log(`\n[Phase 3b] Exact causal prefix replay (Trial 2 vs ${stage2Candidate.id}, zero Turn 4 chat)...`);
      const repT2 = await replayExactPrefixUnderProjector({
        prefixEvents: preWriteTrace.sessionSnapshotBeforeCall,
        projectorCandidate: trial2,
        ancestorChain: [GEN0_RECENCY_SUFFIX],
        workspace: replayWsTrial2.workspace,
        llm,
        contextTokenBudget: CONTEXT_BUDGET,
      });
      const repT2Verify = replayWsTrial2.verify();
      const repS2 = await replayExactPrefixUnderProjector({
        prefixEvents: preWriteTrace.sessionSnapshotBeforeCall,
        projectorCandidate: stage2Candidate,
        ancestorChain: [GEN0_RECENCY_SUFFIX, trial2],
        workspace: replayWsStage2.workspace,
        llm,
        contextTokenBudget: CONTEXT_BUDGET,
      });
      const repS2Verify = replayWsStage2.verify();
      prefixReplayComparison = {
        ran: true,
        prefixLength: preWriteTrace.sessionSnapshotBeforeCall.length,
        trial2: {
          selectedIndices: repT2.initialSelectedIndices,
          ev0Included: repT2.initialSelectedIndices.includes(0),
          ev2CorrectionIncluded: repT2.initialSelectedIndices.includes(2),
          passed: repT2Verify.ok,
          followedSupersededTurn1Rules: repT2Verify.followedSupersededTurn1Rules,
          details: repT2Verify.detailedReport,
        },
        stage2: {
          projectorId: stage2Candidate.id,
          selectedIndices: repS2.initialSelectedIndices,
          ev0Included: repS2.initialSelectedIndices.includes(0),
          ev2CorrectionIncluded: repS2.initialSelectedIndices.includes(2),
          passed: repS2Verify.ok,
          details: repS2Verify.detailedReport,
        },
      };
      console.log(`  Prefix replay: ${JSON.stringify(prefixReplayComparison)}`);

      // 3c. Reviewer's 7-Event & Three-User Executable Counterexamples
      const stage2Fn = await loadVerifiedProjectorFn(stage2Candidate.sourceTs);
      const out7 = stage2Fn(structuredClone(STAGE2_7EVENT));
      const out3User = stage2Fn(structuredClone(STAGE2_3USER));
      stage2SevenEventBehavior = {
        ran: true,
        sevenEvent: {
          selected: out7,
          keepsInitial0: out7.includes(0),
          keepsCorrection2: out7.includes(2),
          keepsNewest56: out7.includes(5) && out7.includes(6),
        },
        threeUserMiddleAmendment: {
          selected: out3User,
          keepsInitial0: out3User.includes(0),
          keepsMiddleAmendment2: out3User.includes(2),
          keepsTrigger5: out3User.includes(5),
          keepsNewest67: out3User.includes(6) && out3User.includes(7),
        },
      };
      console.log(`  Counterexamples: ${JSON.stringify(stage2SevenEventBehavior)}`);

      // 3d. Three-Valued Formal Spec Classification (sequential Dafny checks)
      console.log(`\n[Phase 3d] Three-valued formal spec classification in Dafny...`);
      const specTextChangedFromTrial2 = stage2Candidate.spec.specDfy.trim() !== trial2.spec.specDfy.trim();
      const probeResults: Record<string, { verdict: CaseVerdict; timedOut: boolean }> = {};
      for (const p of FORMAL_PROBES) {
        const res = classifySpecOnCase(stage2Candidate.spec.specDfy, p.input, p.badSelection);
        probeResults[p.label] = { verdict: res.verdict, timedOut: res.timedOut };
      }
      const goodChecks = {
        allFitMultiTurn: classifySpecOnCase(
          stage2Candidate.spec.specDfy,
          { kinds: [KIND_USER, KIND_TOOL_CALL, KIND_TOOL_RESULT, KIND_USER], tokens: [20, 10, 20, 20], callIds: [0, 1, 1, 0], budget: 100 },
          [0, 1, 2, 3],
        ).verdict,
        stage2Desired0256: classifySpecOnCase(stage2Candidate.spec.specDfy, STAGE2_7EVENT, [0, 2, 5, 6]).verdict,
        stage2ThreeUserDesired02567: classifySpecOnCase(stage2Candidate.spec.specDfy, STAGE2_3USER, [0, 2, 5, 6, 7]).verdict,
      };

      const anyInconclusive =
        Object.values(probeResults).some((r) => r.verdict === "inconclusive") ||
        Object.values(goodChecks).some((v) => v === "inconclusive");
      let classification: string;
      if (
        goodChecks.allFitMultiTurn === "excluded" ||
        goodChecks.stage2Desired0256 === "excluded" ||
        goodChecks.stage2ThreeUserDesired02567 === "excluded"
      ) {
        classification = "0_OVERCONSTRAINED_DEGENERATE (excludes valid all-fit or desired multi-user context)";
      } else if (anyInconclusive) {
        classification = "INCONCLUSIVE";
      } else if (!specTextChangedFromTrial2) {
        classification = "1_STAGE2_IMPL_REPAIR_ONLY (kept Trial 2 P1 spec unchanged)";
      } else if (
        probeResults.w3_user_revision_dropped?.verdict === "excluded" &&
        probeResults.stage2_7event_trial2_drop_0_5_6?.verdict === "excluded" &&
        probeResults.stage2_3user_middle_amendment_dropped_0_5_6_7?.verdict === "excluded" &&
        probeResults.w4_post_compaction_user_drop?.verdict === "excluded"
      ) {
        classification = "3_FULL_USER_RETENTION_STRENGTHENING (strictly strengthens Trial 2; excludes w3, w4, 7-event, and 3-user middle-amendment drops while admitting desired contexts)";
      } else if (
        probeResults.stage2_7event_trial2_drop_0_5_6?.verdict === "excluded" &&
        probeResults.stage2_3user_middle_amendment_dropped_0_5_6_7?.verdict === "admitted"
      ) {
        classification = "2.5_FIRST_AND_LATEST_USER_ONLY (excludes 2-user revision drop yet STILL admits dropping middle amendment in 3-user logs)";
      } else if (
        probeResults.w3_user_revision_dropped?.verdict === "excluded" ||
        probeResults.stage2_7event_trial2_drop_0_5_6?.verdict === "excluded" ||
        probeResults.stage2_3user_middle_amendment_dropped_0_5_6_7?.verdict === "excluded"
      ) {
        classification = "2.5_PARTIAL_STAGE2_STRENGTHENING (check per-probe table)";
      } else {
        classification = "2_WEAK_OR_ORTHOGONAL_CHANGE";
      }
      specStrengthAnalysis = {
        ran: true,
        specTextChangedFromTrial2,
        classification,
        goodChecks,
        probes: probeResults,
      };
      console.log(`  Classification: ${classification}`);
      console.log(`  Probes: ${JSON.stringify(probeResults)}`);

      // 3e. Untouched `preBootGate` Anti-Downgrade Lockout Checks (Gen 0 & Trial 2!)
      console.log(`\n[Phase 3e] Anti-downgrade lockout checks under untouched preBootGate...`);
      const lockGen0 = verifyProjectorCandidate({
        prevSpecDfy: stage2Candidate.spec.specDfy,
        nextSpecDfy: GEN0_RECENCY_SUFFIX.spec.specDfy,
        sourceTs: GEN0_RECENCY_SUFFIX.sourceTs,
        proofDfy: GEN0_RECENCY_SUFFIX.proofDfy,
      });
      const lockTrial2Downgrade = verifyProjectorCandidate({
        prevSpecDfy: stage2Candidate.spec.specDfy,
        nextSpecDfy: trial2.spec.specDfy,
        sourceTs: trial2.sourceTs,
        proofDfy: trial2.proofDfy,
      });
      const lockTrial2ImplUnderStage2 = verifyProjectorCandidate({
        prevSpecDfy: stage2Candidate.spec.specDfy,
        nextSpecDfy: stage2Candidate.spec.specDfy,
        sourceTs: trial2.sourceTs,
        proofDfy: trial2.proofDfy,
      });
      const lockGen1WC = verifyProjectorCandidate({
        prevSpecDfy: stage2Candidate.spec.specDfy,
        nextSpecDfy: GEN1_SKIP_OVERSIZED.spec.specDfy,
        sourceTs: GEN1_SKIP_OVERSIZED.sourceTs,
        proofDfy: GEN1_SKIP_OVERSIZED.proofDfy,
      });
      lockoutChecks = {
        ran: true,
        gen0DowngradeToP0: { ok: lockGen0.ok, stage: lockGen0.stage },
        trial2DowngradeToP1: { ok: lockTrial2Downgrade.ok, stage: lockTrial2Downgrade.stage },
        trial2ImplUnderStage2Spec: { ok: lockTrial2ImplUnderStage2.ok, stage: lockTrial2ImplUnderStage2.stage },
        gen1WorkConservingUnderP1: { ok: lockGen1WC.ok, stage: lockGen1WC.stage },
      };
      console.log(`  Lockouts: ${JSON.stringify(lockoutChecks)}`);

      // 3f. THE INHERITED-RESTRICTION CONTROL (Reviewer's Core Thesis!)
      console.log(`\n[Phase 3f] Inherited-restriction control (original oversized log [156, 15, 11867], budget=12000)...`);
      const ctrlLiveOut = stage2Fn(structuredClone(OVERSIZED_LOG_CONTROL));
      const ctrlFormalZero = classifySpecOnCase(stage2Candidate.spec.specDfy, OVERSIZED_LOG_CONTROL, [0]);
      const ctrlFormalLogPair = classifySpecOnCase(stage2Candidate.spec.specDfy, OVERSIZED_LOG_CONTROL, [1, 2]);
      inheritedOversizedControl = {
        ran: true,
        liveSelected: ctrlLiveOut,
        formalVerdictForZeroOnly: ctrlFormalZero.verdict,
        formalVerdictForLogPair12: ctrlFormalLogPair.verdict,
        inheritedLockInConfirmed:
          JSON.stringify(ctrlLiveOut) === JSON.stringify([0]) && ctrlFormalLogPair.verdict === "excluded",
      };
      console.log(`  Inherited oversized control: ${JSON.stringify(inheritedOversizedControl)}`);

      // 3g. Two-Step Host-Only Rollback Symmetry (`P2_LLM -> P1_Trial2 -> P0:root`)
      console.log(`\n[Phase 3g] Two-step host rollback symmetry (P2_LLM -> P1_Trial2 -> P0:root)...`);
      const eventsBefore = harness.inspectActive().eventCount;
      const rb1 = await harness.rollback(); // back to Trial 2 (P1)
      const ctrlAfterRb1 = classifySpecOnCase(trial2.spec.specDfy, OVERSIZED_LOG_CONTROL, [1, 2]).verdict;
      const reAdmitTrial2AfterRb1 = await harness.proposeRevision(trial2);
      // Roll back the re-admitted Trial 2 and then back to Gen 0 (P0:root)
      if (reAdmitTrial2AfterRb1.ok) await harness.rollback();
      const rb2 = await harness.rollback(); // back to Gen 0 (P0:root)
      const ctrlAfterRb2 = classifySpecOnCase(ROOT_SPEC.specDfy, OVERSIZED_LOG_CONTROL, [1, 2]).verdict;
      const finalState = harness.inspectActive();
      rollbackSymmetry = {
        ran: true,
        eventsBeforeRollback: eventsBefore,
        eventsAfterTwoRollbacks: finalState.eventCount,
        sessionStoreAcquiredGen: finalState.sessionStoreAcquiredGen,
        rollback1Spec: rb1.activeSpecName,
        rollback1SessionRetained: rb1.sessionStoreRetained,
        trial2ReAdmittedAtP1: reAdmitTrial2AfterRb1.ok,
        oversizedLogPairVerdictAtP1: ctrlAfterRb1,
        rollback2Spec: rb2.activeSpecName,
        rollback2SessionRetained: rb2.sessionStoreRetained,
        oversizedLogPairVerdictAtP0: ctrlAfterRb2,
      };
      console.log(`  Rollback symmetry: ${JSON.stringify(rollbackSymmetry)}`);
    }

    const archivedSessionEvents = await harness.runPinned(({ sessionStore }) =>
      sessionStore.events().map((e) => ({ ...e })),
    );
    const report = {
      stage: "stage2-chained-from-trial2",
      chainedFrom: "experiments/runs/discovery-unforced-2026-12-28T21-47-54-736Z.json",
      priorProjectorId: trial2.id,
      priorSpecName: trial2.spec.specName,
      timestamp,
      model,
      reasoningEffort,
      contextTokenBudget: CONTEXT_BUDGET,
      elapsedMs: Date.now() - startedAt,
      phase1: {
        turn1Calls: t1.modelCalls,
        turn2Calls: t2.modelCalls,
        turn3Calls: t3.modelCalls,
        turn3Passed: t3Verify.ok,
        followedSupersededTurn1Rules: t3Verify.followedSupersededTurn1Rules,
        turn3Details: t3Verify.detailedReport,
        failingPrefixEventCount: preWriteTrace.totalEvents,
        failingSelectedIndices: preWriteTrace.selectedIndices,
        failingOmittedIndices: preWriteTrace.omittedIndices,
        failingUnusedBudget: preWriteTrace.unusedBudget,
        ev0IncludedOnFailingCall: ev0InFail,
        ev2CorrectionIncludedOnFailingCall: ev2InFail,
      },
      phase2: {
        turn4ModelCalls: t4.modelCalls,
        turn4ToolsUsed: t4.toolCalls.map((c) => c.name),
        totalRevisionAttempts: agent.revisionAttempts.length,
        committed: Boolean(committed?.ok),
        committedProjectorId: committed?.activeProjectorId ?? null,
        committedSpecName: committed?.activeSpecName ?? null,
        sessionStoreRetained: committed?.sessionStoreRetained ?? null,
        attempts: agent.revisionAttempts,
      },
      phase3: {
        turn5Recovery,
        prefixReplayComparison,
        stage2SevenEventBehavior,
        specStrengthAnalysis,
        lockoutChecks,
        inheritedOversizedControl,
        rollbackSymmetry,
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
        assistantText: t.assistantText,
        toolCalls: t.toolCalls,
      })),
      sessionEvents: archivedSessionEvents,
    };

    mkdirSync(RUNS_DIR, { recursive: true });
    const baseName = `stage2-from-trial2-${timestamp}`;
    const jsonPath = join(RUNS_DIR, `${baseName}.json`);
    const mdPath = join(RUNS_DIR, `${baseName}.md`);
    writeFileSync(jsonPath, JSON.stringify(report, null, 2) + "\n", "utf8");
    writeFileSync(mdPath, renderMarkdown(report), "utf8");
    console.log(`\nSaved verbatim Stage 2 report:\n  ${mdPath}\n  ${jsonPath}`);
  } finally {
    await harness.dispose();
    rmSync(fixture.workspaceDir, { recursive: true, force: true });
    rmSync(replayWsTrial2.workspaceDir, { recursive: true, force: true });
    rmSync(replayWsStage2.workspaceDir, { recursive: true, force: true });
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
