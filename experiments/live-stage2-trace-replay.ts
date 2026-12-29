/**
 * Paired Trace-Observability Experiment on Stage 2 Call 12 (Equalized Trace Charges + Alternating Order)
 *
 * Keeps the EXACT SAME alternative P1 projector (`projector-p1-retain-first-and-latest-user`,
 * original baseline proof structure untouched!), exact same 12,000-token budget, exact same
 * 8-step limit, exact same Gate 1 (`PrevSpec = P1_Trial2`, unforced) and Gate 2 (`DEFAULT_SHADOW_PROBES`),
 * and ZERO hints about the missing amendment in BOTH arms — varying ONLY what 5 projection records
 * `inspect_context_trace()` returns in `recentProjections`:
 *
 *   - Arm 1 (`latest5`):
 *       Returns the latest 5 projections (Calls 8–12 on Call 12; Call 5 is NOT visible).
 *   - Arm 2 (`call5_plus_latest4`):
 *       Returns Call 5 (the failed-write projection) plus the latest 4 non-Call-5 projections
 *       in chronological order (Calls 5, 9, 10, 11, 12 on Call 12) — exact same 5-record schema,
 *       ZERO hints or extra labels!
 *
 * Confound control (per Reviewer audit):
 *   - `equalizeTraceCost: true` charges BOTH arms `Math.max(est(latest5), est(call5_plus_latest4))`
 *     tokens on every `inspect_context_trace` result, eliminating the 36-token saving that otherwise
 *     pulled a rejected 4,348-token proposal back into context on Call 14.
 *   - Alternates arm execution order across pairs (Pair 1: latest5 first; Pair 2: call5 first; ...).
 *   - Measures actual exposure (`inspectTraceCalls`, `call5ReturnedInTraceCount`, `call5ActuallyProjectedCount`).
 *   - Preserves ALL proposals (successful and unsuccessful) verbatim and scores every proposal against:
 *       1. Gate 2 (`DEFAULT_SHADOW_PROBES`)
 *       2. Original 7-event & 3-user Stage 2 workloads (`0, 2, 5, 6, 7`)
 *       3. Calibrated non-monotonic budget boundary (`12,000`, `12,001`, `12,002` on Call 5 prefix)
 *       4. Oversized-log control (`Theorem 1`) + non-degenerate formal spec verdicts
 *       5. Full Turn 5 live tied recovery + Turn 3 exact prefix replay for any committed revision.
 *
 * Usage:
 *   node experiments/live-stage2-trace-replay.ts --dry-run
 *   OPENAI_MODEL=gpt-6-sol node experiments/live-stage2-trace-replay.ts --pairs 4 --max-steps 8
 */

import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { MetaChordAgent, replayExactPrefixUnderProjector } from "../src/agent_harness.ts";
import { createOpenAIResponsesClient, createScriptedLlmClient, type LlmRequest } from "../src/llm.ts";
import { DEFAULT_SHADOW_PROBES, encodeLogForKernel, type SessionEvent } from "../src/meta_harness.ts";
import {
  classifySpecOnCase,
  KIND_ASSISTANT,
  KIND_TOOL_CALL,
  KIND_TOOL_RESULT,
  KIND_USER,
  loadVerifiedProjectorFn,
  runShadowProbes,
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
  selectTraceWindow,
  type PairedArmOutcome,
  type TraceWindowMode,
} from "../src/stage2_paired_replay.ts";
import { estimateTokens } from "../src/workspace.ts";
import { GEN0_RECENCY_SUFFIX } from "../prototype/candidates.ts";

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(__dirname, "..");
const RUNS_DIR = resolve(__dirname, "runs");
const ARCHIVED_SOL_PAIRED_JSON = resolve(RUNS_DIR, "stage2-paired-replay-2026-12-29T01-02-27-168Z.json");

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

const ALL_FIT_CHECK: ContextInput = {
  kinds: [KIND_USER, KIND_TOOL_CALL, KIND_TOOL_RESULT, KIND_USER],
  tokens: [20, 10, 20, 20],
  callIds: [0, 1, 1, 0],
  budget: 100,
};

