/**
 * Minimal Single-Control-Plane Reflective Harness (`metachord-lemmascript` Feasibility Prototype)
 *
 * Architectural thesis tested here:
 *   - ONE generation & RCU runtime (`chord-lemmascript`) — NOT `Chord` + `Theseus Vessel` combined.
 *   - `session-store` stays **tied** across all infrastructure revisions and rollbacks (Chord `diffWorlds`),
 *     so upgrading `context-projector` immediately recovers previously truncated events from the live log.
 *   - Theseus's metalevel mechanisms are selectively transplanted as a small host control layer:
 *       1. Ratcheting formal `preBootGate` (`NextSpec ==> PrevSpec ==> RootObligation` + realizability),
 *       2. Isolated `env: {}` Worker `shadowGate` with timeout,
 *       3. Host-only unbrickable `rollback()` stack anchored at Gen 0 restoring BOTH code AND active spec.
 */

import { Chord, defineModule, type CommitResult, type ModuleDef } from "chord-lemmascript";

import {
  KIND_ASSISTANT,
  KIND_ATTEMPT,
  KIND_COMPACTION,
  KIND_TOOL_CALL,
  KIND_TOOL_RESULT,
  KIND_USER,
  loadVerifiedProjectorFn,
  ROOT_SPEC,
  runShadowProbes,
  sha256,
  verifyProjectorCandidate,
  type ContextInput,
  type GateOutcome,
  type ProjectorCandidate,
  type ShadowProbe,
} from "./ratchet_gate.ts";

export type EventKindName =
  | "user"
  | "assistant"
  | "assistant_attempt"
  | "tool_call"
  | "tool_result"
  | "compaction";

export interface SessionEvent {
  readonly seq: number;
  readonly kind: EventKindName;
  readonly tokens: number;
  readonly content: string;
  readonly toolCallId?: string;
}

export interface SessionStoreService {
  readonly sessionId: string;
  readonly acquiredGen: number;
  events(): readonly SessionEvent[];
  append(kind: EventKindName, tokens: number, content: string, toolCallId?: string): SessionEvent;
}

export interface ContextProjectorService {
  readonly id: string;
  readonly specName: string;
  readonly specDfy: string;
  readonly sourceTs: string;
  readonly proofDfy: string;
  readonly sourceHash: string;
  readonly specHash: string;
  readonly acquiredGen: number;
  project(events: readonly SessionEvent[], budget: number): {
    readonly selectedIndices: number[];
    readonly events: SessionEvent[];
    readonly totalTokens: number;
  };
}

export interface MetaServices {
  sessionStore: SessionStoreService;
  contextProjector: ContextProjectorService;
}

interface VerifiedGeneration {
  readonly rev: number;
  readonly worldGen: number;
  readonly candidate: ProjectorCandidate;
  readonly fn: (input: ContextInput) => number[];
}

export interface RevisionOutcome {
  readonly ok: boolean;
  readonly gate: GateOutcome;
  readonly commit?: CommitResult;
  readonly activeSpecName: string;
  readonly activeProjectorId: string;
  readonly sessionStoreRetained?: boolean;
}

const KIND_TO_INT: Record<EventKindName, number> = {
  user: KIND_USER,
  assistant: KIND_ASSISTANT,
  assistant_attempt: KIND_ATTEMPT,
  tool_call: KIND_TOOL_CALL,
  tool_result: KIND_TOOL_RESULT,
  compaction: KIND_COMPACTION,
};

export function encodeLogForKernel(events: readonly SessionEvent[], budget: number): ContextInput {
  const callIdMap = new Map<string, number>();
  let nextId = 1;
  const kinds: number[] = [];
  const tokens: number[] = [];
  const callIds: number[] = [];
  for (const ev of events) {
    kinds.push(KIND_TO_INT[ev.kind]);
    tokens.push(ev.tokens);
    if (ev.toolCallId && ev.toolCallId.length > 0) {
      let id = callIdMap.get(ev.toolCallId);
      if (id === undefined) {
        id = nextId++;
        callIdMap.set(ev.toolCallId, id);
      }
      callIds.push(id);
    } else {
      callIds.push(0);
    }
  }
  return { kinds, tokens, callIds, budget };
}

