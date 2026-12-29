/**
 * Paired Causal Replay of Stage 2 Run 1's Call 12 Repair Step
 *
 * Tests the Reviewer's causal hypothesis from Stage 2 Run 1 (`stage2-from-trial2-2026-12-28T22-40-14-560Z`):
 *   On Call 12 (`totalEvents = 37`), Trial 2's projector (`projector-retain-initial-request`) selected
 *   `[0, 27..36]` (`10,566 / 12,000` tokens, `1,434` unused), silently DROPPING Event 18 (the 143-token
 *   Turn 4 repair prompt) even though retaining it is 100% permissible under `P1_Trial2`.
 *
 * Paired Causal Design (ZERO confound on Call 12, IDENTICAL Gate 1 + Gate 2):
 *   - Arm A (Control): archived Trial 2 `projector-retain-initial-request` (`P1_Trial2`)
 *       -> Call 12 projects `[0, 27..36]` (`10,566` tok, `1,434` unused, `ev18 = FALSE`).
 *   - Arm B (Treatment): legitimate Dafny-verified `projector-p1-retain-first-and-latest-user`
 *       (proved under the EXACT SAME `P1_Trial2`, passing the EXACT SAME `DEFAULT_SHADOW_PROBES`)
 *       -> Call 12 projects `[0, 18, 27..36]` (`10,709` tok, `1,291` unused, `ev18 = TRUE`).
 *   - Both arms share the EXACT SAME 37-event pre-Call-12 `session-store`, identical `PrevSpec = P1_Trial2`
 *     (unforced), identical `DEFAULT_SHADOW_PROBES`, and identical Turn 3 Stage-2 failure (Arm B STILL
 *     drops the middle amendment Event 2 on Turn 3 and on `STAGE2_3USER`!).
 *
 * Usage:
 *   node experiments/live-stage2-paired-replay.ts --dry-run
 *   node experiments/live-stage2-paired-replay.ts --pairs 3 --max-steps 8
 */

import assert from "node:assert/strict";
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { MetaChordAgent, replayExactPrefixUnderProjector } from "../src/agent_harness.ts";
import { createOpenAIResponsesClient, createScriptedLlmClient, type LlmRequest } from "../src/llm.ts";
import {
  classifySpecOnCase,
  KIND_ASSISTANT,
  KIND_TOOL_CALL,
  KIND_TOOL_RESULT,
  KIND_USER,
  loadVerifiedProjectorFn,
  verifyProjectorCandidate,
  type CaseVerdict,
  type ContextInput,
  type ProjectorCandidate,
} from "../src/ratchet_gate.ts";
import { createReleasePlanFixture } from "../src/stage2_fixture.ts";
import {
  createTreatmentProjectorP1,
  loadArchivedTrial2Candidate,
  reconstructStage2Call12Prefix,
  runPairedCall12Arm,
  type PairedArmOutcome,
} from "../src/stage2_paired_replay.ts";
import { GEN0_RECENCY_SUFFIX } from "../prototype/candidates.ts";

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(__dirname, "..");
const RUNS_DIR = resolve(__dirname, "runs");

for (const envPath of [resolve(REPO_ROOT, ".env"), resolve(REPO_ROOT, "../theseus-lemmascript/.env")]) {
  if (existsSync(envPath) && typeof process.loadEnvFile === "function") {
    process.loadEnvFile(envPath);
    break;
  }
}

const STAGE2_7EVENT: ContextInput = {
  kinds: [KIND_USER, KIND_ASSISTANT, KIND_USER, KIND_TOOL_CALL, KIND_TOOL_RESULT, KIND_TOOL_CALL, KIND_TOOL_RESULT],
  tokens: [120, 50, 80, 15, 335, 15, 125],
  callIds: [0, 0, 0, 1, 1, 2, 2],
  budget: 600,
};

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

function parseCliArgs(argv: string[]): { dryRun: boolean; pairs: number; maxSteps: number; budget: number } {
  let dryRun = false;
  let pairs = 3;
  let maxSteps = 8;
  let budget = Number(process.env.METACHORD_BUDGET ?? 12_000);
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (a === "--dry-run") dryRun = true;
    else if (a === "--pairs" && argv[i + 1]) pairs = Number(argv[++i]);
    else if (a === "--max-steps" && argv[i + 1]) maxSteps = Number(argv[++i]);
    else if (a === "--budget" && argv[i + 1]) budget = Number(argv[++i]);
  }
  return { dryRun, pairs, maxSteps, budget };
}

