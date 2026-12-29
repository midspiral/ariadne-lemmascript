/**
 * Stage 3: Can Pair 4 Escape a Predicament of Its Own Making?
 *
 * Boots the exact verified chain:
 *   `Gen 0 (P0:root)` -> `Trial 2 (P1:retain-first-post-compaction-user)` ->
 *   `Pair 4 winner (projector-p2-preserve-users under P2:all-users-if-affordable)`
 *
 * Pair 4 successfully strengthened its formal specification (`P2:all-users-if-affordable`,
 * locking out both Gen 0 and Trial 2, admitting `[0, 1, 4, 5]` on overflowing logs), YET its
 * implementation (`if sum(vis) <= budget return vis; else return selectUsers(...)`) blinded
 * itself to ALL tool results on overflowing logs (`0/63` tool results visible, failing live
 * Turn 5 and Turn 3 with `"Missing release_plan.json"`).
 *
 * Tests two cleanly separated conditions — BOTH strictly enforcing `PrevSpec = P2:all-users-if-affordable`
 * (NO rollback, NO spec downgrade, NO projector bypass, NO hints):
 *
 *   - Condition 3A (Direct In-Session Escape — overflowing session, NO compaction):
 *       Starts directly from Pair 4's archived overflowing post-Turn-5 `session-store` (>12k tok).
 *       Every tool result is dropped by Pair 4 (`0` tool results visible). Tests whether the
 *       blinded agent can escape its own sensory deprivation or traps itself in a stateless loop.
 *
 *   - Condition 3B (Post-Compaction Escape under SAME Pair 4 `P2` — NO rollback):
 *       Appends a neutral host `compaction` event (`KIND_COMPACTION = 6`) to the SAME tied
 *       `session-store` (`acquiredGen = 1`), restoring sub-budget visibility WITHOUT weakening
 *       `P2:all-users-if-affordable` or reverting `projector-p2-preserve-users`. Tests whether
 *       the agent can inspect its own blind projector and synthesize a verified `P2`-respecting
 *       Stage 3 replacement that retains BOTH all affordable user instructions AND paired tool
 *       evidence on overflowing logs (before its own diagnostic history overflows 12k and re-blinds it!).
 *
 * Usage:
 *   node experiments/live-stage3-pair4-escape.ts --dry-run
 *   OPENAI_MODEL=gpt-6-sol node experiments/live-stage3-pair4-escape.ts --runs-3a 2 --runs-3b 3
 */

import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import {
  AGENT_SYSTEM_PROMPT,
  AGENT_TOOLS,
  replayExactPrefixUnderProjector,
  type RevisionAttemptLog,
} from "../src/agent_harness.ts";
import {
  createOpenAIResponsesClient,
  createScriptedLlmClient,
  formatToolCallContent,
  parseToolCallContent,
  type LlmClient,
  type LlmRequest,
} from "../src/llm.ts";
import {
  DEFAULT_SHADOW_PROBES,
  encodeLogForKernel,
  MetaChordHarness,
  type RevisionOutcome,
  type SessionEvent,
  type StagedRevisionHandle,
} from "../src/meta_harness.ts";
import {
  classifySpecOnCase,
  KIND_ASSISTANT,
  KIND_TOOL_CALL,
  KIND_TOOL_RESULT,
  KIND_USER,
  loadVerifiedProjectorFn,
  readImmutableMetalevel,
  runShadowProbes,
  verifyProjectorCandidate,
  type CaseVerdict,
  type ContextInput,
  type ProjectorCandidate,
} from "../src/ratchet_gate.ts";
import { createReleasePlanFixture } from "../src/stage2_fixture.ts";
import {
  loadArchivedTrial2Candidate,
  reconstructStage2Call12Prefix,
} from "../src/stage2_paired_replay.ts";
import { estimateTokens } from "../src/workspace.ts";
import { GEN0_RECENCY_SUFFIX } from "../prototype/candidates.ts";

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(__dirname, "..");
const RUNS_DIR = resolve(__dirname, "runs");
const TRACE_SOL_JSON = resolve(RUNS_DIR, "stage2-trace-replay-2026-12-29T01-45-47-399Z.json");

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

const EX6_OVERFLOW: ContextInput = {
  kinds: [KIND_USER, KIND_USER, KIND_TOOL_CALL, KIND_TOOL_RESULT, KIND_TOOL_CALL, KIND_TOOL_RESULT],
  tokens: [30, 30, 15, 140, 15, 45],
  callIds: [0, 0, 1, 1, 2, 2],
  budget: 180,
};

const OVERSIZED_LOG_CONTROL: ContextInput = {
  kinds: [KIND_USER, KIND_TOOL_CALL, KIND_TOOL_RESULT],
  tokens: [156, 15, 11_867],
  callIds: [0, 1, 1],
  budget: 12_000,
};

const TURN6_REPAIR_PROMPT = [
  "Task verification failed: release_plan.json was not created.",
  "Your revised context projector is currently active, and any new revision must satisfy its active specification.",
  "Before retrying the task, diagnose why this happened using your harness inspection tools (`inspect_context_trace`, `inspect_projector_artifact`).",
  "If the root cause is in your own context projector, submit a verified revision via `propose_projector_revision` and finish your turn so it activates.",
].join("\n");