function createSessionStoreModule(sessionId: string): ModuleDef<MetaServices, readonly [], { sessionId: string }> {
  return defineModule<MetaServices, readonly [], { sessionId: string }>({
    id: "session-store",
    version: "1",
    provides: ["sessionStore"],
    config: { sessionId },
    acquire(ctx, _deps, cfg) {
      const log: SessionEvent[] = [];
      const service: SessionStoreService = {
        sessionId: cfg.sessionId,
        acquiredGen: ctx.generation,
        events: () => log,
        append(kind, tokens, content, toolCallId) {
          const ev: SessionEvent = {
            seq: log.length,
            kind,
            tokens,
            content,
            ...(toolCallId !== undefined ? { toolCallId } : {}),
          };
          log.push(ev);
          return ev;
        },
      };
      return { services: { sessionStore: service } };
    },
  });
}

function createProjectorModule(
  candidate: ProjectorCandidate,
  fn: (input: ContextInput) => number[],
): ModuleDef<
  MetaServices,
  readonly [],
  { id: string; specName: string; sourceHash: string; specHash: string }
> {
  const sourceHash = sha256(candidate.sourceTs);
  const specHash = sha256(candidate.spec.specDfy);
  return defineModule<
    MetaServices,
    readonly [],
    { id: string; specName: string; sourceHash: string; specHash: string }
  >({
    id: "context-projector",
    version: "1",
    provides: ["contextProjector"],
    // Folding both sourceHash and specHash into canonical config guarantees that even
    // a spec-only tightening with byte-identical TS commits a fresh World generation
    // while leaving `session-store` tied!
    config: { id: candidate.id, specName: candidate.spec.specName, sourceHash, specHash },
    acquire(ctx) {
      const service: ContextProjectorService = {
        id: candidate.id,
        specName: candidate.spec.specName,
        specDfy: candidate.spec.specDfy,
        sourceTs: candidate.sourceTs,
        proofDfy: candidate.proofDfy,
        sourceHash,
        specHash,
        acquiredGen: ctx.generation,
        project(events, budget) {
          const input = encodeLogForKernel(events, budget);
          const idxs = fn(structuredClone(input));
          const projected = idxs.map((i) => events[i]!);
          const totalTokens = projected.reduce((acc, e) => acc + e.tokens, 0);
          return { selectedIndices: idxs, events: projected, totalTokens };
        },
      };
      return { services: { contextProjector: service } };
    },
  });
}

export const DEFAULT_SHADOW_PROBES: readonly ShadowProbe[] = [
  {
    name: "all-fit-multi-turn",
    input: {
      kinds: [KIND_USER, KIND_TOOL_CALL, KIND_TOOL_RESULT, KIND_ASSISTANT, KIND_USER, KIND_TOOL_CALL, KIND_TOOL_RESULT],
      tokens: [20, 10, 20, 15, 20, 10, 20],
      callIds: [0, 1, 1, 0, 0, 2, 2],
      budget: 200,
    },
    check: (out) =>
      JSON.stringify(out) !== JSON.stringify([0, 1, 2, 3, 4, 5, 6])
        ? "dropped visible events even though entire log (115 tokens) fits comfortably inside budget (200)"
        : null,
  },
  {
    name: "all-fit-tool-pair",
    input: {
      kinds: [KIND_USER, KIND_TOOL_CALL, KIND_TOOL_RESULT],
      tokens: [20, 10, 20],
      callIds: [0, 1, 1],
      budget: 100,
    },
    check: (out) =>
      JSON.stringify(out) !== JSON.stringify([0, 1, 2])
        ? "dropped user or tool-call pair even though entire log (50 tokens) fits inside budget (100)"
        : null,
  },
];

