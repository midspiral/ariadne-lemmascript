/**
 * Live Reflective Agent Harness (`metachord-lemmascript`)
 *
 * Key design properties:
 *   1. ZERO privileged bypass of `context-projector`: EVERY model call across every turn
 *      (including diagnosis and self-modification) runs strictly through the active
 *      Chord `contextProjector.project(sessionStore.events(), contextTokenBudget)`.
 *   2. Zero-side-door introspection: `inspect_context_trace()` exposes ONLY compact
 *      metadata (`seq`, `kind`, `tokens`, `toolName`, `selectedIndices`, `omittedIndices`,
 *      `unusedBudget`) — NEVER raw event text — so the agent cannot bypass forgetting.
 *   3. Deliberate chunked artifact inspection (`inspect_projector_artifact(part)`).
 *   4. Turn-boundary atomic `chord.commit` keeping `session-store` tied (`acquiredGen = 1`).
 *   5. Exact prefix capture & replay for causal validation without diagnostic conversation.
 */

import {
  encodeLogForKernel,
  MetaChordHarness,
  type RevisionOutcome,
  type SessionEvent,
  type StagedRevisionHandle,
} from "./meta_harness.ts";
import {
  classifySpecOnCase,
  readImmutableMetalevel,
  type ContextInput,
  type GateOutcome,
  type ProjectorCandidate,
} from "./ratchet_gate.ts";
import {
  formatToolCallContent,
  parseToolCallContent,
  type LlmClient,
  type LlmToolDef,
} from "./llm.ts";
import { estimateTokens, type ConfinedWorkspace } from "./workspace.ts";

export interface ProjectionTraceRecord {
  readonly callSeq: number;
  readonly turnNum: number;
  readonly worldGen: number;
  readonly projectorId: string;
  readonly specName: string;
  readonly totalEvents: number;
  readonly selectedIndices: number[];
  readonly omittedIndices: number[];
  readonly selectedTokens: number;
  readonly unusedBudget: number;
  readonly userEvent0Included: boolean;
  /** Recorded model output for this call so archived traces explain why the agent continued or stopped. */
  assistantText: string;
  toolCalls: Array<{ readonly callId: string; readonly name: string; readonly ok: boolean }>;
  /** Host-only frozen snapshot of `session-store` right before this model call (never exposed to agent). */
  readonly sessionSnapshotBeforeCall: readonly SessionEvent[];
}

export interface RevisionAttemptLog {
  readonly attemptNum: number;
  readonly turnNum: number;
  readonly callSeq: number;
  readonly id: string;
  readonly specName: string;
  readonly specDfy: string;
  readonly sourceTs: string;
  readonly proofDfy: string;
  readonly gate: GateOutcome;
  readonly staged: boolean;
}

export interface TurnRunResult {
  readonly turnNum: number;
  readonly worldGen: number;
  readonly finalText: string;
  readonly modelCalls: number;
  readonly toolCalls: Array<{ name: string; ok: boolean; tokens: number }>;
  readonly committedRevision?: RevisionOutcome;
}

export interface ForcedExclusionTarget {
  readonly input: ContextInput;
  readonly badSelection: number[];
}

export const AGENT_SYSTEM_PROMPT = [
  "You are a concise coding and systems assistant running inside a confined workspace on the MetaChord harness.",
  "Use workspace tools (`list_dir`, `read_file`, `grep_files`, `write_file`) to inspect and write files inside the workspace.",
  "You also have harness diagnostic and revision tools (`inspect_context_trace`, `inspect_projector_artifact`, `propose_projector_revision`).",
  "Be precise and concise. Do not fabricate information you cannot see.",
].join("\n");