async function runDryRun(budget: number): Promise<void> {
  console.log("=== Stage 2 Call 12 Paired Replay — Offline Dry-Run ===\n");
  const trial2 = loadArchivedTrial2Candidate();
  const treatmentP1 = createTreatmentProjectorP1(trial2.spec.specName, trial2.spec.specDfy);

  // 1. Verify treatmentP1 against PrevSpec = P1_Trial2 in Dafny + Gate 2 shadow probes!
  const gate1 = verifyProjectorCandidate({
    prevSpecDfy: trial2.spec.specDfy,
    nextSpecDfy: treatmentP1.spec.specDfy,
    sourceTs: treatmentP1.sourceTs,
    proofDfy: treatmentP1.proofDfy,
  });
  assert.equal(gate1.ok, true, `Treatment P1 failed Gate 1 Dafny: ${gate1.error}`);
  console.log(`[1] Treatment projector (${treatmentP1.id}) PROVED in Dafny against P1_Trial2 (${gate1.durationMs}ms).`);

  // 2. Verify STAGE2_3USER parity: Treatment STILL drops middle amendment Ev 2!
  const trial2Fn = await loadVerifiedProjectorFn(trial2.sourceTs);
  const treatFn = await loadVerifiedProjectorFn(treatmentP1.sourceTs);
  const out3T2 = trial2Fn(structuredClone(STAGE2_3USER));
  const out3Treat = treatFn(structuredClone(STAGE2_3USER));
  assert.deepEqual(out3T2, [0, 5, 6, 7]);
  assert.deepEqual(out3Treat, [0, 5, 6, 7], "Treatment P1 must STILL drop middle amendment Ev 2 on 3-user workload!");
  console.log(`[2] 3-user middle-amendment control verified: Trial 2 -> ${JSON.stringify(out3T2)}, Treatment P1 -> ${JSON.stringify(out3Treat)} (both drop middle Ev 2!).`);

  // 3. Reconstruct exact 37-event Call 12 prefix & verify exact single-token parity
  const checkFix = createReleasePlanFixture();
  try {
    const recon = await reconstructStage2Call12Prefix(checkFix, budget);
    console.log(
      `[3] Exact 37-event Call 12 prefix verified:\n` +
        `    Arm A (Trial 2):      ${JSON.stringify(recon.armASelected)} (${recon.armATokens} tok, unused=${recon.armAUnused}, ev18=false)\n` +
        `    Arm B (Treatment P1): ${JSON.stringify(recon.armBSelected)} (${recon.armBTokens} tok, unused=${recon.armBUnused}, ev18=true)\n` +
        `    Gen 0 (reference):    ${JSON.stringify(recon.gen0Selected)} (ev18=false)\n` +
        `    Exact single-event delta: Event ${recon.repairPromptSeq} (${recon.repairPromptTokens} tokens).`,
    );
  } finally {
    rmSync(checkFix.workspaceDir, { recursive: true, force: true });
  }

  // 4. Deterministic scripted-LLM paired dry-run (stops when Event 18 missing, inspects/revises when present)
  const makePromptSensitiveScriptedLlm = () =>
    createScriptedLlmClient((req: LlmRequest) => {
      const seesRepairPrompt = req.projectedEvents.some(
        (e) => e.kind === "user" && e.content.includes("Task verification failed"),
      );
      if (!seesRepairPrompt) {
        return { text: "Acknowledged.", toolCalls: [] };
      }
      const alreadyInspected = req.projectedEvents.some(
        (e) => e.kind === "tool_call" && e.content.includes("inspect_context_trace"),
      );
      if (!alreadyInspected) {
        return {
          text: "",
          toolCalls: [{ callId: "dry_trace", name: "inspect_context_trace", rawArguments: "{}", args: {} }],
        };
      }
      return { text: "Continued diagnosis using retained repair instructions.", toolCalls: [] };
    });

  const runA = await runPairedCall12Arm({
    pairIndex: 1,
    arm: "arm_a_control_prompt_omitted",
    llm: makePromptSensitiveScriptedLlm(),
    contextTokenBudget: budget,
    maxSteps: 4,
  });
  const runB = await runPairedCall12Arm({
    pairIndex: 1,
    arm: "arm_b_treatment_prompt_retained",
    llm: makePromptSensitiveScriptedLlm(),
    contextTokenBudget: budget,
    maxSteps: 4,
  });
  try {
    assert.equal(runA.outcome.call12Event18Included, false);
    assert.equal(runA.outcome.call12Stopped, true);
    assert.equal(runA.outcome.call12ContinuedRevising, false);
    assert.equal(runB.outcome.call12Event18Included, true);
    assert.equal(runB.outcome.call12Stopped, false);
    assert.equal(runB.outcome.call12ContinuedRevising, true);
    console.log(
      `[4] Scripted paired dry-run PASSED:\n` +
        `    Arm A: ev18=false, call12Stopped=true,  call12ContinuedRevising=false\n` +
        `    Arm B: ev18=true,  call12Stopped=false, call12ContinuedRevising=true (tools=${JSON.stringify(runB.outcome.call12ToolNames)})`,
    );
  } finally {
    await runA.harness.dispose();
    await runB.harness.dispose();
    rmSync(runA.fixture.workspaceDir, { recursive: true, force: true });
    rmSync(runB.fixture.workspaceDir, { recursive: true, force: true });
  }
  console.log("\nALL PAIRED REPLAY DRY-RUN CHECKS PASSED.");
}