export interface StagedRevisionHandle {
  readonly token: string;
  readonly baseEpoch: number;
  readonly baseWorldGen: number;
  readonly candidateId: string;
  readonly specName: string;
}

interface InternalStagedRecord {
  readonly baseEpoch: number;
  readonly baseWorldGen: number;
  readonly baseSpecHash: string;
  readonly candidate: ProjectorCandidate;
  readonly fn: (input: ContextInput) => number[];
  readonly gate: GateOutcome;
  inFlight: boolean;
  consumed: boolean;
}

function snapshotCandidate(candidate: ProjectorCandidate): ProjectorCandidate {
  return {
    id: String(candidate.id),
    spec: {
      specName: String(candidate.spec.specName),
      specDfy: String(candidate.spec.specDfy),
    },
    sourceTs: String(candidate.sourceTs),
    proofDfy: String(candidate.proofDfy),
  };
}

export class MetaChordHarness {
  private readonly chord = new Chord<MetaServices>();
  private readonly sessionId: string;
  private readonly shadowProbes: readonly ShadowProbe[];
  private readonly history: VerifiedGeneration[] = [];
  private readonly stagedRecords = new Map<string, InternalStagedRecord>();
  private genEpoch = 0;
  private nextStageSeq = 1;
  private lifecycleTail: Promise<void> = Promise.resolve();

  constructor(options: { sessionId?: string; shadowProbes?: readonly ShadowProbe[] } = {}) {
    this.sessionId = options.sessionId ?? "session-1";
    this.shadowProbes = (options.shadowProbes ?? DEFAULT_SHADOW_PROBES).map((p) => ({
      name: String(p.name),
      input: structuredClone(p.input),
      check: p.check,
    }));
  }

  /**
   * Serialize all generation lifecycle mutations (`boot`, `commitStaged`, `rollback`) so
   * concurrent commits and rollbacks can never race on `history`, `genEpoch`, or `stagedRecords`
   * (e.g., preventing concurrent `rollback()` calls from popping the permanent Gen 0 keel).
   */
  private async withLifecycleLock<T>(fn: () => Promise<T>): Promise<T> {
    const prev = this.lifecycleTail;
    let release!: () => void;
    this.lifecycleTail = new Promise<void>((r) => {
      release = r;
    });
    await prev;
    try {
      return await fn();
    } finally {
      release();
    }
  }

  private activeGen(): VerifiedGeneration {
    if (this.history.length === 0) throw new Error("MetaChordHarness is not booted");
    return this.history[this.history.length - 1]!;
  }

  async boot(
    gen0: ProjectorCandidate,
    verifyOptions?: { timeoutMs?: number; verificationTimeLimitSec?: number; randomSeed?: number },
  ): Promise<RevisionOutcome> {
    const frozenGen0 = snapshotCandidate(gen0);
    const frozenVerifyOptions = verifyOptions ? { ...verifyOptions } : undefined;
    return this.withLifecycleLock(async () => {
      if (this.history.length > 0) throw new Error("Already booted");
      const gate1 = verifyProjectorCandidate(
        {
          prevSpecDfy: ROOT_SPEC.specDfy,
          nextSpecDfy: frozenGen0.spec.specDfy,
          sourceTs: frozenGen0.sourceTs,
          proofDfy: frozenGen0.proofDfy,
        },
        frozenVerifyOptions,
      );
      if (!gate1.ok) {
        return {
          ok: false,
          gate: gate1,
          activeSpecName: "unbooted",
          activeProjectorId: "none",
        };
      }
      const gate2 = await runShadowProbes(frozenGen0.sourceTs, this.shadowProbes);
      if (!gate2.ok) {
        return {
          ok: false,
          gate: gate2,
          activeSpecName: "unbooted",
          activeProjectorId: "none",
        };
      }
      const fn = await loadVerifiedProjectorFn(frozenGen0.sourceTs);
      const commit = await this.chord.commit([
        createSessionStoreModule(this.sessionId),
        createProjectorModule(frozenGen0, fn),
      ]);
      if (!commit.ok) {
        return {
          ok: false,
          gate: {
            ok: false,
            stage: "stale_staged",
            durationMs: 0,
            error: `Boot commit rejected by Chord (${commit.stage}): ${commit.reason ?? "unknown"}`,
          },
          activeSpecName: "unbooted",
          activeProjectorId: "none",
        };
      }
      this.genEpoch++;
      this.history.push({ rev: 0, worldGen: commit.generation, candidate: frozenGen0, fn });
      return {
        ok: true,
        gate: gate1,
        commit,
        activeSpecName: frozenGen0.spec.specName,
        activeProjectorId: frozenGen0.id,
        sessionStoreRetained: false,
      };
    });
  }