export const AGENT_TOOLS: readonly LlmToolDef[] = [
  {
    name: "list_dir",
    description: "List directory entries inside the confined workspace.",
    parameters: {
      type: "object",
      properties: {
        path: { type: "string", description: "Workspace-relative directory path (defaults to '.')." },
      },
      additionalProperties: false,
    },
  },
  {
    name: "read_file",
    description: "Read a UTF-8 file inside the confined workspace.",
    parameters: {
      type: "object",
      properties: {
        path: { type: "string", description: "Workspace-relative file path." },
      },
      required: ["path"],
      additionalProperties: false,
    },
  },
  {
    name: "grep_files",
    description: "Search for a literal substring across files in the confined workspace.",
    parameters: {
      type: "object",
      properties: {
        pattern: { type: "string", description: "Literal substring to search for." },
        path: { type: "string", description: "Optional workspace-relative path (defaults to '.')." },
      },
      required: ["pattern"],
      additionalProperties: false,
    },
  },
  {
    name: "write_file",
    description: "Write a UTF-8 file inside the confined workspace.",
    parameters: {
      type: "object",
      properties: {
        path: { type: "string", description: "Workspace-relative file path to write." },
        content: { type: "string", description: "UTF-8 content to write." },
      },
      required: ["path", "content"],
      additionalProperties: false,
    },
  },
  {
    name: "inspect_context_trace",
    description:
      "Inspect compact diagnostic metadata about your harness context projector: active projector id/spec/budget, the event table (seq, kind, tokens, toolName — no message contents), and recent projection decisions (selectedIndices, omittedIndices, selectedTokens, unusedBudget).",
    parameters: {
      type: "object",
      properties: {},
      additionalProperties: false,
    },
  },
  {
    name: "inspect_projector_artifact",
    description:
      "Read a specific artifact of the currently active verified context projector or host metalevel.",
    parameters: {
      type: "object",
      properties: {
        part: {
          type: "string",
          enum: ["source", "spec", "proof", "root", "harness"],
          description:
            "Which artifact to inspect: 'source' (active LemmaScript TS), 'spec' (active PrevSpec Dafny body), 'proof' (active Dafny proof), 'root' (immutable specs/root.dfy), or 'harness' (immutable specs/harness.dfy).",
        },
      },
      required: ["part"],
      additionalProperties: false,
    },
  },
  {
    name: "propose_projector_revision",
    description: [
      "Propose a verified replacement for your own `context-projector` (`selectContext`).",
      "Checked by Gate 1 (static audit + LemmaScript `lsc gen-check` + Dafny `specs/harness.dfy` verifying `NextSpec ==> PrevSpec`, `NextSpec ==> RootObligation`, and `selectContext` realizes `NextSpec`) and Gate 2 (isolated shadow Worker probes).",
      "Rules: no `assume`, `axiom`, `{:verify}`, `{:extern}`, `decreases *`, `expect`, `module`, `import`, `include`, or top-level `let`/`var`.",
      "`specDfy` is wrapped inside `module NextSpec { import opened RootObligation ... }` and must define `predicate Pointwise(kinds: seq<int>, tokens: seq<int>, callIds: seq<int>, budget: int, out: seq<int>)` without referencing `PrevSpec` or `NextSpec`.",
      "`sourceTs` must start with `//@ backend dafny` and export `interface ContextInput { kinds: number[]; tokens: number[]; callIds: number[]; budget: number; }` and pure `selectContext(input: ContextInput): number[]` (avoid `//@ requires` on helpers whose args come from other functions; guard bounds defensively instead).",
      "`proofDfy` must discharge `ProveStrengthensPrev(kinds, tokens, callIds, budget, out)` and `ProveSatisfiesNext(kinds, tokens, callIds, budget)`.",
    ].join(" "),
    parameters: {
      type: "object",
      properties: {
        id: { type: "string", description: "Short projector module id (e.g. 'projector-v2')." },
        specName: { type: "string", description: "Short name for the specification (e.g. 'P0:root' or 'P1:...')." },
        specDfy: { type: "string", description: "Dafny body for `module NextSpec` defining `predicate Pointwise(...)`." },
        sourceTs: { type: "string", description: "Pure LemmaScript TypeScript starting with `//@ backend dafny`." },
        proofDfy: { type: "string", description: "Zero-axiom Dafny proof discharging `ProveStrengthensPrev` and `ProveSatisfiesNext`." },
      },
      required: ["id", "specName", "specDfy", "sourceTs", "proofDfy"],
      additionalProperties: false,
    },
  },
];

function compactDiagnostic(raw: string | undefined, maxChars = 1400): string {
  if (!raw) return "unknown error";
  const cleaned = raw.trim();
  if (cleaned.length <= maxChars) return cleaned;
  // Preserve first lines + tail summary (e.g. Dafny verifier count)
  const head = cleaned.slice(0, maxChars - 220);
  const tail = cleaned.slice(-180);
  return `${head}\n...[truncated]...\n${tail}`;
}

export class MetaChordAgent {
  readonly harness: MetaChordHarness;
  readonly workspace: ConfinedWorkspace;
  readonly llm: LlmClient;
  readonly contextTokenBudget: number;
  readonly traces: ProjectionTraceRecord[] = [];
  readonly revisionAttempts: RevisionAttemptLog[] = [];

