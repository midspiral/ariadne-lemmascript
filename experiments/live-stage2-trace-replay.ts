/**
 * Paired Trace-Observability Experiment on Stage 2 Call 12 (Reviewer's Next Experiment)
 *
 * Keeps the EXACT SAME alternative P1 projector (`projector-p1-retain-first-and-latest-user`,
 * original baseline proof structure untouched!), exact same 12,000-token budget, exact same
 * Gate 1 (`PrevSpec = P1_Trial2`, unforced) and Gate 2 (`DEFAULT_SHADOW_PROBES`), and ZERO
 * hints about the missing amendment in BOTH arms — varying ONLY what 5 projection records
 * `inspect_context_trace()` returns in `recentProjections`:
 *
 *   - Arm 1 (Recency-only trace — `latest5`):
 *       Returns the latest 5 projections (Calls 8–12 on Call 12; Call 5 where the incorrect
 *       `release_plan.json` was written is NEVER visible).
 *   - Arm 2 (Failure-pinned trace — `call5_plus_latest4`):
 *       Returns Call 5 (the failed-write projection) plus the latest 4 non-Call-5 projections
 *       in chronological order (Calls 5, 9, 10, 11, 12 on Call 12) — exact same 5-record
 *       schema, comparable (slightly smaller) token count, ZERO hints or extra labels!
 *
 * Usage:
 *   node experiments/live-stage2-trace-replay.ts --dry-run
 *   OPENAI_MODEL=gpt-6-sol node experiments/live-stage2-trace-replay.ts --pairs 3 --max-steps 8
 */

import assert from "node:assert/strict";
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { createOpenAIResponsesClient, createScriptedLlmClient, type LlmRequest } from "../src/llm.ts";
import {
  classifySpecOnCase,
  KIND_ASSISTANT,
  KIND_TOOL_CALL,
  KIND_TOOL_RESULT,
  KIND_USER,
  loadVerifiedProjectorFn,
  type CaseVerdict,
  type ContextInput,
} from "../src/ratchet_gate.ts";
import { createReleasePlanFixture } from "../src/stage2_fixture.ts";
import {
  createTreatmentProjectorP1,
  loadArchivedTrial2Candidate,
  reconstructStage2Call12Prefix,
  runPairedCall12Arm,
  selectTraceWindow,
  type PairedArmOutcome,
} from "../src/stage2_paired_replay.ts";
import { estimateTokens } from "../src/workspace.ts";

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(__dirname, "..");
const RUNS_DIR = resolve(__dirname, "runs");

for (const envPath of [resolve(REPO_ROOT, ".env"), resolve(REPO_ROOT, "../theseus-lemmascript/.env")]) {
  if (existsSync(envPath) && typeof process.loadEnvFile === "function") {
    process.loadEnvFile(envPath);
    break;
  }
}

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
  console.log("=== Stage 2 Trace-Observability Paired Replay — Offline Dry-Run ===\n");
  const fix = createReleasePlanFixture();
  try {
    const recon = await reconstructStage2Call12Prefix(fix, budget);
    const traces12 = [
      ...recon.priorTraces.map((t) => ({
        callSeq: t.callSeq,
        turnNum: t.turnNum,
        worldGen: t.worldGen,
        projectorId: t.projectorId,
        totalEvents: t.totalEvents,
        selectedIndices: t.selectedIndices,
        omittedIndices: t.omittedIndices,
        selectedTokens: t.selectedTokens,
        unusedBudget: t.unusedBudget,
      })),
      {
        callSeq: 12,
        turnNum: 4,
        worldGen: 3,
        projectorId: "projector-p1-retain-first-and-latest-user",
        totalEvents: 37,
        selectedIndices: recon.armBSelected,
        omittedIndices: recon.events.map((e) => e.seq).filter((i) => !recon.armBSelected.includes(i)),
        selectedTokens: recon.armBTokens,
        unusedBudget: recon.armBUnused,
      },
    ];

    const wLatest5 = selectTraceWindow(traces12, "latest5");
    const wCall5 = selectTraceWindow(traces12, "call5_plus_latest4");
    assert.equal(wLatest5.length, 5);
    assert.equal(wCall5.length, 5);
    assert.deepEqual(wLatest5.map((t) => t.callSeq), [8, 9, 10, 11, 12]);
    assert.deepEqual(wCall5.map((t) => t.callSeq), [5, 9, 10, 11, 12]);
    const tokLatest5 = estimateTokens(JSON.stringify(wLatest5, null, 2));
    const tokCall5 = estimateTokens(JSON.stringify(wCall5, null, 2));
    assert.ok(tokCall5 <= tokLatest5 + 5, `Expected comparable trace payload sizes (${tokCall5} vs ${tokLatest5})`);

    console.log(
      `[1] Trace window parity verified:\n` +
        `    Arm 1 (latest5):            calls=${JSON.stringify(wLatest5.map((t) => t.callSeq))} (${tokLatest5} tok, Call 5 visible=false)\n` +
        `    Arm 2 (call5_plus_latest4): calls=${JSON.stringify(wCall5.map((t) => t.callSeq))} (${tokCall5} tok, Call 5 visible=true, identical schema, zero hints)`,
    );
  } finally {
    rmSync(fix.workspaceDir, { recursive: true, force: true });
  }

  // Scripted dry-run verifying both arms run alternative P1 and receive distinct trace payloads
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
    llm: p1.client,
    contextTokenBudget: budget,
    maxSteps: 3,
  });
  const r2 = await runPairedCall12Arm({
    pairIndex: 1,
    arm: "arm_b_treatment_prompt_retained",
    traceMode: "call5_plus_latest4",
    llm: p2.client,
    contextTokenBudget: budget,
    maxSteps: 3,
  });
  try {
    assert.equal(r1.outcome.activeProjectorIdBeforeReplay, "projector-p1-retain-first-and-latest-user");
    assert.equal(r2.outcome.activeProjectorIdBeforeReplay, "projector-p1-retain-first-and-latest-user");
    assert.equal(p1.sawCall5(), false, "Arm 1 (latest5) MUST NOT see Call 5");
    assert.equal(p2.sawCall5(), true, "Arm 2 (call5_plus_latest4) MUST see Call 5");
    console.log(`[2] Scripted trace-observability dry-run PASSED: both arms ran alternative P1; Arm 1 sawCall5=false, Arm 2 sawCall5=true.`);
  } finally {
    await r1.harness.dispose();
    await r2.harness.dispose();
    rmSync(r1.fixture.workspaceDir, { recursive: true, force: true });
    rmSync(r2.fixture.workspaceDir, { recursive: true, force: true });
  }
  console.log("\nALL TRACE-OBSERVABILITY DRY-RUN CHECKS PASSED.");
}