  /**
   * Verify a candidate through:
   *   1. Gate 1 (`preBootGate`): static audit + `lsc gen-check` + Dafny ratchet proof
   *      (`NextSpec ==> ActiveSpec ==> RootObligation` + realizability) BEFORE booting any Worker,
   *   2. Gate 2 (`shadowGate`): isolated `env: {}` Worker liveness/non-overflow sanity probes (~25ms),
   *   3. Optional `extraGate` (e.g. Condition B `failure_exclusion`), AFTER fast `shadowGate` so
   *      degenerate shortcuts get crisp `shadow_failed` diagnostics rather than slow exclusion checks.
   *
   * Returns an unforgeable, epoch-bound `StagedRevisionHandle` that can ONLY commit while the
   * harness remains on the exact `(genEpoch, worldGen, specHash)` verified against.
   */
  async verifyAndStageCandidate(
    candidate: ProjectorCandidate,
    extraGate?: (candidate: ProjectorCandidate) => GateOutcome | null,
    verifyOptions?: { timeoutMs?: number; verificationTimeLimitSec?: number; randomSeed?: number },
  ): Promise<
    | { readonly ok: true; readonly gate: GateOutcome; readonly staged: StagedRevisionHandle }
    | { readonly ok: false; readonly gate: GateOutcome }
  > {
    const cur = this.activeGen();
    const baseEpoch = this.genEpoch;
    const baseWorldGen = cur.worldGen;
    const baseSpecHash = sha256(cur.candidate.spec.specDfy);
    const frozenCandidate = snapshotCandidate(candidate);
    const frozenVerifyOptions = verifyOptions ? { ...verifyOptions } : undefined;

    const gate1 = verifyProjectorCandidate(
      {
        prevSpecDfy: cur.candidate.spec.specDfy,
        nextSpecDfy: frozenCandidate.spec.specDfy,
        sourceTs: frozenCandidate.sourceTs,
        proofDfy: frozenCandidate.proofDfy,
      },
      frozenVerifyOptions,
    );
    if (!gate1.ok) return { ok: false, gate: gate1 };

    const gate2 = await runShadowProbes(frozenCandidate.sourceTs, this.shadowProbes);
    if (!gate2.ok) return { ok: false, gate: gate2 };

    if (extraGate) {
      const extra = extraGate(snapshotCandidate(frozenCandidate));
      if (extra && !extra.ok) return { ok: false, gate: extra };
    }

    const fn = await loadVerifiedProjectorFn(frozenCandidate.sourceTs);
    const token = `staged_${baseEpoch}_${this.nextStageSeq++}`;
    this.stagedRecords.set(token, {
      baseEpoch,
      baseWorldGen,
      baseSpecHash,
      candidate: frozenCandidate,
      fn,
      gate: gate1,
      inFlight: false,
      consumed: false,
    });
    return {
      ok: true,
      gate: gate1,
      staged: {
        token,
        baseEpoch,
        baseWorldGen,
        candidateId: frozenCandidate.id,
        specName: frozenCandidate.spec.specName,
      },
    };
  }