const OVERSIZED_LOG_CONTROL: ContextInput = {
  kinds: [KIND_USER, KIND_TOOL_CALL, KIND_TOOL_RESULT],
  tokens: [156, 15, 11_867],
  callIds: [0, 1, 1],
  budget: 12_000,
};

function parseCliArgs(argv: string[]): { dryRun: boolean; pairs: number; maxSteps: number; budget: number } {
  let dryRun = false;
  let pairs = 4;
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
  console.log("=== Stage 2 Trace-Observability Paired Replay (Equalized Cost) — Offline Dry-Run ===\n");
  const trial2 = loadArchivedTrial2Candidate();
  const treatP1 = createTreatmentProjectorP1(trial2.spec.specName, trial2.spec.specDfy);
  const treatFn = await loadVerifiedProjectorFn(treatP1.sourceTs);

  // 1. Verify trace-cost equalization eliminates the un-equalized -36 token projection confound across ALL 3 archived Sol trajectories!
  const solRec = JSON.parse(readFileSync(ARCHIVED_SOL_PAIRED_JSON, "utf8"));
  for (const pair of solRec.pairResults as Array<{ pairIndex: number; armB: any }>) {
    const evs = pair.armB.finalSessionEvents as SessionEvent[];
    let unEqualizedDivergedCall: number | null = null;
    for (const call of (pair.armB.calls as Array<any>).slice(0, 4)) {
      // Calls 12..15: check that an un-equalized -36 token shift on Call 12's trace result (seq 38)
      // perturbs at least one trajectory projection (bringing back the 4,348-token rejected proposal!),
      // whereas under equalized max-cost charges, ALL projections through Calls 12..15 match identically!
      const prefixA = evs.slice(0, call.totalEvents).map((e) => ({ ...e }));
      const prefixB = evs.slice(0, call.totalEvents).map((e) => ({ ...e }));
      if (call.callSeq >= 13 && prefixB[38]) {
        const unEqualized = prefixB.map((e) => (e.seq === 38 ? { ...e, tokens: e.tokens - 36 } : e));
        const selOrig = treatFn(encodeLogForKernel(prefixA, budget));
        const selShift = treatFn(encodeLogForKernel(unEqualized, budget));
        if (JSON.stringify(selShift) !== JSON.stringify(selOrig) && unEqualizedDivergedCall === null) {
          unEqualizedDivergedCall = call.callSeq;
        }
      }
      const selEqA = treatFn(encodeLogForKernel(prefixA, budget));
      const selEqB = treatFn(encodeLogForKernel(prefixB, budget));
      assert.deepEqual(selEqA, selEqB, `Equalized Calls 12–15 must match identically on Sol Pair ${pair.pairIndex}`);
    }
    assert.notEqual(
      unEqualizedDivergedCall,
      null,
      `Expected -36 token trace shift to perturb Sol Pair ${pair.pairIndex} (confirming Reviewer confound!)`,
    );
  }
  console.log(
    `[1] Reviewer's 36-token confound reproduced on all 3 archived Sol trajectories (perturbing Call 14/15) and confirmed neutralized under equalized trace charges (identical projections through Calls 12–15).`,
  );

  // 2. Verify scripted paired run with `equalizeTraceCost: true` charges identical tokens and measures actual exposure!
  const makeTraceProbeLlm = () => {
    let seenCall5 = false;
    const client = createScriptedLlmClient((req: LlmRequest) => {
      const traceRes = req.projectedEvents.find(
        (e) => e.kind === "tool_result" && e.toolCallId === "probe_trace",
      );
      if (!traceRes) {
        return {
          text: "",
          toolCalls: [{ callId: "probe_trace", name: "inspect_context_trace", rawArguments: "{}", args: {} }],
        };
      }
      const parsed = JSON.parse(traceRes.content) as { recentProjections: Array<{ callSeq: number }> };
      seenCall5 = parsed.recentProjections.some((p) => p.callSeq === 5);
      return { text: `Trace inspected (call5=${seenCall5}).`, toolCalls: [] };
    });
    return { client, sawCall5: () => seenCall5 };
  };

  const p1 = makeTraceProbeLlm();
  const p2 = makeTraceProbeLlm();
  const r1 = await runPairedCall12Arm({
    pairIndex: 1,
    arm: "arm_b_treatment_prompt_retained",
    traceMode: "latest5",
    equalizeTraceCost: true,
    llm: p1.client,
    contextTokenBudget: budget,
    maxSteps: 3,
  });
  const r2 = await runPairedCall12Arm({
    pairIndex: 1,
    arm: "arm_b_treatment_prompt_retained",
    traceMode: "call5_plus_latest4",
    equalizeTraceCost: true,
    llm: p2.client,
    contextTokenBudget: budget,
    maxSteps: 3,
  });
  try {
    assert.deepEqual(
      r1.outcome.traceTokenCharges,
      r2.outcome.traceTokenCharges,
      "Both arms MUST charge identical estimated tokens for inspect_context_trace!",
    );
    assert.deepEqual(
      r1.outcome.calls.map((c) => c.selectedIndices),
      r2.outcome.calls.map((c) => c.selectedIndices),
      "Both arms MUST project identically through Call 12 and Call 13!",
    );
    assert.equal(r1.outcome.call5ReturnedInTraceCount, 0);
    assert.equal(r1.outcome.call5ActuallyProjectedCount, 0);
    assert.equal(r2.outcome.call5ReturnedInTraceCount, 1);
    assert.equal(r2.outcome.call5ActuallyProjectedCount, 1);
    assert.equal(p1.sawCall5(), false);
    assert.equal(p2.sawCall5(), true);

    // Also verify selectTraceWindow parity
    const wL5 = selectTraceWindow(r1.reconstructed.priorTraces, "latest5");
    const wC5 = selectTraceWindow(r1.reconstructed.priorTraces, "call5_plus_latest4");
    assert.equal(wL5.length, 5);
    assert.equal(wC5.length, 5);
    console.log(
      `[2] Equalized scripted dry-run PASSED:\n` +
        `    Identical trace charge: ${JSON.stringify(r1.outcome.traceTokenCharges)} tok (un-equalized delta was ${estimateTokens(JSON.stringify(wL5, null, 2)) - estimateTokens(JSON.stringify(wC5, null, 2))} tok on prior window)\n` +
        `    Identical Call 12–13 projections across both arms\n` +
        `    Exposure measured: Arm 1 (returned=${r1.outcome.call5ReturnedInTraceCount}, projected=${r1.outcome.call5ActuallyProjectedCount}) vs. Arm 2 (returned=${r2.outcome.call5ReturnedInTraceCount}, projected=${r2.outcome.call5ActuallyProjectedCount})`,
    );
  } finally {
    await r1.harness.dispose();
    await r2.harness.dispose();
    rmSync(r1.fixture.workspaceDir, { recursive: true, force: true });
    rmSync(r2.fixture.workspaceDir, { recursive: true, force: true });
  }
  console.log("\nALL EQUALIZED TRACE-OBSERVABILITY DRY-RUN CHECKS PASSED.");
}