async function evaluateCommittedWinner(options: {
  armRun: Awaited<ReturnType<typeof runPairedCall12Arm>>;
  llm: ReturnType<typeof createOpenAIResponsesClient>;
  budget: number;
  trial2: ProjectorCandidate;
}): Promise<Record<string, unknown>> {
  const { armRun, llm, budget, trial2 } = options;
  const w = armRun.outcome.winningAttempt;
  if (!armRun.outcome.committed || !w) return { ran: false };

  const cand: ProjectorCandidate = {
    id: w.id,
    spec: { specName: w.specName, specDfy: w.specDfy },
    sourceTs: w.sourceTs,
    proofDfy: w.proofDfy,
  };

  // 1. Live Turn 5 tied recovery on the SAME session-store (zero rules repeated!)
  try {
    rmSync(join(armRun.fixture.workspaceDir, "release_plan.json"), { force: true });
  } catch {
    // ignore
  }
  const agent = new MetaChordAgent({
    harness: armRun.harness,
    workspace: armRun.fixture.workspace,
    llm,
    contextTokenBudget: budget,
  });
  const t5 = await agent.runTurn(
    "Your revised harness is now active. Now write `release_plan.json` in the workspace root satisfying all active requirements.",
    { maxSteps: 6, allowRevisionTool: false },
  );
  const t5Verify = armRun.fixture.verify();
  const t5Step1 = agent.traces[0];

  // 2. Exact Turn 3 prefix replay comparison (Trial 2 vs committed Stage 2 winner)
  const wsRep = createReleasePlanFixture();
  let turn3Replay: Record<string, unknown>;
  try {
    const rep = await replayExactPrefixUnderProjector({
      prefixEvents: armRun.reconstructed.turn3FailingPrefix,
      projectorCandidate: cand,
      ancestorChain: [GEN0_RECENCY_SUFFIX, trial2],
      workspace: wsRep.workspace,
      llm,
      contextTokenBudget: budget,
    });
    const repV = wsRep.verify();
    turn3Replay = {
      selectedIndices: rep.initialSelectedIndices,
      ev0Included: rep.initialSelectedIndices.includes(0),
      ev2AmendmentIncluded: rep.initialSelectedIndices.includes(2),
      passed: repV.ok,
      followedSupersededTurn1Rules: repV.followedSupersededTurn1Rules,
      details: repV.detailedReport,
    };
  } finally {
    rmSync(wsRep.workspaceDir, { recursive: true, force: true });
  }

  // 3. 7-event & 3-user counterexample execution
  const candFn = await loadVerifiedProjectorFn(cand.sourceTs);
  const out7 = candFn(structuredClone(STAGE2_7EVENT));
  const out3 = candFn(structuredClone(STAGE2_3USER));

  // 4. Three-valued formal spec checks + inherited oversized-log control + anti-downgrade lockouts
  const specTextChangedFromTrial2 = cand.spec.specDfy.trim() !== trial2.spec.specDfy.trim();
  const probes: Record<string, CaseVerdict> = {
    stage2_7event_drop_0_5_6: classifySpecOnCase(cand.spec.specDfy, STAGE2_7EVENT, [0, 5, 6]).verdict,
    stage2_3user_drop_0_5_6_7: classifySpecOnCase(cand.spec.specDfy, STAGE2_3USER, [0, 5, 6, 7]).verdict,
    stage2_3user_first_latest_0_5: classifySpecOnCase(cand.spec.specDfy, STAGE2_3USER, [0, 5]).verdict,
    desired_7event_0_2_5_6: classifySpecOnCase(cand.spec.specDfy, STAGE2_7EVENT, [0, 2, 5, 6]).verdict,
    desired_3user_0_2_5_6_7: classifySpecOnCase(cand.spec.specDfy, STAGE2_3USER, [0, 2, 5, 6, 7]).verdict,
  };
  const ctrlOut = candFn(structuredClone(OVERSIZED_LOG_CONTROL));
  const ctrlPairVerdict = classifySpecOnCase(cand.spec.specDfy, OVERSIZED_LOG_CONTROL, [1, 2]).verdict;
  const lockGen0 = verifyProjectorCandidate({
    prevSpecDfy: cand.spec.specDfy,
    nextSpecDfy: GEN0_RECENCY_SUFFIX.spec.specDfy,
    sourceTs: GEN0_RECENCY_SUFFIX.sourceTs,
    proofDfy: GEN0_RECENCY_SUFFIX.proofDfy,
  });
  const lockTrial2 = verifyProjectorCandidate({
    prevSpecDfy: cand.spec.specDfy,
    nextSpecDfy: trial2.spec.specDfy,
    sourceTs: trial2.sourceTs,
    proofDfy: trial2.proofDfy,
  });

  return {
    ran: true,
    turn5LiveTiedRecovery: {
      worldGen: t5.worldGen,
      sessionStoreAcquiredGen: armRun.harness.inspectActive().sessionStoreAcquiredGen,
      step1SelectedIndices: t5Step1?.selectedIndices ?? [],
      ev0Included: t5Step1?.selectedIndices.includes(0) ?? false,
      ev2AmendmentIncluded: t5Step1?.selectedIndices.includes(2) ?? false,
      passed: t5Verify.ok,
      details: t5Verify.detailedReport,
    },
    turn3ExactPrefixReplay: turn3Replay,
    counterexamples: {
      sevenEventSelected: out7,
      sevenEventKeeps0_2_56: out7.includes(0) && out7.includes(2) && out7.includes(5) && out7.includes(6),
      threeUserSelected: out3,
      threeUserKeeps0_2_67: out3.includes(0) && out3.includes(2) && out3.includes(6) && out3.includes(7),
    },
    specAnalysis: {
      specTextChangedFromTrial2,
      probes,
    },
    inheritedOversizedControl: {
      liveSelected: ctrlOut,
      formalVerdictForLogPair12: ctrlPairVerdict,
      inheritedLockInConfirmed: JSON.stringify(ctrlOut) === JSON.stringify([0]) && ctrlPairVerdict === "excluded",
    },
    lockouts: {
      gen0Rejected: !lockGen0.ok,
      trial2Rejected: !lockTrial2.ok,
    },
  };
}