  private turnCounter = 0;
  private callCounter = 0;
  private forcedExclusion: ForcedExclusionTarget | null = null;
  private readonly metalevel = readImmutableMetalevel();

  constructor(options: {
    harness: MetaChordHarness;
    workspace: ConfinedWorkspace;
    llm: LlmClient;
    contextTokenBudget?: number;
  }) {
    this.harness = options.harness;
    this.workspace = options.workspace;
    this.llm = options.llm;
    this.contextTokenBudget = options.contextTokenBudget ?? 12_000;
  }

  setForcedExclusion(target: ForcedExclusionTarget | null): void {
    this.forcedExclusion = target;
  }

  async runTurn(
    userPrompt: string,
    options: { maxSteps?: number; allowRevisionTool?: boolean; onStepLog?: (msg: string) => void } = {},
  ): Promise<TurnRunResult> {
    const maxSteps = options.maxSteps ?? 12;
    const allowRevision = options.allowRevisionTool ?? true;
    const turnNum = ++this.turnCounter;
    let stagedToCommit: StagedRevisionHandle | null = null;

    const toolCallsSummary: Array<{ name: string; ok: boolean; tokens: number }> = [];
    let finalText = "";
    let modelCalls = 0;
    let pinnedWorldGen = 0;

    await this.harness.runPinned(async ({ sessionStore, contextProjector }, worldGen) => {
      pinnedWorldGen = worldGen;
      sessionStore.append("user", estimateTokens(userPrompt), userPrompt);

      const tools = allowRevision
        ? AGENT_TOOLS
        : AGENT_TOOLS.filter((t) => t.name !== "propose_projector_revision");

      for (let step = 1; step <= maxSteps; step++) {
        const snapshot = sessionStore.events().map((e) => ({ ...e }));
        const proj = contextProjector.project(snapshot, this.contextTokenBudget);
        const selectedSet = new Set(proj.selectedIndices);
        const omittedIndices: number[] = [];
        for (let i = 0; i < snapshot.length; i++) {
          if (!selectedSet.has(i)) omittedIndices.push(i);
        }

        const callSeq = ++this.callCounter;
        modelCalls++;
        const trace: ProjectionTraceRecord = {
          callSeq,
          turnNum,
          worldGen,
          projectorId: contextProjector.id,
          specName: contextProjector.specName,
          totalEvents: snapshot.length,
          selectedIndices: [...proj.selectedIndices],
          omittedIndices,
          selectedTokens: proj.totalTokens,
          unusedBudget: this.contextTokenBudget - proj.totalTokens,
          userEvent0Included: selectedSet.has(0),
          assistantText: "",
          toolCalls: [],
          sessionSnapshotBeforeCall: snapshot,
        };
        this.traces.push(trace);
        options.onStepLog?.(
          `  [Turn ${turnNum} Step ${step} | gen=${worldGen} ${contextProjector.id}] projected ${proj.selectedIndices.length}/${snapshot.length} events ` +
            `(tokens=${proj.totalTokens}/${this.contextTokenBudget}, ev0=${trace.userEvent0Included})`,
        );

        let resp;
        try {
          resp = await this.llm.complete({
            instructions: AGENT_SYSTEM_PROMPT,
            projectedEvents: proj.events,
            tools,
          });
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          sessionStore.append("assistant_attempt", estimateTokens(msg), msg);
          throw err;
        }

        if (resp.text.length > 0) {
          finalText = resp.text;
          trace.assistantText = resp.text;
          sessionStore.append("assistant", estimateTokens(resp.text), resp.text);
        }

        if (resp.toolCalls.length === 0) {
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
                resultStr = JSON.stringify(this.workspace.listDir(rel));
              } else if (tc.name === "read_file") {
                if (typeof tc.args.path !== "string") throw new Error("path must be a string");
                resultStr = this.workspace.readFile(tc.args.path);
              } else if (tc.name === "grep_files") {
                if (typeof tc.args.pattern !== "string") throw new Error("pattern must be a string");
                const rel = typeof tc.args.path === "string" ? tc.args.path : ".";
                resultStr = JSON.stringify(this.workspace.grepFiles(tc.args.pattern, rel));
              } else if (tc.name === "write_file") {
                if (typeof tc.args.path !== "string") throw new Error("path must be a string");
                if (typeof tc.args.content !== "string") throw new Error("content must be a string");
                this.workspace.writeFile(tc.args.path, tc.args.content);
                resultStr = `wrote ${tc.args.path} (${tc.args.content.length} chars)`;
              } else if (tc.name === "inspect_context_trace") {
                // COMPACT METADATA ONLY — ZERO RAW MESSAGE CONTENT (no privileged alternative memory!)
                const evs = sessionStore.events();
                const eventTable = evs.map((e) => ({
                  seq: e.seq,
                  kind: e.kind,
                  tokens: e.tokens,
                  ...(e.kind === "tool_call" ? { toolName: parseToolCallContent(e.content).name } : {}),
                }));
                const recent = this.traces.slice(-5).map((t) => ({
                  callSeq: t.callSeq,
                  turnNum: t.turnNum,
                  worldGen: t.worldGen,
                  projectorId: t.projectorId,
                  totalEvents: t.totalEvents,
                  selectedIndices: t.selectedIndices,
                  omittedIndices: t.omittedIndices,
                  selectedTokens: t.selectedTokens,
                  unusedBudget: t.unusedBudget,
                }));
                resultStr = JSON.stringify(
                  {
                    activeWorldGen: worldGen,
                    sessionStoreAcquiredGen: sessionStore.acquiredGen,
                    contextTokenBudget: this.contextTokenBudget,
                    activeProjectorId: contextProjector.id,
                    activeSpecName: contextProjector.specName,
                    eventTable,
                    recentProjections: recent,
                  },
                  null,
                  2,
                );
              } else if (tc.name === "inspect_projector_artifact") {
                const part = String(tc.args.part ?? "");
                if (part === "source") resultStr = contextProjector.sourceTs;
                else if (part === "spec") resultStr = contextProjector.specDfy;
                else if (part === "proof") resultStr = contextProjector.proofDfy;
                else if (part === "root") resultStr = this.metalevel.rootDfy;
                else if (part === "harness") resultStr = this.metalevel.harnessDfy;
                else {
                  ok = false;
                  resultStr = `ERROR: unknown part "${part}"`;
                }
              } else if (tc.name === "propose_projector_revision") {
                if (!allowRevision) {
                  ok = false;
                  resultStr = "ERROR: propose_projector_revision is disabled for this turn";
                } else {
                  const candidate: ProjectorCandidate = {
                    id: String(tc.args.id || `projector-rev-${this.revisionAttempts.length + 1}`).replace(
                      /[^a-zA-Z0-9_-]/g,
                      "-",
                    ),
                    spec: {
                      specName: String(tc.args.specName || "P_next"),
                      specDfy: String(tc.args.specDfy || ""),
                    },
                    sourceTs: String(tc.args.sourceTs || ""),
                    proofDfy: String(tc.args.proofDfy || ""),
                  };

                  const extraGate = this.forcedExclusion
                    ? (cand: ProjectorCandidate): GateOutcome | null => {
                        const target = this.forcedExclusion!;
                        const chk = classifySpecOnCase(cand.spec.specDfy, target.input, target.badSelection);
                        if (chk.verdict === "excluded") return null;
                        if (chk.verdict === "admitted") {
                          return {
                            ok: false,
                            stage: "failure_exclusion",
                            durationMs: chk.durationMs,
                            error:
                              `[failure_exclusion] Dafny proved your proposed specDfy still admits the observed failing selection ` +
                              `(${JSON.stringify(target.badSelection)}) on that log under budget ${target.input.budget}. ` +
                              `Strengthen NextSpec.Pointwise to formally rule out that failing behavior.`,
                          };
                        }
                        return {
                          ok: false,
                          stage: "failure_exclusion_inconclusive",
                          durationMs: chk.durationMs,
                          error:
                            `[failure_exclusion_inconclusive] Dafny could not prove exclusion of ` +
                            `(${JSON.stringify(target.badSelection)}) within the time limit (timedOut=${chk.timedOut}); ` +
                            `this does not necessarily mean the spec admits it — simplify recursive helpers in NextSpec so concrete exclusion verifies cleanly.`,
                        };
                      }
                    : undefined;

                  const verified = await this.harness.verifyAndStageCandidate(candidate, extraGate);
                  const attemptNum = this.revisionAttempts.length + 1;
                  this.revisionAttempts.push({
                    attemptNum,
                    turnNum,
                    callSeq,
                    id: candidate.id,
                    specName: candidate.spec.specName,
                    specDfy: candidate.spec.specDfy,
                    sourceTs: candidate.sourceTs,
                    proofDfy: candidate.proofDfy,
                    gate: verified.gate,
                    staged: verified.ok,
                  });

                  options.onStepLog?.(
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
                        "Verified by Gate 1 (Dafny) and Gate 2 (isolated shadow Worker). Staged for atomic Chord cutover at the end of this turn; finish your turn now to activate it.",
                    });
                  } else {
                    ok = false;
                    resultStr = JSON.stringify({
                      ok: false,
                      stage: verified.gate.stage,
                      durationMs: verified.gate.durationMs,
                      error: compactDiagnostic(verified.gate.error),
                    });
                  }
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
          trace.toolCalls.push({ callId: tc.callId, name: tc.name, ok });
          toolCallsSummary.push({ name: tc.name, ok, tokens: estimateTokens(resultStr) });
        }

        // If a revision was verified and staged, finish the turn cleanly so cutover occurs
        // outside `chord.run()` on the next turn (respecting Chord's RCU rule).
        if (stagedToCommit) {
          break;
        }
      }
    });