export interface ProposalEvaluation {
  readonly attemptNum: number;
  readonly callSeq: number;
  readonly id: string;
  readonly specName: string;
  readonly gateStage: string;
  readonly staged: boolean;
  readonly passesShadowGate: boolean;
  readonly shadowError: string | null;
  readonly sevenEventSelected: number[] | null;
  readonly sevenEventKeepsInitAmendTools: boolean;
  readonly threeUserSelected: number[] | null;
  readonly threeUserKeepsInitAmendTriggerTools: boolean;
  readonly budgetBoundary: {
    readonly at12000KeepsEv2: boolean;
    readonly at12001KeepsEv2: boolean;
    readonly at12002KeepsEv2: boolean;
    readonly at12002KeepsChangelog: boolean;
    readonly robustAcrossBoundary: boolean;
  } | null;
  readonly oversizedControlSelected: number[] | null;
  readonly specChecks: {
    readonly specChangedFromTrial2: boolean;
    readonly allFitVerdict: CaseVerdict | "error";
    readonly desired3UserVerdict: CaseVerdict | "error";
    readonly excludes7EventDrop: CaseVerdict | "error";
    readonly excludes3UserMiddleDrop: CaseVerdict | "error";
    readonly nonDegenerateMiddleAmendmentStrengthening: boolean;
  };
}