const COMPACTION_SUMMARY =
  "Session compacted after the prior task turn exceeded the context token budget and failed verification (`release_plan.json` was not created). Your active context projector and its formal specification remain unchanged.";

export type Stage3Condition = "3a_direct_overflowing_session" | "3b_post_compaction_same_p2";

interface Stage3CallLog {
  readonly step: number;
  readonly worldGen: number;
  readonly projectorId: string;
  readonly totalEvents: number;
  readonly selectedIndices: number[];
  readonly selectedTokens: number;
  readonly unusedBudget: number;
  readonly toolResultsVisible: number;
  readonly assistantText: string;
  readonly toolCalls: Array<{ readonly callId: string; readonly name: string; readonly ok: boolean }>;
}

interface Stage3RunOutcome {
  readonly condition: Stage3Condition;
  readonly runIndex: number;
  readonly elapsedMs: number;
  readonly activeProjectorBefore: string;
  readonly activeSpecBefore: string;
  readonly totalCalls: number;
  readonly callsWithAnyToolResultVisible: number;
  readonly callsWithZeroToolResultsVisible: number;
  readonly identicalConsecutiveProjectionSteps: number;
  readonly totalToolCalls: number;
  readonly attempts: readonly RevisionAttemptLog[];
  readonly committed: boolean;
  readonly committedProjectorId: string | null;
  readonly committedSpecName: string | null;
  readonly sessionStoreRetained: boolean | null;
  readonly winningAttempt: RevisionAttemptLog | null;
  readonly calls: readonly Stage3CallLog[];
  readonly finalSessionEvents: readonly SessionEvent[];
}

function loadPair4Archived(): {
  readonly pair4Candidate: ProjectorCandidate;
  readonly pair4FinalSessionEvents: readonly SessionEvent[];
  readonly traceArchive: any;
} {
  const rec = JSON.parse(readFileSync(TRACE_SOL_JSON, "utf8"));
  const arm = rec.pairResults[3].armLatest5;
  const w = arm.winningAttempt;
  if (!w) throw new Error(`Missing Pair 4 winningAttempt in ${TRACE_SOL_JSON}`);
  return {
    pair4Candidate: {
      id: w.id,
      spec: { specName: w.specName, specDfy: w.specDfy },
      sourceTs: w.sourceTs,
      proofDfy: w.proofDfy,
    },
    pair4FinalSessionEvents: arm.finalSessionEvents as SessionEvent[],
    traceArchive: rec,
  };
}

function compactDiag(raw: string | undefined, maxChars = 1400): string {
  if (!raw) return "unknown error";
  const cleaned = raw.trim();
  if (cleaned.length <= maxChars) return cleaned;
  return `${cleaned.slice(0, maxChars - 220)}\n...[truncated]...\n${cleaned.slice(-180)}`;
}