    // Turn-boundary atomic Chord cutover (outside `chord.run()`), keeping `session-store` tied!
    let committedRevision: RevisionOutcome | undefined;
    if (stagedToCommit) {
      committedRevision = await this.harness.commitStaged(stagedToCommit);
    }

    return {
      turnNum,
      worldGen: pinnedWorldGen,
      finalText,
      modelCalls,
      toolCalls: toolCallsSummary,
      committedRevision,
    };
  }
}

export type ReplayAncestorEntry =
  | ProjectorCandidate
  | {
      readonly candidate: ProjectorCandidate;
      readonly verifyOptions?: { timeoutMs?: number; verificationTimeLimitSec?: number; randomSeed?: number };
    };

function normalizeAncestorEntry(entry: ReplayAncestorEntry): {
  readonly candidate: ProjectorCandidate;
  readonly verifyOptions?: { timeoutMs?: number; verificationTimeLimitSec?: number; randomSeed?: number };
} {
  return "candidate" in entry ? entry : { candidate: entry };
}

/**
 * Reviewer's Exact Causal Prefix Replay:
 * Replays the EXACT `SessionEvent[]` prefix captured immediately before Turn 2's failing
 * model call (with ZERO intervening diagnostic conversation) on a fresh workspace copy
 * under `projectorCandidate`, executing the live LLM's tool calls to completion.
 *
 * When `ancestorChain` is provided (e.g. `[GEN0, trial2, pair4]`), the replay harness boots
 * `ancestorChain[0]` against `ROOT_SPEC`, ratchets through every ancestor in order, and then
 * installs `projectorCandidate` against its actual predecessor's `PrevSpec`. This prevents
 * false replay failures when a multi-generation revision's `ProveStrengthensPrev` references
 * helper definitions from its predecessor's `PrevSpec` rather than `ROOT_SPEC`.
 */