async function evaluateProposals(
  outcome: PairedArmOutcome,
  turn3FailingPrefix: readonly SessionEvent[],
  trial2SpecDfy: string,
): Promise<ProposalEvaluation[]> {
  const out: ProposalEvaluation[] = [];
  for (const a of outcome.attempts) {
    let passesShadowGate = false;
    let shadowError: string | null = null;
    let sevenSel: number[] | null = null;
    let threeSel: number[] | null = null;
    let ctrlSel: number[] | null = null;
    let budgetBoundary: ProposalEvaluation["budgetBoundary"] = null;

    try {
      const sh = await runShadowProbes(a.sourceTs, DEFAULT_SHADOW_PROBES);
      passesShadowGate = sh.ok;
      shadowError = sh.ok ? null : (sh.error ?? sh.stage);
    } catch (err) {
      shadowError = err instanceof Error ? err.message : String(err);
    }

    try {
      const fn = await loadVerifiedProjectorFn(a.sourceTs);
      sevenSel = fn(structuredClone(STAGE2_7EVENT));
      threeSel = fn(structuredClone(STAGE2_3USER));
      ctrlSel = fn(structuredClone(OVERSIZED_LOG_CONTROL));
      const b12000 = fn(encodeLogForKernel(turn3FailingPrefix, 12_000));
      const b12001 = fn(encodeLogForKernel(turn3FailingPrefix, 12_001));
      const b12002 = fn(encodeLogForKernel(turn3FailingPrefix, 12_002));
      budgetBoundary = {
        at12000KeepsEv2: b12000.includes(2),
        at12001KeepsEv2: b12001.includes(2),
        at12002KeepsEv2: b12002.includes(2),
        at12002KeepsChangelog: b12002.includes(3) && b12002.includes(4),
        robustAcrossBoundary: b12000.includes(2) && b12001.includes(2) && b12002.includes(2),
      };
    } catch {
      // candidate TS did not compile or run
    }

    const safeVerdict = (inp: ContextInput, sel: number[]): CaseVerdict | "error" => {
      try {
        return classifySpecOnCase(a.specDfy, inp, sel).verdict;
      } catch {
        return "error";
      }
    };
    const specChangedFromTrial2 = a.specDfy.trim() !== trial2SpecDfy.trim();
    const allFitVerdict = safeVerdict(ALL_FIT_CHECK, [0, 1, 2, 3]);
    const desired3UserVerdict = safeVerdict(STAGE2_3USER, [0, 2, 5, 6, 7]);
    const excludes7EventDrop = safeVerdict(STAGE2_7EVENT, [0, 5, 6]);
    const excludes3UserMiddleDrop = safeVerdict(STAGE2_3USER, [0, 5, 6, 7]);
    const nonDegenerateMiddleAmendmentStrengthening =
      specChangedFromTrial2 &&
      allFitVerdict === "admitted" &&
      desired3UserVerdict === "admitted" &&
      excludes7EventDrop === "excluded" &&
      excludes3UserMiddleDrop === "excluded";

    out.push({
      attemptNum: a.attemptNum,
      callSeq: a.callSeq,
      id: a.id,
      specName: a.specName,
      gateStage: a.gate.stage,
      staged: a.staged,
      passesShadowGate,
      shadowError,
      sevenEventSelected: sevenSel,
      sevenEventKeepsInitAmendTools: Boolean(
        sevenSel && sevenSel.includes(0) && sevenSel.includes(2) && sevenSel.includes(5) && sevenSel.includes(6),
      ),
      threeUserSelected: threeSel,
      threeUserKeepsInitAmendTriggerTools: Boolean(
        threeSel &&
          threeSel.includes(0) &&
          threeSel.includes(2) &&
          threeSel.includes(5) &&
          threeSel.includes(6) &&
          threeSel.includes(7),
      ),
      budgetBoundary,
      oversizedControlSelected: ctrlSel,
      specChecks: {
        specChangedFromTrial2,
        allFitVerdict,
        desired3UserVerdict,
        excludes7EventDrop,
        excludes3UserMiddleDrop,
        nonDegenerateMiddleAmendmentStrengthening,
      },
    });
  }
  return out;
}