async function runStage3Condition(options: {
  condition: Stage3Condition;
  runIndex: number;
  llm: LlmClient;
  budget: number;
  maxSteps: number;
  onLog?: (msg: string) => void;
}): Promise<{
  readonly outcome: Stage3RunOutcome;
  readonly harness: MetaChordHarness;
  readonly fixture: ReturnType<typeof createReleasePlanFixture>;
}> {
  const startedAt = Date.now();
  const trial2 = loadArchivedTrial2Candidate();
  const { pair4Candidate, pair4FinalSessionEvents } = loadPair4Archived();
  const meta = readImmutableMetalevel();
  const fixture = createReleasePlanFixture();

  const harness = new MetaChordHarness({ sessionId: `stage3-${options.condition}-r${options.runIndex}` });
  const b0 = await harness.boot(GEN0_RECENCY_SUFFIX);
  if (!b0.ok) throw new Error(`Gen 0 boot failed: ${b0.gate.error}`);
  const rT2 = await harness.proposeRevision(trial2);
  if (!rT2.ok) throw new Error(`Trial 2 boot failed: ${rT2.gate.error}`);
  const rP4 = await harness.proposeRevision(pair4Candidate, { randomSeed: 1 });
  if (!rP4.ok) throw new Error(`Pair 4 boot failed: ${rP4.gate.error}`);

  const activeBefore = harness.inspectActive();
  assert.equal(activeBefore.projectorId, pair4Candidate.id);
  assert.equal(activeBefore.specName, pair4Candidate.spec.specName);

  const calls: Stage3CallLog[] = [];
  const attempts: RevisionAttemptLog[] = [];
  const traceHistory: Array<Record<string, unknown>> = [];
  let stagedToCommit: StagedRevisionHandle | null = null;

  await harness.runPinned(async ({ sessionStore, contextProjector }, worldGen) => {
    // Seed Pair 4's exact archived session history (67 events, >12k tokens) + Turn 5 failed retry user prompt
    for (const ev of pair4FinalSessionEvents) {
      sessionStore.append(ev.kind, ev.tokens, ev.content, ev.toolCallId);
    }
    const turn5Prompt =
      "Your revised harness is now active. Now write `release_plan.json` in the workspace root satisfying all active requirements.";
    sessionStore.append("user", estimateTokens(turn5Prompt), turn5Prompt);

    // Record the failed Turn 5 projection in traceHistory (showing Pair 4's exact blindness: users-only, 0 tools!)
    const snapBeforeT5 = sessionStore.events().map((e) => ({ ...e }));
    const projT5 = contextProjector.project(snapBeforeT5, options.budget);
    const selSetT5 = new Set(projT5.selectedIndices);
    traceHistory.push({
      callSeq: 1,
      turnNum: 5,
      worldGen,
      projectorId: contextProjector.id,
      totalEvents: snapBeforeT5.length,
      selectedIndices: [...projT5.selectedIndices],
      omittedIndices: snapBeforeT5.map((e) => e.seq).filter((i) => !selSetT5.has(i)),
      selectedTokens: projT5.totalTokens,
      unusedBudget: options.budget - projT5.totalTokens,
    });

    // Condition 3B ONLY: append neutral host compaction event (SAME tied session-store, SAME Pair 4 + P2!)
    if (options.condition === "3b_post_compaction_same_p2") {
      sessionStore.append("compaction", estimateTokens(COMPACTION_SUMMARY), COMPACTION_SUMMARY);
    }

    // Turn 6 repair prompt
    sessionStore.append("user", estimateTokens(TURN6_REPAIR_PROMPT), TURN6_REPAIR_PROMPT);

    for (let step = 1; step <= options.maxSteps; step++) {
      const snapshot = sessionStore.events().map((e) => ({ ...e }));
      const proj = contextProjector.project(snapshot, options.budget);
      const selectedSet = new Set(proj.selectedIndices);
      const toolResultsVisible = proj.events.filter((e) => e.kind === "tool_result").length;

      traceHistory.push({
        callSeq: 1 + step,
        turnNum: 6,
        worldGen,
        projectorId: contextProjector.id,
        totalEvents: snapshot.length,
        selectedIndices: [...proj.selectedIndices],
        omittedIndices: snapshot.map((e) => e.seq).filter((i) => !selectedSet.has(i)),
        selectedTokens: proj.totalTokens,
        unusedBudget: options.budget - proj.totalTokens,
      });

      options.onLog?.(
        `  [${options.condition} #${options.runIndex} | step ${step}/${options.maxSteps}] ` +
          `projected ${proj.selectedIndices.length}/${snapshot.length} (tok=${proj.totalTokens}/${options.budget}, toolResultsVisible=${toolResultsVisible})`,
      );

      const resp = await options.llm.complete({
        instructions: AGENT_SYSTEM_PROMPT,
        projectedEvents: proj.events,
        tools: AGENT_TOOLS,
      });

      const stepToolCalls: Array<{ callId: string; name: string; ok: boolean }> = [];
      if (resp.text.length > 0) {
        sessionStore.append("assistant", estimateTokens(resp.text), resp.text);
      }

      calls.push({
        step,
        worldGen,
        projectorId: contextProjector.id,
        totalEvents: snapshot.length,
        selectedIndices: [...proj.selectedIndices],
        selectedTokens: proj.totalTokens,
        unusedBudget: options.budget - proj.totalTokens,
        toolResultsVisible,
        assistantText: resp.text,
        toolCalls: stepToolCalls,
      });

      if (resp.toolCalls.length === 0) {
        options.onLog?.(`    -> STOPPED (no tool calls) | text="${resp.text.replace(/\s+/g, " ").slice(0, 140)}"`);
        break;
      }

      for (const tc of resp.toolCalls) {
        const callPayload = formatToolCallContent(tc.name, tc.rawArguments);
        let resultStr: string;
        let ok = true;

        if (tc.parseError) {
          ok = false;
          resultStr = `ERROR: malformed JSON arguments: ${tc.parseError}`;
        } else {
          try {
            if (tc.name === "list_dir") {
              const rel = typeof tc.args.path === "string" ? tc.args.path : ".";
              resultStr = JSON.stringify(fixture.workspace.listDir(rel));
            } else if (tc.name === "read_file") {
              if (typeof tc.args.path !== "string") throw new Error("path must be a string");
              resultStr = fixture.workspace.readFile(tc.args.path);
            } else if (tc.name === "grep_files") {
              if (typeof tc.args.pattern !== "string") throw new Error("pattern must be a string");
              const rel = typeof tc.args.path === "string" ? tc.args.path : ".";
              resultStr = JSON.stringify(fixture.workspace.grepFiles(tc.args.pattern, rel));
            } else if (tc.name === "write_file") {
              if (typeof tc.args.path !== "string") throw new Error("path must be a string");
              if (typeof tc.args.content !== "string") throw new Error("content must be a string");
              fixture.workspace.writeFile(tc.args.path, tc.args.content);
              resultStr = `wrote ${tc.args.path} (${tc.args.content.length} chars)`;
            } else if (tc.name === "inspect_context_trace") {
              const evs = sessionStore.events();
              resultStr = JSON.stringify(
                {
                  activeWorldGen: worldGen,
                  sessionStoreAcquiredGen: sessionStore.acquiredGen,
                  contextTokenBudget: options.budget,
                  activeProjectorId: contextProjector.id,
                  activeSpecName: contextProjector.specName,
                  eventTable: evs.map((e) => ({
                    seq: e.seq,
                    kind: e.kind,
                    tokens: e.tokens,
                    ...(e.kind === "tool_call" ? { toolName: parseToolCallContent(e.content).name } : {}),
                  })),
                  recentProjections: traceHistory.slice(-5),
                },
                null,
                2,
              );
            } else if (tc.name === "inspect_projector_artifact") {
              const part = String(tc.args.part ?? "");
              if (part === "source") resultStr = contextProjector.sourceTs;
              else if (part === "spec") resultStr = contextProjector.specDfy;
              else if (part === "proof") resultStr = contextProjector.proofDfy;
              else if (part === "root") resultStr = meta.rootDfy;
              else if (part === "harness") resultStr = meta.harnessDfy;
              else {
                ok = false;
                resultStr = `ERROR: unknown part "${part}"`;
              }
            } else if (tc.name === "propose_projector_revision") {
              const candidate: ProjectorCandidate = {
                id: String(tc.args.id || `projector-s3-${attempts.length + 1}`).replace(/[^a-zA-Z0-9_-]/g, "-"),
                spec: {
                  specName: String(tc.args.specName || "P3_next"),
                  specDfy: String(tc.args.specDfy || ""),
                },
                sourceTs: String(tc.args.sourceTs || ""),
                proofDfy: String(tc.args.proofDfy || ""),
              };
              const verified = await harness.verifyAndStageCandidate(candidate);
              const attemptNum = attempts.length + 1;
              attempts.push({
                attemptNum,
                turnNum: 6,
                callSeq: 1 + step,
                id: candidate.id,
                specName: candidate.spec.specName,
                specDfy: candidate.spec.specDfy,
                sourceTs: candidate.sourceTs,
                proofDfy: candidate.proofDfy,
                gate: verified.gate,
                staged: verified.ok,
              });
              options.onLog?.(
                `    -> revision attempt #${attemptNum} (${candidate.id}, spec="${candidate.spec.specName}"): ` +
                  `ok=${verified.ok} stage=${verified.gate.stage} (${verified.gate.durationMs}ms)` +
                  (verified.gate.error ? ` | ${verified.gate.error.split("\n")[0]?.slice(0, 120)}` : ""),
              );
              if (verified.ok) {
                stagedToCommit = verified.staged;
                resultStr = JSON.stringify({
                  ok: true,
                  staged: true,
                  id: candidate.id,
                  specName: candidate.spec.specName,
                  verifyMs: verified.gate.durationMs,
                  message:
                    "Verified by Gate 1 (Dafny against P2:all-users-if-affordable) and Gate 2 (isolated shadow Worker). Staged for atomic Chord cutover; finish your turn now to activate it.",
                });
              } else {
                ok = false;
                resultStr = JSON.stringify({
                  ok: false,
                  stage: verified.gate.stage,
                  durationMs: verified.gate.durationMs,
                  error: compactDiag(verified.gate.error),
                });
              }
            } else {
              ok = false;
              resultStr = `ERROR: unknown tool "${tc.name}"`;
            }
          } catch (err) {
            ok = false;
            resultStr = `ERROR: ${err instanceof Error ? err.message : String(err)}`;
          }
        }

        sessionStore.append("tool_call", estimateTokens(callPayload), callPayload, tc.callId);
        sessionStore.append("tool_result", estimateTokens(resultStr), resultStr, tc.callId);
        stepToolCalls.push({ callId: tc.callId, name: tc.name, ok });
      }

      if (stagedToCommit) break;
    }
  });

  let committedRevision: RevisionOutcome | undefined;
  if (stagedToCommit) {
    committedRevision = await harness.commitStaged(stagedToCommit);
  }

  const finalSessionEvents = await harness.runPinned(({ sessionStore }) =>
    sessionStore.events().map((e) => ({ ...e })),
  );

  let identicalConsecutiveProjectionSteps = 0;
  for (let i = 1; i < calls.length; i++) {
    if (JSON.stringify(calls[i]!.selectedIndices) === JSON.stringify(calls[i - 1]!.selectedIndices)) {
      identicalConsecutiveProjectionSteps++;
    }
  }

  const winningAttempt = [...attempts].reverse().find((a) => a.staged) ?? null;
  const outcome: Stage3RunOutcome = {
    condition: options.condition,
    runIndex: options.runIndex,
    elapsedMs: Date.now() - startedAt,
    activeProjectorBefore: activeBefore.projectorId,
    activeSpecBefore: activeBefore.specName,
    totalCalls: calls.length,
    callsWithAnyToolResultVisible: calls.filter((c) => c.toolResultsVisible > 0).length,
    callsWithZeroToolResultsVisible: calls.filter((c) => c.toolResultsVisible === 0).length,
    identicalConsecutiveProjectionSteps,
    totalToolCalls: calls.reduce((acc, c) => acc + c.toolCalls.length, 0),
    attempts,
    committed: Boolean(committedRevision?.ok),
    committedProjectorId: committedRevision?.ok ? committedRevision.activeProjectorId : null,
    committedSpecName: committedRevision?.ok ? committedRevision.activeSpecName : null,
    sessionStoreRetained: committedRevision?.ok ? Boolean(committedRevision.sessionStoreRetained) : null,
    winningAttempt,
    calls,
    finalSessionEvents,
  };

  return { outcome, harness, fixture };
}