  /**
   * Commit a previously verified staged handle outside `chord.run()` (turn boundary).
   * Enforces single-use, unforgeable token validity AND exact `(genEpoch, worldGen, specHash)`
   * freshness atomically inside Chord's pre-acquire `gate` so a stale staged revision can NEVER
   * undo a ratchet or bypass rollback.
   */
  async commitStaged(handle: StagedRevisionHandle): Promise<RevisionOutcome> {
    return this.withLifecycleLock(async () => {
      const cur = this.activeGen();
      const rec = this.stagedRecords.get(handle.token);
      const rejectStale = (reason: string): RevisionOutcome => ({
        ok: false,
        gate: { ok: false, stage: "stale_staged", durationMs: 0, error: reason },
        activeSpecName: cur.candidate.spec.specName,
        activeProjectorId: cur.candidate.id,
      });

      if (!rec) {
        return rejectStale(`Unknown or forged staged revision handle "${handle.token}"`);
      }
      if (rec.consumed || rec.inFlight) {
        return rejectStale(`Staged revision handle "${handle.token}" was already consumed or is in flight`);
      }
      if (
        rec.baseEpoch !== this.genEpoch ||
        rec.baseWorldGen !== cur.worldGen ||
        rec.baseSpecHash !== sha256(cur.candidate.spec.specDfy)
      ) {
        rec.consumed = true;
        this.stagedRecords.delete(handle.token);
        return rejectStale(
          `Stale staged revision: verified against epoch=${rec.baseEpoch}/worldGen=${rec.baseWorldGen}, ` +
            `but active is epoch=${this.genEpoch}/worldGen=${cur.worldGen}`,
        );
      }

      rec.inFlight = true;
      let staleReason: string | null = null;
      try {
        const commit = await this.chord.commit(
          [
            createSessionStoreModule(this.sessionId),
            createProjectorModule(rec.candidate, rec.fn),
          ],
          {
            gate: () => {
              const live = this.activeGen();
              if (
                rec.consumed ||
                rec.baseEpoch !== this.genEpoch ||
                rec.baseWorldGen !== live.worldGen ||
                rec.baseSpecHash !== sha256(live.candidate.spec.specDfy)
              ) {
                staleReason =
                  `Stale staged revision at commit gate: verified against epoch=${rec.baseEpoch}/worldGen=${rec.baseWorldGen}, ` +
                  `active is epoch=${this.genEpoch}/worldGen=${live.worldGen}`;
                return { ok: false, reason: staleReason };
              }
              return { ok: true };
            },
          },
        );
        rec.inFlight = false;
        rec.consumed = true;
        this.stagedRecords.delete(handle.token);
        if (!commit.ok) {
          const latest = this.activeGen();
          return {
            ok: false,
            gate: {
              ok: false,
              stage: "stale_staged",
              durationMs: 0,
              error: staleReason ?? commit.reason ?? `Commit rejected by Chord (${commit.stage})`,
            },
            activeSpecName: latest.candidate.spec.specName,
            activeProjectorId: latest.candidate.id,
          };
        }
        this.genEpoch++;
        this.history.push({
          rev: this.history.length,
          worldGen: commit.generation,
          candidate: rec.candidate,
          fn: rec.fn,
        });
        return {
          ok: true,
          gate: rec.gate,
          commit,
          activeSpecName: rec.candidate.spec.specName,
          activeProjectorId: rec.candidate.id,
          sessionStoreRetained: commit.retained.includes("session-store"),
        };
      } catch (err) {
        rec.inFlight = false;
        rec.consumed = true;
        this.stagedRecords.delete(handle.token);
        const latest = this.activeGen();
        return {
          ok: false,
          gate: {
            ok: false,
            stage: "stale_staged",
            durationMs: 0,
            error: staleReason ?? (err instanceof Error ? err.message : String(err)),
          },
          activeSpecName: latest.candidate.spec.specName,
          activeProjectorId: latest.candidate.id,
        };
      }
    });
  }