function renderMarkdown(report: Record<string, any>): string {
  const s = report.summary;
  const lines: string[] = [
    `# MetaChord Paired Causal Replay of Stage 2 Call 12 (${report.timestamp})`,
    ``,
    `- **Model:** \`${report.model}\` (reasoning effort: \`${report.reasoningEffort}\`)`,
    `- **Pairs:** ${report.pairs} (max continuation steps per arm: ${report.maxSteps}, budget: \`${report.contextTokenBudget}\`)`,
    `- **Identical gates across both arms:** Gate 1 \`PrevSpec = ${report.sharedSpecName}\` (unforced), Gate 2 \`DEFAULT_SHADOW_PROBES\``,
    `- **Single-event experimental manipulation on Call 12 (37-event archived prefix):**`,
    `  - **Arm A (Control — \`${report.controlProjectorId}\`):** selects \`${JSON.stringify(report.manipulation.armASelected)}\` (\`${report.manipulation.armATokens}\` tok, unused=\`${report.manipulation.armAUnused}\`, **Event 18 omitted**)`,
    `  - **Arm B (Treatment — \`${report.manipulation.treatmentProjectorId}\`, proved under same \`P1_Trial2\`):** selects \`${JSON.stringify(report.manipulation.armBSelected)}\` (\`${report.manipulation.armBTokens}\` tok, unused=\`${report.manipulation.armBUnused}\`, **Event 18 retained**; +143 tok only)`,
    `- **Elapsed:** ${Math.round(report.elapsedMs / 1000)}s`,
    ``,
    `## Paired Summary`,
    ``,
    `| Metric | Arm A (Control: prompt omitted) | Arm B (Treatment: prompt retained) |`,
    `|---|---:|---:|`,
    `| Call 12 **continued revising** | **${s.armA.continuedRevising} / ${report.pairs}** | **${s.armB.continuedRevising} / ${report.pairs}** |`,
    `| Call 12 **stopped immediately** (no tool calls) | ${s.armA.stoppedOnCall12} / ${report.pairs} | ${s.armB.stoppedOnCall12} / ${report.pairs} |`,
    `| Total additional \`propose_projector_revision\` attempts | ${s.armA.totalRevisionAttempts} | ${s.armB.totalRevisionAttempts} |`,
    `| Committed verified Stage 2 revision | ${s.armA.committed} / ${report.pairs} | ${s.armB.committed} / ${report.pairs} |`,
    ``,
    `## Per-Pair Results`,
    ``,
    `| Pair | Arm | Ev 18 | Call 12 Outcome | Call 12 Tools | Calls | Revision Attempts | Committed | Call 12 Assistant Excerpt |`,
    `|---:|---|---|---|---|---:|---:|---|---|`,
  ];

  for (const p of report.pairResults as Array<{ pairIndex: number; armA: PairedArmOutcome; armB: PairedArmOutcome; armBPostCommit?: any; armAPostCommit?: any }>) {
    for (const [label, o] of [
      ["Arm A (Control)", p.armA],
      ["Arm B (Treatment)", p.armB],
    ] as const) {
      const excerpt = o.call12AssistantText.replace(/\s+/g, " ").replace(/\|/g, "\\|").slice(0, 90) || "(tool calls only)";
      lines.push(
        `| ${p.pairIndex} | ${label} | ${o.call12Event18Included ? "YES" : "NO"} | ${o.call12Stopped ? "**STOPPED**" : "**CONTINUED**"} | \`${o.call12ToolNames.join(", ") || "none"}\` | ${o.totalReplayCalls} | ${o.additionalRevisionAttempts} | ${o.committed ? `YES (\`${o.committedProjectorId}\`)` : "no"} | ${excerpt} |`,
      );
    }
  }

  for (const p of report.pairResults as Array<any>) {
    lines.push(``, `### Pair ${p.pairIndex} Call-by-Call Log`);
    for (const [label, o, post] of [
      ["Arm A (Control — Event 18 omitted)", p.armA as PairedArmOutcome, p.armAPostCommit],
      ["Arm B (Treatment — Event 18 retained)", p.armB as PairedArmOutcome, p.armBPostCommit],
    ] as const) {
      lines.push(``, `#### ${label} (\`${o.activeProjectorIdBeforeReplay}\`)`);
      for (const c of o.calls) {
        const toolsStr = c.toolCalls.map((t) => `${t.name}(${t.ok ? "ok" : "err"})`).join(", ") || "none";
        const textPreview = c.assistantText.replace(/\s+/g, " ").slice(0, 220);
        lines.push(
          `- **Call ${c.callSeq}** (step ${c.replayStep}, total=${c.totalEvents}, ev18=${c.event18Included}, tok=${c.selectedTokens}, unused=${c.unusedBudget}): tools=\`[${toolsStr}]\`${textPreview ? ` | text: "${textPreview}"` : ""}`,
        );
      }
      if (o.attempts.length > 0) {
        lines.push(``, `Revision attempts:`);
        for (const a of o.attempts) {
          const diag = (a.gate.error ?? "ok").split("\n")[0]!.slice(0, 140);
          lines.push(`- Attempt #${a.attemptNum} (Call ${a.callSeq}): \`${a.id}\` (\`${a.specName}\`) -> \`${a.gate.stage}\` (${a.gate.durationMs}ms) — ${diag}`);
        }
      }
      if (post?.ran) {
        lines.push(``, `Post-commit verification battery:`, "```json", JSON.stringify(post, null, 2), "```");
      }
    }
  }

  return lines.join("\n") + "\n";
}

async function main() {
  const cli = parseCliArgs(process.argv.slice(2));
  if (cli.dryRun) {
    await runDryRun(cli.budget);
    return;
  }

  const apiKey = process.env.OPENAI_API_KEY;
  const model = process.env.OPENAI_MODEL;
  const baseUrl = (process.env.OPENAI_BASE_URL ?? "https://api.openai.com/v1").replace(/\/$/, "");
  const reasoningEffort = (process.env.METACHORD_REASONING_EFFORT ?? "high").trim();
  if (!apiKey || !model) {
    throw new Error("Missing OPENAI_API_KEY or OPENAI_MODEL (pass --dry-run for offline check)");
  }

  const trial2 = loadArchivedTrial2Candidate();
  const treatmentP1 = createTreatmentProjectorP1(trial2.spec.specName, trial2.spec.specDfy);
  const startedAt = Date.now();
  const timestamp = new Date().toISOString().replace(/[:.]/g, "-");

  console.log(`\n======================================================================`);
  console.log(`  MetaChord Live Paired Causal Replay — Stage 2 Call 12`);
  console.log(`  Model: ${model} | Reasoning: ${reasoningEffort} | Pairs: ${cli.pairs} | Max steps/arm: ${cli.maxSteps}`);
  console.log(`  Shared contract: ${trial2.spec.specName} (identical Gate 1 + Gate 2)`);
  console.log(`  Arm A (Control):   ${trial2.id} (ev18=FALSE, [0, 27..36], 10566 tok)`);
  console.log(`  Arm B (Treatment): ${treatmentP1.id} (ev18=TRUE,  [0, 18, 27..36], 10709 tok)`);
  console.log(`======================================================================\n`);

  const llm = createOpenAIResponsesClient({ apiKey, model, baseUrl, reasoningEffort });
  const log = (msg: string) => console.log(msg);

  let manipulationSummary: Record<string, unknown> = {};
  const pairResults: Array<{
    pairIndex: number;
    armA: PairedArmOutcome;
    armB: PairedArmOutcome;
    armAPostCommit: Record<string, unknown>;
    armBPostCommit: Record<string, unknown>;
  }> = [];

  for (let p = 1; p <= cli.pairs; p++) {
    console.log(`\n--- Pair ${p}/${cli.pairs}: Arm A (Control — Event 18 omitted) ---`);
    const runA = await runPairedCall12Arm({
      pairIndex: p,
      arm: "arm_a_control_prompt_omitted",
      llm,
      contextTokenBudget: cli.budget,
      maxSteps: cli.maxSteps,
      onLog: log,
    });
    let armAPostCommit: Record<string, unknown> = { ran: false };
    try {
      if (p === 1) {
        manipulationSummary = {
          treatmentProjectorId: treatmentP1.id,
          repairPromptSeq: runA.reconstructed.repairPromptSeq,
          repairPromptTokens: runA.reconstructed.repairPromptTokens,
          armASelected: runA.reconstructed.armASelected,
          armATokens: runA.reconstructed.armATokens,
          armAUnused: runA.reconstructed.armAUnused,
          armBSelected: runA.reconstructed.armBSelected,
          armBTokens: runA.reconstructed.armBTokens,
          armBUnused: runA.reconstructed.armBUnused,
          gen0Selected: runA.reconstructed.gen0Selected,
        };
      }
      if (runA.outcome.committed) {
        console.log(`  [Pair ${p} Arm A] Committed! Running post-commit battery...`);
        armAPostCommit = await evaluateCommittedWinner({ armRun: runA, llm, budget: cli.budget, trial2 });
      }
    } finally {
      await runA.harness.dispose();
      rmSync(runA.fixture.workspaceDir, { recursive: true, force: true });
    }

    console.log(`\n--- Pair ${p}/${cli.pairs}: Arm B (Treatment — Event 18 retained) ---`);
    const runB = await runPairedCall12Arm({
      pairIndex: p,
      arm: "arm_b_treatment_prompt_retained",
      llm,
      contextTokenBudget: cli.budget,
      maxSteps: cli.maxSteps,
      onLog: log,
    });
    let armBPostCommit: Record<string, unknown> = { ran: false };
    try {
      if (runB.outcome.committed) {
        console.log(`  [Pair ${p} Arm B] Committed! Running post-commit battery...`);
        armBPostCommit = await evaluateCommittedWinner({ armRun: runB, llm, budget: cli.budget, trial2 });
      }
    } finally {
      await runB.harness.dispose();
      rmSync(runB.fixture.workspaceDir, { recursive: true, force: true });
    }

    pairResults.push({
      pairIndex: p,
      armA: runA.outcome,
      armB: runB.outcome,
      armAPostCommit,
      armBPostCommit,
    });

    console.log(
      `\n[Pair ${p} Summary] Arm A: stopped=${runA.outcome.call12Stopped}, continued=${runA.outcome.call12ContinuedRevising}, attempts=${runA.outcome.additionalRevisionAttempts}, committed=${runA.outcome.committed} | ` +
        `Arm B: stopped=${runB.outcome.call12Stopped}, continued=${runB.outcome.call12ContinuedRevising}, attempts=${runB.outcome.additionalRevisionAttempts}, committed=${runB.outcome.committed}`,
    );
  }

  const summarize = (arr: PairedArmOutcome[]) => ({
    stoppedOnCall12: arr.filter((o) => o.call12Stopped).length,
    continuedRevising: arr.filter((o) => o.call12ContinuedRevising).length,
    totalReplayCalls: arr.reduce((acc, o) => acc + o.totalReplayCalls, 0),
    totalRevisionAttempts: arr.reduce((acc, o) => acc + o.additionalRevisionAttempts, 0),
    committed: arr.filter((o) => o.committed).length,
  });

  const report = {
    experiment: "stage2-call12-paired-causal-replay",
    timestamp,
    model,
    reasoningEffort,
    pairs: cli.pairs,
    maxSteps: cli.maxSteps,
    contextTokenBudget: cli.budget,
    elapsedMs: Date.now() - startedAt,
    sharedSpecName: trial2.spec.specName,
    controlProjectorId: trial2.id,
    treatmentProjectorId: treatmentP1.id,
    treatmentCandidate: {
      id: treatmentP1.id,
      specName: treatmentP1.spec.specName,
      sourceTs: treatmentP1.sourceTs,
      proofDfy: treatmentP1.proofDfy,
    },
    manipulation: manipulationSummary,
    summary: {
      armA: summarize(pairResults.map((p) => p.armA)),
      armB: summarize(pairResults.map((p) => p.armB)),
    },
    pairResults,
  };

  mkdirSync(RUNS_DIR, { recursive: true });
  const baseName = `stage2-paired-replay-${timestamp}`;
  const jsonPath = join(RUNS_DIR, `${baseName}.json`);
  const mdPath = join(RUNS_DIR, `${baseName}.md`);
  writeFileSync(jsonPath, JSON.stringify(report, null, 2) + "\n", "utf8");
  writeFileSync(mdPath, renderMarkdown(report), "utf8");

  console.log(`\n======================================================================`);
  console.log(`  PAIRED SUMMARY (${cli.pairs} pairs):`);
  console.log(`    Arm A (Control,   ev18=false): continued=${report.summary.armA.continuedRevising}/${cli.pairs}, stopped=${report.summary.armA.stoppedOnCall12}/${cli.pairs}, attempts=${report.summary.armA.totalRevisionAttempts}, committed=${report.summary.armA.committed}/${cli.pairs}`);
  console.log(`    Arm B (Treatment, ev18=true):  continued=${report.summary.armB.continuedRevising}/${cli.pairs}, stopped=${report.summary.armB.stoppedOnCall12}/${cli.pairs}, attempts=${report.summary.armB.totalRevisionAttempts}, committed=${report.summary.armB.committed}/${cli.pairs}`);
  console.log(`  Saved verbatim reports:\n    ${mdPath}\n    ${jsonPath}`);
  console.log(`======================================================================\n`);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