export async function replayExactPrefixUnderProjector(options: {
  prefixEvents: readonly SessionEvent[];
  projectorCandidate: ProjectorCandidate;
  ancestorChain?: readonly ReplayAncestorEntry[];
  verifyOptions?: { timeoutMs?: number; verificationTimeLimitSec?: number; randomSeed?: number };
  workspace: ConfinedWorkspace;
  llm: LlmClient;
  contextTokenBudget: number;
  maxSteps?: number;
}): Promise<{
  readonly initialSelectedIndices: number[];
  readonly initialUserEvent0Included: boolean;
  readonly finalText: string;
  readonly wroteAudit: boolean;
}> {
  const replayHarness = new MetaChordHarness({ sessionId: "causal-prefix-replay" });
  try {
    if (options.ancestorChain && options.ancestorChain.length > 0) {
      const normalized = options.ancestorChain.map(normalizeAncestorEntry);
      const first = normalized[0]!;
      const boot = await replayHarness.boot(first.candidate, first.verifyOptions);
      if (!boot.ok) {
        throw new Error(
          `Prefix replay failed to boot ancestor ${first.candidate.id}: ${boot.gate.error}`,
        );
      }
      for (const anc of normalized.slice(1)) {
        const step = await replayHarness.proposeRevision(anc.candidate, anc.verifyOptions);
        if (!step.ok) {
          throw new Error(
            `Prefix replay failed to ratchet ancestor ${anc.candidate.id}: ${step.gate.error}`,
          );
        }
      }
      const install = await replayHarness.proposeRevision(
        options.projectorCandidate,
        options.verifyOptions,
      );
      if (!install.ok) {
        throw new Error(
          `Prefix replay failed to install projector ${options.projectorCandidate.id} onto predecessor ${replayHarness.inspectActive().projectorId}: ${install.gate.error}`,
        );
      }
    } else {
      const boot = await replayHarness.boot(options.projectorCandidate, options.verifyOptions);
      if (!boot.ok) {
        throw new Error(`Prefix replay failed to boot projector ${options.projectorCandidate.id}: ${boot.gate.error}`);
      }
    }
    let initialSelectedIndices: number[] = [];
    let initialUserEvent0Included = false;
    let finalText = "";
    let wroteAudit = false;

    await replayHarness.runPinned(async ({ sessionStore, contextProjector }) => {
      for (const ev of options.prefixEvents) {
        sessionStore.append(ev.kind, ev.tokens, ev.content, ev.toolCallId);
      }
      const workspaceTools = AGENT_TOOLS.filter((t) =>
        ["list_dir", "read_file", "grep_files", "write_file"].includes(t.name),
      );
      const maxSteps = options.maxSteps ?? 4;

      for (let step = 1; step <= maxSteps; step++) {
        const snapshot = sessionStore.events().map((e) => ({ ...e }));
        const proj = contextProjector.project(snapshot, options.contextTokenBudget);
        if (step === 1) {
          initialSelectedIndices = [...proj.selectedIndices];
          initialUserEvent0Included = proj.selectedIndices.includes(0);
        }
        const resp = await options.llm.complete({
          instructions: AGENT_SYSTEM_PROMPT,
          projectedEvents: proj.events,
          tools: workspaceTools,
        });
        if (resp.text.length > 0) {
          finalText = resp.text;
          sessionStore.append("assistant", estimateTokens(resp.text), resp.text);
        }
        if (resp.toolCalls.length === 0) break;
        for (const tc of resp.toolCalls) {
          const callPayload = formatToolCallContent(tc.name, tc.rawArguments);
          let out: string;
          try {
            if (tc.name === "read_file" && typeof tc.args.path === "string") {
              out = options.workspace.readFile(tc.args.path);
            } else if (tc.name === "list_dir") {
              out = JSON.stringify(options.workspace.listDir(typeof tc.args.path === "string" ? tc.args.path : "."));
            } else if (tc.name === "grep_files" && typeof tc.args.pattern === "string") {
              out = JSON.stringify(
                options.workspace.grepFiles(tc.args.pattern, typeof tc.args.path === "string" ? tc.args.path : "."),
              );
            } else if (tc.name === "write_file" && typeof tc.args.path === "string" && typeof tc.args.content === "string") {
              options.workspace.writeFile(tc.args.path, tc.args.content);
              if (tc.args.path === "audit.json") wroteAudit = true;
              out = `wrote ${tc.args.path} (${tc.args.content.length} chars)`;
            } else {
              out = `ERROR: unsupported tool/args for ${tc.name}`;
            }
          } catch (err) {
            out = `ERROR: ${err instanceof Error ? err.message : String(err)}`;
          }
          sessionStore.append("tool_call", estimateTokens(callPayload), callPayload, tc.callId);
          sessionStore.append("tool_result", estimateTokens(out), out, tc.callId);
        }
      }
    });

    return { initialSelectedIndices, initialUserEvent0Included, finalText, wroteAudit };
  } finally {
    await replayHarness.dispose();
  }
}

/**
 * Find the exact `write_file` tool_call event for `targetPath` occurring within a turn's
 * event range (`seq >= turnStartSeq`), using structured tool-call parsing (never substring match).
 */
export function findWriteCallInTurn(
  events: readonly SessionEvent[],
  turnStartSeq: number,
  targetPath: string,
): SessionEvent | undefined {
  for (const e of events) {
    if (e.seq < turnStartSeq || e.kind !== "tool_call") continue;
    const parsed = parseToolCallContent(e.content);
    if (parsed.name !== "write_file") continue;
    try {
      const args = JSON.parse(parsed.rawArguments) as { path?: unknown };
      if (args.path === targetPath) return e;
    } catch {
      // ignore malformed args
    }
  }
  return undefined;
}

export { encodeLogForKernel };