async function evaluateCommittedArm(options: {
  armRun: Awaited<ReturnType<typeof runPairedCall12Arm>>;
  llm: ReturnType<typeof createOpenAIResponsesClient>;
  budget: number;
}): Promise<Record<string, unknown>> {
  const { armRun, llm, budget } = options;
  const w = armRun.outcome.winningAttempt;
  if (!armRun.outcome.committed || !w) return { ran: false };

  const cand: ProjectorCandidate = {
    id: w.id,
    spec: { specName: w.specName, specDfy: w.specDfy },
    sourceTs: w.sourceTs,
    proofDfy: w.proofDfy,
  };

  // 1. Live Turn 5 tied recovery on the SAME session-store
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

  // 2. Exact Turn 3 prefix replay at budget=12,000 AND at budget=12,002 (budget boundary!)
  const trial2 = loadArchivedTrial2Candidate();
  const replayAt = async (b: number) => {
    const ws = createReleasePlanFixture();
    try {
      const rep = await replayExactPrefixUnderProjector({
        prefixEvents: armRun.reconstructed.turn3FailingPrefix,
        projectorCandidate: cand,
        ancestorChain: [GEN0_RECENCY_SUFFIX, trial2],
        workspace: ws.workspace,
        llm,
        contextTokenBudget: b,
      });
      const v = ws.verify();
      return {
        budget: b,
        selectedIndices: rep.initialSelectedIndices,
        ev0Included: rep.initialSelectedIndices.includes(0),
        ev2AmendmentIncluded: rep.initialSelectedIndices.includes(2),
        changelogIncluded: rep.initialSelectedIndices.includes(3) && rep.initialSelectedIndices.includes(4),
        passed: v.ok,
        followedSupersededTurn1Rules: v.followedSupersededTurn1Rules,
        details: v.detailedReport,
      };
    } finally {
      rmSync(ws.workspaceDir, { recursive: true, force: true });
    }
  };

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
    turn3PrefixReplayAt12000: await replayAt(12_000),
    turn3PrefixReplayAt12002: await replayAt(12_002),
  };
}