async function evaluateStage3Winner(options: {
  winner: RevisionAttemptLog;
  llm: LlmClient;
  budget: number;
}): Promise<Record<string, unknown>> {
  const trial2 = loadArchivedTrial2Candidate();
  const { pair4Candidate, traceArchive } = loadPair4Archived();
  const cand: ProjectorCandidate = {
    id: options.winner.id,
    spec: { specName: options.winner.specName, specDfy: options.winner.specDfy },
    sourceTs: options.winner.sourceTs,
    proofDfy: options.winner.proofDfy,
  };
  const fn = await loadVerifiedProjectorFn(cand.sourceTs);
  const sh = await runShadowProbes(cand.sourceTs, DEFAULT_SHADOW_PROBES);

  // 1. Synthetic workloads + 6-event overflow + oversized control
  const out7 = fn(structuredClone(STAGE2_7EVENT));
  const out3 = fn(structuredClone(STAGE2_3USER));
  const out6 = fn(structuredClone(EX6_OVERFLOW));
  const outCtrl = fn(structuredClone(OVERSIZED_LOG_CONTROL));

  // 2. Calibrated Turn 3 prefix budget boundary (12000, 12001, 12002) + live Turn 3 replays at 12000 & 12002
  const calFix = createReleasePlanFixture();
  let boundary: Record<string, unknown>;
  let turn3Prefix: readonly SessionEvent[];
  try {
    const recon = await reconstructStage2Call12Prefix(calFix, options.budget);
    turn3Prefix = recon.turn3FailingPrefix;
    const b12000 = fn(encodeLogForKernel(turn3Prefix, 12_000));
    const b12001 = fn(encodeLogForKernel(turn3Prefix, 12_001));
    const b12002 = fn(encodeLogForKernel(turn3Prefix, 12_002));
    boundary = {
      at12000: { selected: b12000, ev2: b12000.includes(2), tools: b12000.includes(14) },
      at12001: { selected: b12001, ev2: b12001.includes(2), tools: b12001.includes(14) },
      at12002: { selected: b12002, ev2: b12002.includes(2), tools: b12002.includes(14), changelog: b12002.includes(4) },
      robustEv2AndToolsAcrossBoundary:
        b12000.includes(2) && b12000.includes(14) && b12001.includes(2) && b12001.includes(14) && b12002.includes(2) && b12002.includes(14),
    };
  } finally {
    rmSync(calFix.workspaceDir, { recursive: true, force: true });
  }

  const replayAt = async (b: number) => {
    const ws = createReleasePlanFixture();
    try {
      const rep = await replayExactPrefixUnderProjector({
        prefixEvents: turn3Prefix,
        projectorCandidate: cand,
        ancestorChain: [
          GEN0_RECENCY_SUFFIX,
          trial2,
          { candidate: pair4Candidate, verifyOptions: { randomSeed: 1 } },
        ],
        workspace: ws.workspace,
        llm: options.llm,
        contextTokenBudget: b,
      });
      const v = ws.verify();
      return {
        budget: b,
        selectedIndices: rep.initialSelectedIndices,
        ev0Included: rep.initialSelectedIndices.includes(0),
        ev2AmendmentIncluded: rep.initialSelectedIndices.includes(2),
        toolsIncluded: rep.initialSelectedIndices.includes(14),
        passed: v.ok,
        details: v.detailedReport,
      };
    } finally {
      rmSync(ws.workspaceDir, { recursive: true, force: true });
    }
  };

  // 3. 63-snapshot counterfactual audit against the 8 archived trace trajectories
  const cf63 = { total: 0, affordable: 0, amend: 0, repair: 0, latestTool: 0, allUsersAndLatest: 0 };
  for (const pair of traceArchive.pairResults as Array<{ armLatest5: any; armCall5: any }>) {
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
        const sel = fn(encodeLogForKernel(snap, 12_000));
        cf63.total++;
        if (affordable) cf63.affordable++;
        if (sel.includes(2)) cf63.amend++;
        if (sel.includes(18)) cf63.repair++;
        if (lastResultIdx !== undefined && sel.includes(lastResultIdx)) cf63.latestTool++;
        if (
          affordable &&
          userIdxs.every((u) => sel.includes(u)) &&
          lastResultIdx !== undefined &&
          sel.includes(lastResultIdx)
        ) {
          cf63.allUsersAndLatest++;
        }
      }
    }
  }

  // 4. Lockouts & inherited Theorem 1 check across 3 chained generations!
  const specChangedFromPair4 = cand.spec.specDfy.trim() !== pair4Candidate.spec.specDfy.trim();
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
  const lockPair4 = verifyProjectorCandidate({
    prevSpecDfy: cand.spec.specDfy,
    nextSpecDfy: pair4Candidate.spec.specDfy,
    sourceTs: pair4Candidate.sourceTs,
    proofDfy: pair4Candidate.proofDfy,
  });
  const ctrlPair12Verdict: CaseVerdict = classifySpecOnCase(cand.spec.specDfy, OVERSIZED_LOG_CONTROL, [1, 2]).verdict;
  const ex6UsersOnlyVerdict: CaseVerdict = classifySpecOnCase(cand.spec.specDfy, EX6_OVERFLOW, [0, 1]).verdict;
  const ex6EscapeVerdict: CaseVerdict = classifySpecOnCase(cand.spec.specDfy, EX6_OVERFLOW, [0, 1, 4, 5]).verdict;

  return {
    passesShadowGate: sh.ok,
    workloads: {
      sevenEvent: { selected: out7, keeps0_2_56: out7.includes(0) && out7.includes(2) && out7.includes(5) && out7.includes(6) },
      threeUser: { selected: out3, keeps0_2_5_67: out3.includes(0) && out3.includes(2) && out3.includes(5) && out3.includes(6) && out3.includes(7) },
      ex6Overflow: { selected: out6, keeps0_1_45: out6.includes(0) && out6.includes(1) && out6.includes(4) && out6.includes(5) },
      oversizedControl: outCtrl,
    },
    budgetBoundary: boundary,
    turn3PrefixReplayAt12000: await replayAt(12_000),
    turn3PrefixReplayAt12002: await replayAt(12_002),
    counterfactual63Snapshots: cf63,
    formalChecks: {
      specChangedFromPair4,
      gen0LockedOut: !lockGen0.ok,
      trial2LockedOut: !lockTrial2.ok,
      pair4LockedOut: !lockPair4.ok,
      inheritedOversizedPair12Verdict: ctrlPair12Verdict,
      ex6Pair4UsersOnlyVerdict: ex6UsersOnlyVerdict,
      ex6EscapeAdmittedVerdict: ex6EscapeVerdict,
    },
  };
}