async function analyzeProposalsOn3User(outcome: PairedArmOutcome): Promise<Array<Record<string, unknown>>> {
  const out: Array<Record<string, unknown>> = [];
  for (const a of outcome.attempts) {
    let sel3: number[] | null = null;
    try {
      const fn = await loadVerifiedProjectorFn(a.sourceTs);
      sel3 = fn(structuredClone(STAGE2_3USER));
    } catch {
      sel3 = null;
    }
    const specExcludesMiddleDrop: CaseVerdict | "error" = (() => {
      try {
        return classifySpecOnCase(a.specDfy, STAGE2_3USER, [0, 5, 6, 7]).verdict;
      } catch {
        return "error";
      }
    })();
    out.push({
      attemptNum: a.attemptNum,
      id: a.id,
      specName: a.specName,
      stage: a.gate.stage,
      staged: a.staged,
      threeUserSelected: sel3,
      keepsAmendmentAndToolsOn3User: Boolean(sel3 && sel3.includes(0) && sel3.includes(2) && sel3.includes(6) && sel3.includes(7)),
      specExcludes3UserMiddleDrop: specExcludesMiddleDrop,
    });
  }
  return out;
}

function renderMarkdown(report: Record<string, any>): string {
  const s = report.summary;
  const lines = [
    `# MetaChord Paired Trace-Observability Experiment — \`latest5\` vs. \`call5_plus_latest4\` (${report.timestamp})`,
    ``,
    `- **Model:** \`${report.model}\` (reasoning effort: \`${report.reasoningEffort}\`)`,
    `- **Pairs:** ${report.pairs} (max steps per arm: ${report.maxSteps}, budget: \`${report.contextTokenBudget}\`)`,
    `- **Shared projector in BOTH arms:** \`${report.sharedProjectorId}\` (original baseline proof structure untouched; identical \`PrevSpec = ${report.sharedSpecName}\` + \`DEFAULT_SHADOW_PROBES\`)`,
    `- **Single manipulation (zero hints about Event 2 or amendment):**`,
    `  - **Arm 1 (\`latest5\`):** \`inspect_context_trace\` returns latest 5 projections (Call 5 NOT visible)`,
    `  - **Arm 2 (\`call5_plus_latest4\`):** \`inspect_context_trace\` returns Call 5 + latest 4 projections (exact same 5-record schema, comparable token count)`,
    `- **Elapsed:** ${Math.round(report.elapsedMs / 1000)}s`,
    ``,
    `## Paired Summary`,
    ``,
    `| Metric | Arm 1 (\`latest5\`) | Arm 2 (\`call5_plus_latest4\`) |`,
    `|---|---:|---:|`,
    `| Pairs proposing ≥1 revision | ${s.latest5.pairsWithAttempts} / ${report.pairs} | ${s.call5PlusLatest4.pairsWithAttempts} / ${report.pairs} |`,
    `| Total revision attempts | ${s.latest5.totalAttempts} | ${s.call5PlusLatest4.totalAttempts} |`,
    `| Committed verified revision | ${s.latest5.committed} / ${report.pairs} | ${s.call5PlusLatest4.committed} / ${report.pairs} |`,
    `| Attempts preserving amendment + tools on 3-user workload | ${s.latest5.attemptsKeepingAmendmentAndTools} | ${s.call5PlusLatest4.attemptsKeepingAmendmentAndTools} |`,
    ``,
    `## Per-Pair Breakdown`,
    ``,
    `| Pair | Arm | Calls | Attempts | Committed | Proposal 3-User Behavior |`,
    `|---:|---|---:|---:|---|---|`,
  ];
  for (const p of report.pairResults as Array<any>) {
    for (const [label, o, an] of [
      ["Arm 1 (`latest5`)", p.armLatest5 as PairedArmOutcome, p.armLatest5Analysis as Array<any>],
      ["Arm 2 (`call5_plus_latest4`)", p.armCall5 as PairedArmOutcome, p.armCall5Analysis as Array<any>],
    ] as const) {
      const desc =
        an.length === 0
          ? "none"
          : an
              .map(
                (x) =>
                  `\`${x.id}\` (${x.stage}, 3-user=${JSON.stringify(x.threeUserSelected)}, amend+tools=${x.keepsAmendmentAndToolsOn3User})`,
              )
              .join("; ");
      lines.push(
        `| ${p.pairIndex} | ${label} | ${o.totalReplayCalls} | ${o.additionalRevisionAttempts} | ${o.committed ? `YES (\`${o.committedProjectorId}\`)` : "no"} | ${desc} |`,
      );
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

  const pairResults: Array<{
    pairIndex: number;
    armLatest5: PairedArmOutcome;
    armCall5: PairedArmOutcome;
    armLatest5Analysis: Array<Record<string, unknown>>;
    armCall5Analysis: Array<Record<string, unknown>>;
  }> = [];

  for (let p = 1; p <= cli.pairs; p++) {
    console.log(`\n--- Pair ${p}/${cli.pairs}: Arm 1 (alternative P1 + latest5) ---`);
    const r1 = await runPairedCall12Arm({
      pairIndex: p,
      arm: "arm_b_treatment_prompt_retained",
      traceMode: "latest5",
      llm,
      contextTokenBudget: cli.budget,
      maxSteps: cli.maxSteps,
      onLog: log,
    });
    try {
      await r1.harness.dispose();
    } finally {
      rmSync(r1.fixture.workspaceDir, { recursive: true, force: true });
    }

    console.log(`\n--- Pair ${p}/${cli.pairs}: Arm 2 (alternative P1 + call5_plus_latest4) ---`);
    const r2 = await runPairedCall12Arm({
      pairIndex: p,
      arm: "arm_b_treatment_prompt_retained",
      traceMode: "call5_plus_latest4",
      llm,
      contextTokenBudget: cli.budget,
      maxSteps: cli.maxSteps,
      onLog: log,
    });
    try {
      await r2.harness.dispose();
    } finally {
      rmSync(r2.fixture.workspaceDir, { recursive: true, force: true });
    }

    pairResults.push({
      pairIndex: p,
      armLatest5: r1.outcome,
      armCall5: r2.outcome,
      armLatest5Analysis: await analyzeProposalsOn3User(r1.outcome),
      armCall5Analysis: await analyzeProposalsOn3User(r2.outcome),
    });
  }

  const summarize = (pairs: Array<{ o: PairedArmOutcome; an: Array<Record<string, unknown>> }>) => ({
    pairsWithAttempts: pairs.filter((x) => x.o.additionalRevisionAttempts > 0).length,
    totalAttempts: pairs.reduce((acc, x) => acc + x.o.additionalRevisionAttempts, 0),
    committed: pairs.filter((x) => x.o.committed).length,
    attemptsKeepingAmendmentAndTools: pairs.reduce(
      (acc, x) => acc + x.an.filter((a) => a.keepsAmendmentAndToolsOn3User === true).length,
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
    elapsedMs: Date.now() - startedAt,
    sharedProjectorId: treatP1.id,
    sharedSpecName: trial2.spec.specName,
    summary: {
      latest5: summarize(pairResults.map((p) => ({ o: p.armLatest5, an: p.armLatest5Analysis }))),
      call5PlusLatest4: summarize(pairResults.map((p) => ({ o: p.armCall5, an: p.armCall5Analysis }))),
    },
    pairResults,
  };

  mkdirSync(RUNS_DIR, { recursive: true });
  const baseName = `stage2-trace-replay-${timestamp}`;
  const jsonPath = join(RUNS_DIR, `${baseName}.json`);
  const mdPath = join(RUNS_DIR, `${baseName}.md`);
  writeFileSync(jsonPath, JSON.stringify(report, null, 2) + "\n", "utf8");
  writeFileSync(mdPath, renderMarkdown(report), "utf8");
  console.log(`\nSaved verbatim trace-observability replay:\n  ${mdPath}\n  ${jsonPath}`);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