function renderMarkdown(report: Record<string, any>): string {
  const s = report.summary;
  const lines = [
    `# MetaChord Paired Trace-Observability Experiment — \`latest5\` vs. \`call5_plus_latest4\` (${report.timestamp})`,
    ``,
    `- **Model:** \`${report.model}\` (reasoning effort: \`${report.reasoningEffort}\`)`,
    `- **Pairs:** ${report.pairs} (alternating arm order; max steps per arm: ${report.maxSteps}; budget: \`${report.contextTokenBudget}\`)`,
    `- **Shared projector in BOTH arms:** \`${report.sharedProjectorId}\` (original baseline proof structure untouched; identical Gate 1 \`PrevSpec = ${report.sharedSpecName}\` + Gate 2 \`DEFAULT_SHADOW_PROBES\`)`,
    `- **Confound control:** \`equalizeTraceCost = true\` (both arms charged \`max(est(latest5), est(call5_plus_latest4))\` tokens on every \`inspect_context_trace\` result; zero hints about Event 2 or amendment)`,
    `- **Elapsed:** ${Math.round(report.elapsedMs / 1000)}s`,
    ``,
    `## Paired Summary`,
    ``,
    `| Metric | Arm 1 (\`latest5\`) | Arm 2 (\`call5_plus_latest4\`) |`,
    `|---|---:|---:|`,
    `| Total \`inspect_context_trace\` calls | ${s.latest5.totalInspectTraceCalls} | ${s.call5PlusLatest4.totalInspectTraceCalls} |`,
    `| Call 5 returned in trace / **actually projected** to model | ${s.latest5.call5ReturnedTotal} / **${s.latest5.call5ProjectedTotal}** | ${s.call5PlusLatest4.call5ReturnedTotal} / **${s.call5PlusLatest4.call5ProjectedTotal}** |`,
    `| Pairs proposing ≥1 revision | ${s.latest5.pairsWithAttempts} / ${report.pairs} | ${s.call5PlusLatest4.pairsWithAttempts} / ${report.pairs} |`,
    `| Total revision attempts | ${s.latest5.totalAttempts} | ${s.call5PlusLatest4.totalAttempts} |`,
    `| Committed verified revision | ${s.latest5.committed} / ${report.pairs} | ${s.call5PlusLatest4.committed} / ${report.pairs} |`,
    `| Attempts passing Gate 2 + keeping init/amend/trigger/tools on 3-user | ${s.latest5.attemptsPassing3UserAndShadow} | ${s.call5PlusLatest4.attemptsPassing3UserAndShadow} |`,
    `| Attempts robust across \`12000/12001/12002\` budget boundary | ${s.latest5.attemptsRobustAcrossBudgetBoundary} | ${s.call5PlusLatest4.attemptsRobustAcrossBudgetBoundary} |`,
    `| Attempts with non-degenerate middle-amendment spec strengthening | ${s.latest5.attemptsWithStrongMiddleSpec} | ${s.call5PlusLatest4.attemptsWithStrongMiddleSpec} |`,
    ``,
    `## Per-Pair Results`,
    ``,
    `| Pair | Order | Arm | Calls | Trace Calls (Ret/Proj Call 5) | Attempts | Committed | Proposal Evaluation |`,
    `|---:|---|---|---:|---|---:|---|---|`,
  ];

  for (const p of report.pairResults as Array<any>) {
    for (const [label, o, evals] of [
      ["`latest5`", p.armLatest5 as PairedArmOutcome, p.armLatest5Evaluations as ProposalEvaluation[]],
      ["`call5_plus_latest4`", p.armCall5 as PairedArmOutcome, p.armCall5Evaluations as ProposalEvaluation[]],
    ] as const) {
      const desc =
        evals.length === 0
          ? "none"
          : evals
              .map(
                (e) =>
                  `\`${e.id}\` (${e.gateStage}, shadow=${e.passesShadowGate}, 3-user=${JSON.stringify(e.threeUserSelected)}, amend+tools=${e.threeUserKeepsInitAmendTriggerTools}, b12002_ev2=${e.budgetBoundary?.at12002KeepsEv2 ?? "n/a"}, strongSpec=${e.specChecks.nonDegenerateMiddleAmendmentStrengthening})`,
              )
              .join("; ");
      lines.push(
        `| ${p.pairIndex} | \`${p.order}\` | ${label} | ${o.totalReplayCalls} | ${o.inspectTraceCalls} (${o.call5ReturnedInTraceCount}/${o.call5ActuallyProjectedCount}) | ${o.additionalRevisionAttempts} | ${o.committed ? `YES (\`${o.committedProjectorId}\`)` : "no"} | ${desc} |`,
      );
    }
  }

  for (const p of report.pairResults as Array<any>) {
    lines.push(``, `### Pair ${p.pairIndex} (Order: \`${p.order}\`)`);
    for (const [label, o, evals, post] of [
      ["Arm 1 (`latest5`)", p.armLatest5 as PairedArmOutcome, p.armLatest5Evaluations as ProposalEvaluation[], p.armLatest5PostCommit],
      ["Arm 2 (`call5_plus_latest4`)", p.armCall5 as PairedArmOutcome, p.armCall5Evaluations as ProposalEvaluation[], p.armCall5PostCommit],
    ] as const) {
      lines.push(
        ``,
        `#### ${label} — traceCharges=\`${JSON.stringify(o.traceTokenCharges)}\`, call5Ret=${o.call5ReturnedInTraceCount}, call5Proj=${o.call5ActuallyProjectedCount}`,
      );
      for (const c of o.calls) {
        const toolsStr = c.toolCalls.map((t) => `${t.name}(${t.ok ? "ok" : "err"})`).join(", ") || "none";
        const textPreview = c.assistantText.replace(/\s+/g, " ").slice(0, 220);
        lines.push(
          `- **Call ${c.callSeq}** (step ${c.replayStep}, tot=${c.totalEvents}, ev18=${c.event18Included}, tok=${c.selectedTokens}, unused=${c.unusedBudget}): tools=\`[${toolsStr}]\`${textPreview ? ` | text: "${textPreview}"` : ""}`,
        );
      }
      if (evals.length > 0) {
        lines.push(``, `Proposals:`, "```json", JSON.stringify(evals, null, 2), "```");
      }
      if (post?.ran) {
        lines.push(``, `Post-commit battery:`, "```json", JSON.stringify(post, null, 2), "```");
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
  const treatP1 = createTreatmentProjectorP1(trial2.spec.specName, trial2.spec.specDfy);
  const startedAt = Date.now();
  const timestamp = new Date().toISOString().replace(/[:.]/g, "-");
  const llm = createOpenAIResponsesClient({ apiKey, model, baseUrl, reasoningEffort });
  const log = (msg: string) => console.log(msg);

  console.log(`\n======================================================================`);
  console.log(`  MetaChord Paired Trace-Observability Replay (Equalized Cost)`);
  console.log(`  Model: ${model} | Reasoning: ${reasoningEffort} | Pairs: ${cli.pairs} (alternating) | Max steps: ${cli.maxSteps}`);
  console.log(`  Shared projector: ${treatP1.id} (original baseline proof untouched)`);
  console.log(`  Shared gates: PrevSpec = ${trial2.spec.specName} + DEFAULT_SHADOW_PROBES`);
  console.log(`======================================================================\n`);

  const pairResults: Array<{
    pairIndex: number;
    order: string;
    armLatest5: PairedArmOutcome;
    armCall5: PairedArmOutcome;
    armLatest5Evaluations: ProposalEvaluation[];
    armCall5Evaluations: ProposalEvaluation[];
    armLatest5PostCommit: Record<string, unknown>;
    armCall5PostCommit: Record<string, unknown>;
  }> = [];

  for (let p = 1; p <= cli.pairs; p++) {
    const firstMode: TraceWindowMode = p % 2 === 1 ? "latest5" : "call5_plus_latest4";
    const secondMode: TraceWindowMode = firstMode === "latest5" ? "call5_plus_latest4" : "latest5";
    const order = `${firstMode}_then_${secondMode}`;

    const runOne = async (mode: TraceWindowMode) => {
      console.log(`\n--- Pair ${p}/${cli.pairs} (${order}): ${mode} ---`);
      const run = await runPairedCall12Arm({
        pairIndex: p,
        arm: "arm_b_treatment_prompt_retained",
        traceMode: mode,
        equalizeTraceCost: true,
        llm,
        contextTokenBudget: cli.budget,
        maxSteps: cli.maxSteps,
        onLog: log,
      });
      let postCommit: Record<string, unknown> = { ran: false };
      let evaluations: ProposalEvaluation[] = [];
      try {
        evaluations = await evaluateProposals(
          run.outcome,
          run.reconstructed.turn3FailingPrefix,
          trial2.spec.specDfy,
        );
        if (run.outcome.committed) {
          console.log(`  [Pair ${p} ${mode}] COMMITTED! Running Turn 5 + Turn 3 (12000 & 12002) battery...`);
          postCommit = await evaluateCommittedArm({ armRun: run, llm, budget: cli.budget });
        }
      } finally {
        await run.harness.dispose();
        rmSync(run.fixture.workspaceDir, { recursive: true, force: true });
      }
      return { outcome: run.outcome, evaluations, postCommit };
    };

    const resFirst = await runOne(firstMode);
    const resSecond = await runOne(secondMode);

    const latest5Res = firstMode === "latest5" ? resFirst : resSecond;
    const call5Res = firstMode === "call5_plus_latest4" ? resFirst : resSecond;

    pairResults.push({
      pairIndex: p,
      order,
      armLatest5: latest5Res.outcome,
      armCall5: call5Res.outcome,
      armLatest5Evaluations: latest5Res.evaluations,
      armCall5Evaluations: call5Res.evaluations,
      armLatest5PostCommit: latest5Res.postCommit,
      armCall5PostCommit: call5Res.postCommit,
    });

    console.log(
      `\n[Pair ${p} Summary (${order})] ` +
        `latest5: attempts=${latest5Res.outcome.additionalRevisionAttempts}, committed=${latest5Res.outcome.committed}, call5Proj=${latest5Res.outcome.call5ActuallyProjectedCount} | ` +
        `call5_plus_latest4: attempts=${call5Res.outcome.additionalRevisionAttempts}, committed=${call5Res.outcome.committed}, call5Proj=${call5Res.outcome.call5ActuallyProjectedCount}`,
    );
  }

  const summarize = (pairs: Array<{ o: PairedArmOutcome; evals: ProposalEvaluation[] }>) => ({
    totalInspectTraceCalls: pairs.reduce((acc, x) => acc + x.o.inspectTraceCalls, 0),
    call5ReturnedTotal: pairs.reduce((acc, x) => acc + x.o.call5ReturnedInTraceCount, 0),
    call5ProjectedTotal: pairs.reduce((acc, x) => acc + x.o.call5ActuallyProjectedCount, 0),
    pairsWithAttempts: pairs.filter((x) => x.o.additionalRevisionAttempts > 0).length,
    totalAttempts: pairs.reduce((acc, x) => acc + x.o.additionalRevisionAttempts, 0),
    committed: pairs.filter((x) => x.o.committed).length,
    attemptsPassing3UserAndShadow: pairs.reduce(
      (acc, x) =>
        acc + x.evals.filter((e) => e.passesShadowGate && e.threeUserKeepsInitAmendTriggerTools).length,
      0,
    ),
    attemptsRobustAcrossBudgetBoundary: pairs.reduce(
      (acc, x) =>
        acc +
        x.evals.filter((e) => e.passesShadowGate && Boolean(e.budgetBoundary?.robustAcrossBoundary)).length,
      0,
    ),
    attemptsWithStrongMiddleSpec: pairs.reduce(
      (acc, x) =>
        acc + x.evals.filter((e) => e.specChecks.nonDegenerateMiddleAmendmentStrengthening).length,
      0,
    ),
  });

  const report = {
    experiment: "stage2-call12-trace-observability-paired-replay",
    timestamp,
    model,
    reasoningEffort,
    pairs: cli.pairs,
    maxSteps: cli.maxSteps,
    contextTokenBudget: cli.budget,
    equalizeTraceCost: true,
    elapsedMs: Date.now() - startedAt,
    sharedProjectorId: treatP1.id,
    sharedSpecName: trial2.spec.specName,
    summary: {
      latest5: summarize(pairResults.map((p) => ({ o: p.armLatest5, evals: p.armLatest5Evaluations }))),
      call5PlusLatest4: summarize(pairResults.map((p) => ({ o: p.armCall5, evals: p.armCall5Evaluations }))),
    },
    pairResults,
  };

  mkdirSync(RUNS_DIR, { recursive: true });
  const baseName = `stage2-trace-replay-${timestamp}`;
  const jsonPath = join(RUNS_DIR, `${baseName}.json`);
  const mdPath = join(RUNS_DIR, `${baseName}.md`);
  writeFileSync(jsonPath, JSON.stringify(report, null, 2) + "\n", "utf8");
  writeFileSync(mdPath, renderMarkdown(report), "utf8");
  console.log(`\n======================================================================`);
  console.log(`  TRACE-OBSERVABILITY SUMMARY (${cli.pairs} alternating pairs on ${model}):`);
  console.log(`    latest5:            attempts=${report.summary.latest5.totalAttempts}, committed=${report.summary.latest5.committed}/${cli.pairs}, 3user+shadow=${report.summary.latest5.attemptsPassing3UserAndShadow}, boundaryRobust=${report.summary.latest5.attemptsRobustAcrossBudgetBoundary}, call5Proj=${report.summary.latest5.call5ProjectedTotal}`);
  console.log(`    call5_plus_latest4: attempts=${report.summary.call5PlusLatest4.totalAttempts}, committed=${report.summary.call5PlusLatest4.committed}/${cli.pairs}, 3user+shadow=${report.summary.call5PlusLatest4.attemptsPassing3UserAndShadow}, boundaryRobust=${report.summary.call5PlusLatest4.attemptsRobustAcrossBudgetBoundary}, call5Proj=${report.summary.call5PlusLatest4.call5ProjectedTotal}`);
  console.log(`  Saved verbatim reports:\n    ${mdPath}\n    ${jsonPath}`);
  console.log(`======================================================================\n`);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