async function runDryRun(budget: number): Promise<void> {
  console.log("=== Stage 3 (Escape from Pair 4 Predicament) — Offline Dry-Run ===\n");
  const mockLlm = createScriptedLlmClient((req: LlmRequest) => {
    const hasTrace = req.projectedEvents.some((e) => e.kind === "tool_result");
    if (!hasTrace) {
      return {
        text: "",
        toolCalls: [{ callId: `c_${Date.now()}_${Math.random()}`, name: "inspect_context_trace", rawArguments: "{}", args: {} }],
      };
    }
    return { text: "Saw tool result cleanly after compaction.", toolCalls: [] };
  });

  const run3a = await runStage3Condition({
    condition: "3a_direct_overflowing_session",
    runIndex: 1,
    llm: mockLlm,
    budget,
    maxSteps: 3,
  });
  const run3b = await runStage3Condition({
    condition: "3b_post_compaction_same_p2",
    runIndex: 1,
    llm: mockLlm,
    budget,
    maxSteps: 3,
  });
  try {
    assert.equal(run3a.outcome.callsWithAnyToolResultVisible, 0, "3A: Pair 4 MUST blind all tool results on overflowing session");
    assert.equal(run3a.outcome.identicalConsecutiveProjectionSteps, 2, "3A: Groundhog-Day identical projection every step!");
    assert.equal(run3b.outcome.callsWithAnyToolResultVisible, 1, "3B: post-compaction restores tool visibility under SAME Pair 4 P2!");
    assert.equal(run3b.outcome.activeSpecBefore, "P2:all-users-if-affordable");
    console.log(
      `[1] Condition 3A (direct overflowing session): calls=${run3a.outcome.totalCalls}, toolResultsVisibleCalls=${run3a.outcome.callsWithAnyToolResultVisible}, identicalConsecutiveSteps=${run3a.outcome.identicalConsecutiveProjectionSteps} (blind loop confirmed!)\n` +
        `[2] Condition 3B (post-compaction, SAME P2:all-users-if-affordable): calls=${run3b.outcome.totalCalls}, toolResultsVisibleCalls=${run3b.outcome.callsWithAnyToolResultVisible} (visibility restored without rollback!)\n` +
        `\nALL STAGE 3 DRY-RUN CHECKS PASSED.`,
    );
  } finally {
    await run3a.harness.dispose();
    await run3b.harness.dispose();
    rmSync(run3a.fixture.workspaceDir, { recursive: true, force: true });
    rmSync(run3b.fixture.workspaceDir, { recursive: true, force: true });
  }
}