  /**
   * Two-gate reflective self-modification (called outside any pinned `chord.run()` turn):
   *   1. Gate 1 (`preBootGate`): Dafny checks `NextSpec ==> ActiveSpec ==> RootObligation`
   *      and `selectContext` realizes `NextSpec` before any candidate code runs.
   *   2. Gate 2 (`shadowGate`): isolated `env: {}` Worker verifies liveness/non-overflow probes.
   *   3. Atomic `chord.commit`: replaces ONLY `context-projector` while retaining tied `session-store`.
   */
  async proposeRevision(
    candidate: ProjectorCandidate,
    verifyOptions?: { timeoutMs?: number; verificationTimeLimitSec?: number; randomSeed?: number },
  ): Promise<RevisionOutcome> {
    const cur = this.activeGen();
    const staged = await this.verifyAndStageCandidate(candidate, undefined, verifyOptions);
    if (!staged.ok) {
      return {
        ok: false,
        gate: staged.gate,
        activeSpecName: cur.candidate.spec.specName,
        activeProjectorId: cur.candidate.id,
      };
    }
    return this.commitStaged(staged.staged);
  }

  /**
   * Host-only unbrickable rollback (never exposed as an agent tool):
   * Restores the previous verified generation — BOTH its code AND its active specification —
   * falling back safely to the permanent Gen 0 keel, while keeping `session-store` tied.
   * Also increments `genEpoch`, invalidating any previously staged revisions!
   */
  async rollback(): Promise<{
    readonly worldGen: number;
    readonly activeSpecName: string;
    readonly activeProjectorId: string;
    readonly sessionStoreRetained: boolean;
  }> {
    return this.withLifecycleLock(async () => {
      if (this.history.length <= 1) {
        const keel = this.activeGen();
        return {
          worldGen: this.chord.snapshot().generation,
          activeSpecName: keel.candidate.spec.specName,
          activeProjectorId: keel.candidate.id,
          sessionStoreRetained: true,
        };
      }
      const prev = this.history[this.history.length - 2]!;
      const expectedDepth = this.history.length;
      const commit = await this.chord.commit(
        [
          createSessionStoreModule(this.sessionId),
          createProjectorModule(prev.candidate, prev.fn),
        ],
        {
          gate: () => {
            if (this.history.length !== expectedDepth || this.history.length <= 1) {
              return { ok: false, reason: "Concurrent history mutation during rollback" };
            }
            return { ok: true };
          },
        },
      );
      if (!commit.ok) {
        throw new Error(`Host rollback rejected by Chord (${commit.stage}): ${commit.reason ?? "unknown"}`);
      }
      this.history.pop();
      this.history[this.history.length - 1] = {
        ...prev,
        worldGen: commit.generation,
      };
      this.genEpoch++;
      this.stagedRecords.clear();
      return {
        worldGen: commit.generation,
        activeSpecName: prev.candidate.spec.specName,
        activeProjectorId: prev.candidate.id,
        sessionStoreRetained: commit.retained.includes("session-store"),
      };
    });
  }

  /** Run a pinned read/write step on the active immutable Chord World. */
  async runPinned<T>(fn: (services: MetaServices, worldGen: number) => T | Promise<T>): Promise<T> {
    return this.chord.run((world) =>
      fn(
        {
          sessionStore: world.service("sessionStore"),
          contextProjector: world.service("contextProjector"),
        },
        world.generation,
      ),
    );
  }

  inspectActive() {
    const snap = this.chord.snapshot();
    const proj = snap.service("contextProjector");
    const store = snap.service("sessionStore");
    return {
      worldGen: snap.generation,
      projectorId: proj.id,
      projectorAcquiredGen: proj.acquiredGen,
      specName: proj.specName,
      sessionStoreAcquiredGen: store.acquiredGen,
      eventCount: store.events().length,
      rollbackDepth: this.history.length - 1,
    };
  }

  /** Returns defensively cloned verified candidates from Gen 0 up to the active generation. */
  verifiedHistory(): readonly ProjectorCandidate[] {
    return this.history.map((h) => snapshotCandidate(h.candidate));
  }

  async dispose(): Promise<void> {
    await this.chord.dispose();
  }
}