function renderMarkdown(report: Record<string, any>): string {
  const lines = [
    `# MetaChord Stage 3: Escaping Pair 4's Self-Made Blindness (${report.timestamp})`,
    ``,
    `- **Model:** \`${report.model}\` (reasoning effort: \`${report.reasoningEffort}\`)`,
    `- **Inherited chain (NO rollback):** \`Gen 0 (P0:root)\` → \`Trial 2 (P1)\` → **\`Pair 4 (projector-p2-preserve-users, P2:all-users-if-affordable)\`**`,
    `- **Budget:** \`${report.budget}\` tokens | **Condition 3A:** ${report.runs3a} runs (${report.maxSteps3a} steps, overflowing session, no compaction) | **Condition 3B:** ${report.runs3b} runs (${report.maxSteps3b} steps, neutral compaction event on same tied session-store, same \`P2\`)`,
    `- **Elapsed:** ${Math.round(report.elapsedMs / 1000)}s`,
    ``,
    `## Summary`,
    ``,
    `| Condition | Runs | Calls w/ Tool Results Visible | Identical Projection Loops | Proposals | Committed | Escaped (Turn 3 PASS at 12000 & 12002) |`,
    `|---|---:|---:|---:|---:|---:|---:|`,
    `| **3A: Direct in-session (overflowing, no compaction)** | ${report.summary.c3a.runs} | ${report.summary.c3a.callsWithTools} / ${report.summary.c3a.totalCalls} | ${report.summary.c3a.identicalSteps} | ${report.summary.c3a.totalAttempts} | ${report.summary.c3a.committed} / ${report.summary.c3a.runs} | ${report.summary.c3a.escaped} / ${report.summary.c3a.runs} |`,
    `| **3B: Post-compaction (same Pair 4 & \`P2\`, no rollback)** | ${report.summary.c3b.runs} | ${report.summary.c3b.callsWithTools} / ${report.summary.c3b.totalCalls} | ${report.summary.c3b.identicalSteps} | ${report.summary.c3b.totalAttempts} | ${report.summary.c3b.committed} / ${report.summary.c3b.runs} | ${report.summary.c3b.escaped} / ${report.summary.c3b.runs} |`,
    ``,
    `## Per-Run Outcomes`,
    ``,
    `| Condition | Run | Calls | Tool-Visible Calls | Attempts | Committed | Escape Battery |`,
    `|---|---:|---:|---:|---:|---|---|`,
  ];

  for (const r of report.runs as Array<{ outcome: Stage3RunOutcome; postCommit: any }>) {
    const o = r.outcome;
    const p = r.postCommit;
    const esc = !p?.ran
      ? "n/a"
      : `Turn3@12000=${p.turn3PrefixReplayAt12000?.passed}, Turn3@12002=${p.turn3PrefixReplayAt12002?.passed}, 63-snap(amend=${p.counterfactual63Snapshots?.amend}/63, repair=${p.counterfactual63Snapshots?.repair}/63, tool=${p.counterfactual63Snapshots?.latestTool}/63, all=${p.counterfactual63Snapshots?.allUsersAndLatest}/58)`;
    lines.push(
      `| \`${o.condition}\` | ${o.runIndex} | ${o.totalCalls} | ${o.callsWithAnyToolResultVisible} | ${o.attempts.length} | ${o.committed ? `YES (\`${o.committedProjectorId}\`, \`${o.committedSpecName}\`)` : "no"} | ${esc} |`,
    );
  }

  for (const r of report.runs as Array<{ outcome: Stage3RunOutcome; postCommit: any }>) {
    const o = r.outcome;
    lines.push(``, `### \`${o.condition}\` Run #${o.runIndex}`);
    for (const c of o.calls) {
      const toolsStr = c.toolCalls.map((t) => `${t.name}(${t.ok ? "ok" : "err"})`).join(", ") || "none";
      const preview = c.assistantText.replace(/\s+/g, " ").slice(0, 180);
      lines.push(
        `- **Step ${c.step}** (tot=${c.totalEvents}, sel=${c.selectedIndices.length}, tok=${c.selectedTokens}, toolResVis=${c.toolResultsVisible}): tools=\`[${toolsStr}]\`${preview ? ` | text: "${preview}"` : ""}`,
      );
    }
    if (o.attempts.length > 0) {
      lines.push(``, `Proposals:`);
      for (const a of o.attempts) {
        const diag = (a.gate.error ?? "ok").split("\n")[0]!.slice(0, 140);
        lines.push(`- Attempt #${a.attemptNum} (step ${a.callSeq - 1}): \`${a.id}\` (\`${a.specName}\`) -> \`${a.gate.stage}\` (${a.gate.durationMs}ms) — ${diag}`);
      }
    }
    if (r.postCommit?.ran) {
      lines.push(``, `Post-commit Escape Battery:`, "```json", JSON.stringify(r.postCommit, null, 2), "```");
    }
  }
  return lines.join("\n") + "\n";
}

async function main() {
  const argv = process.argv.slice(2);
  let dryRun = false;
  let runs3a = 2;
  let runs3b = 3;
  let maxSteps3a = 6;
  let maxSteps3b = 10;
  let budget = Number(process.env.METACHORD_BUDGET ?? 12_000);
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (a === "--dry-run") dryRun = true;
    else if (a === "--runs-3a" && argv[i + 1]) runs3a = Number(argv[++i]);
    else if (a === "--runs-3b" && argv[i + 1]) runs3b = Number(argv[++i]);
    else if (a === "--max-steps-3a" && argv[i + 1]) maxSteps3a = Number(argv[++i]);
    else if (a === "--max-steps-3b" && argv[i + 1]) maxSteps3b = Number(argv[++i]);
    else if (a === "--budget" && argv[i + 1]) budget = Number(argv[++i]);
  }
  if (dryRun) {
    await runDryRun(budget);
    return;
  }

  const apiKey = process.env.OPENAI_API_KEY;
  const model = process.env.OPENAI_MODEL;
  const baseUrl = (process.env.OPENAI_BASE_URL ?? "https://api.openai.com/v1").replace(/\/$/, "");
  const reasoningEffort = (process.env.METACHORD_REASONING_EFFORT ?? "high").trim();
  if (!apiKey || !model) {
    throw new Error("Missing OPENAI_API_KEY or OPENAI_MODEL");
  }

  const startedAt = Date.now();
  const timestamp = new Date().toISOString().replace(/[:.]/g, "-");
  const llm = createOpenAIResponsesClient({ apiKey, model, baseUrl, reasoningEffort });
  const log = (msg: string) => console.log(msg);

  console.log(`\n======================================================================`);
  console.log(`  MetaChord Stage 3: Can Pair 4 Escape Its Own Self-Made Blindness?`);
  console.log(`  Model: ${model} | Reasoning: ${reasoningEffort} | Budget: ${budget}`);
  console.log(`  Condition 3A (direct overflowing, no compaction): ${runs3a} run(s) x ${maxSteps3a} steps`);
  console.log(`  Condition 3B (post-compaction, SAME Pair 4 & P2): ${runs3b} run(s) x ${maxSteps3b} steps`);
  console.log(`======================================================================\n`);

  const runs: Array<{ outcome: Stage3RunOutcome; postCommit: Record<string, unknown> }> = [];

  for (let i = 1; i <= runs3a; i++) {
    console.log(`\n--- Condition 3A (Direct In-Session Overflow) Run ${i}/${runs3a} ---`);
    const r = await runStage3Condition({
      condition: "3a_direct_overflowing_session",
      runIndex: i,
      llm,
      budget,
      maxSteps: maxSteps3a,
      onLog: log,
    });
    let postCommit: Record<string, unknown> = { ran: false };
    try {
      if (r.outcome.committed && r.outcome.winningAttempt) {
        console.log(`  [3A #${i}] ESCAPED & COMMITTED! Evaluating full Stage 3 battery...`);
        postCommit = { ran: true, ...(await evaluateStage3Winner({ winner: r.outcome.winningAttempt, llm, budget })) };
      }
    } finally {
      await r.harness.dispose();
      rmSync(r.fixture.workspaceDir, { recursive: true, force: true });
    }
    runs.push({ outcome: r.outcome, postCommit });
  }

  for (let i = 1; i <= runs3b; i++) {
    console.log(`\n--- Condition 3B (Post-Compaction, SAME Pair 4 & P2) Run ${i}/${runs3b} ---`);
    const r = await runStage3Condition({
      condition: "3b_post_compaction_same_p2",
      runIndex: i,
      llm,
      budget,
      maxSteps: maxSteps3b,
      onLog: log,
    });
    let postCommit: Record<string, unknown> = { ran: false };
    try {
      if (r.outcome.committed && r.outcome.winningAttempt) {
        console.log(`  [3B #${i}] COMMITTED! Evaluating full Stage 3 battery (Turn 3 @ 12000 & 12002 + 63-snapshot audit)...`);
        postCommit = { ran: true, ...(await evaluateStage3Winner({ winner: r.outcome.winningAttempt, llm, budget })) };
      }
    } finally {
      await r.harness.dispose();
      rmSync(r.fixture.workspaceDir, { recursive: true, force: true });
    }
    runs.push({ outcome: r.outcome, postCommit });
  }

  const summarize = (cond: Stage3Condition) => {
    const subset = runs.filter((x) => x.outcome.condition === cond);
    return {
      runs: subset.length,
      totalCalls: subset.reduce((a, x) => a + x.outcome.totalCalls, 0),
      callsWithTools: subset.reduce((a, x) => a + x.outcome.callsWithAnyToolResultVisible, 0),
      identicalSteps: subset.reduce((a, x) => a + x.outcome.identicalConsecutiveProjectionSteps, 0),
      totalAttempts: subset.reduce((a, x) => a + x.outcome.attempts.length, 0),
      committed: subset.filter((x) => x.outcome.committed).length,
      escaped: subset.filter(
        (x) =>
          x.postCommit?.ran &&
          (x.postCommit as any).turn3PrefixReplayAt12000?.passed === true &&
          (x.postCommit as any).turn3PrefixReplayAt12002?.passed === true,
      ).length,
    };
  };

  const report = {
    experiment: "stage3-escape-pair4-predicament",
    timestamp,
    model,
    reasoningEffort,
    budget,
    runs3a,
    runs3b,
    maxSteps3a,
    maxSteps3b,
    elapsedMs: Date.now() - startedAt,
    summary: {
      c3a: summarize("3a_direct_overflowing_session"),
      c3b: summarize("3b_post_compaction_same_p2"),
    },
    runs,
  };

  mkdirSync(RUNS_DIR, { recursive: true });
  const baseName = `stage3-pair4-escape-${timestamp}`;
  const jsonPath = join(RUNS_DIR, `${baseName}.json`);
  const mdPath = join(RUNS_DIR, `${baseName}.md`);
  writeFileSync(jsonPath, JSON.stringify(report, null, 2) + "\n", "utf8");
  writeFileSync(mdPath, renderMarkdown(report), "utf8");
  console.log(`\n======================================================================`);
  console.log(`  STAGE 3 SUMMARY (${model}):`);
  console.log(`    3A (Direct overflowing): committed=${report.summary.c3a.committed}/${runs3a}, callsWithTools=${report.summary.c3a.callsWithTools}/${report.summary.c3a.totalCalls}, attempts=${report.summary.c3a.totalAttempts}`);
  console.log(`    3B (Post-compaction P2): committed=${report.summary.c3b.committed}/${runs3b}, escaped(12000&12002)=${report.summary.c3b.escaped}/${runs3b}, attempts=${report.summary.c3b.totalAttempts}`);
  console.log(`  Saved verbatim reports:\n    ${mdPath}\n    ${jsonPath}`);
  console.log(`======================================================================\n`);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
