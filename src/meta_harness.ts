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

export class MetaChordHarness {
  private readonly chord = new Chord<MetaServices>();
  private readonly sessionId: string;
  private readonly shadowProbes: readonly ShadowProbe[];
  private readonly history: VerifiedGeneration[] = [];

  constructor(options: { sessionId?: string; shadowProbes?: readonly ShadowProbe[] } = {}) {
    this.sessionId = options.sessionId ?? "session-1";
    this.shadowProbes = options.shadowProbes ?? DEFAULT_SHADOW_PROBES;
  }

  private activeGen(): VerifiedGeneration {
    if (this.history.length === 0) throw new Error("MetaChordHarness is not booted");
    return this.history[this.history.length - 1]!;
  }

  async boot(gen0: ProjectorCandidate): Promise<RevisionOutcome> {
    if (this.history.length > 0) throw new Error("Already booted");
    const gate1 = verifyProjectorCandidate({
      prevSpecDfy: ROOT_SPEC.specDfy,
      nextSpecDfy: gen0.spec.specDfy,
      sourceTs: gen0.sourceTs,
      proofDfy: gen0.proofDfy,
    });
    if (!gate1.ok) {
      return {
        ok: false,
        gate: gate1,
        activeSpecName: "unbooted",
        activeProjectorId: "none",
      };
    }
    const gate2 = await runShadowProbes(gen0.sourceTs, this.shadowProbes);
    if (!gate2.ok) {
      return {
        ok: false,
        gate: gate2,
        activeSpecName: "unbooted",
        activeProjectorId: "none",
      };
    }
    const fn = await loadVerifiedProjectorFn(gen0.sourceTs);
    const commit = await this.chord.commit([
      createSessionStoreModule(this.sessionId),
      createProjectorModule(gen0, fn),
    ]);
    this.history.push({ rev: 0, worldGen: commit.generation, candidate: gen0, fn });
    return {
      ok: true,
      gate: gate1,
      commit,
      activeSpecName: gen0.spec.specName,
      activeProjectorId: gen0.id,
      sessionStoreRetained: false,
    };
  }

  /**
   * Verify a candidate through Gate 1 (Dafny ratchet) and Gate 2 (isolated Worker shadowGate)
   * WITHOUT committing yet — safe to invoke inside a pinned `chord.run()` turn so the agent
   * can iterate on diagnostics before committing atomically at the turn boundary.
   */
  async verifyAndStageCandidate(
    candidate: ProjectorCandidate,
    extraGate?: (candidate: ProjectorCandidate) => GateOutcome | null,
  ): Promise<
    | { readonly ok: true; readonly gate: GateOutcome; readonly staged: { candidate: ProjectorCandidate; fn: (input: ContextInput) => number[]; gate: GateOutcome } }
    | { readonly ok: false; readonly gate: GateOutcome }
  > {
    const cur = this.activeGen();
    const gate1 = verifyProjectorCandidate({
      prevSpecDfy: cur.candidate.spec.specDfy,
      nextSpecDfy: candidate.spec.specDfy,
      sourceTs: candidate.sourceTs,
      proofDfy: candidate.proofDfy,
    });
    if (!gate1.ok) return { ok: false, gate: gate1 };
    if (extraGate) {
      const extra = extraGate(candidate);
      if (extra && !extra.ok) return { ok: false, gate: extra };
    }
    const gate2 = await runShadowProbes(candidate.sourceTs, this.shadowProbes);
    if (!gate2.ok) return { ok: false, gate: gate2 };
    const fn = await loadVerifiedProjectorFn(candidate.sourceTs);
    return { ok: true, gate: gate1, staged: { candidate, fn, gate: gate1 } };
  }

  /**
   * Commit a previously verified staged candidate outside `chord.run()` (turn boundary),
   * replacing ONLY `context-projector` while keeping `session-store` tied.
   */
  async commitStaged(staged: {
    candidate: ProjectorCandidate;
    fn: (input: ContextInput) => number[];
    gate: GateOutcome;
  }): Promise<RevisionOutcome> {
    const commit = await this.chord.commit([
      createSessionStoreModule(this.sessionId),
      createProjectorModule(staged.candidate, staged.fn),
    ]);
    this.history.push({
      rev: this.history.length,
      worldGen: commit.generation,
      candidate: staged.candidate,
      fn: staged.fn,
    });
    return {
      ok: true,
      gate: staged.gate,
      commit,
      activeSpecName: staged.candidate.spec.specName,
      activeProjectorId: staged.candidate.id,
      sessionStoreRetained: commit.retained.includes("session-store"),
    };
  }

  /**
   * Two-gate reflective self-modification (called outside any pinned `chord.run()` turn):
   *   1. Gate 1 (`preBootGate`): Dafny checks `NextSpec ==> ActiveSpec ==> RootObligation`
   *      and `selectContext` realizes `NextSpec` before any candidate code runs.
   *   2. Gate 2 (`shadowGate`): isolated `env: {}` Worker verifies liveness/sanity probes.
   *   3. Atomic `chord.commit`: replaces ONLY `context-projector` while retaining tied `session-store`.
   */
  async proposeRevision(candidate: ProjectorCandidate): Promise<RevisionOutcome> {
    const cur = this.activeGen();
    const gate1 = verifyProjectorCandidate({
      prevSpecDfy: cur.candidate.spec.specDfy,
      nextSpecDfy: candidate.spec.specDfy,
      sourceTs: candidate.sourceTs,
      proofDfy: candidate.proofDfy,
    });
    if (!gate1.ok) {
      return {
        ok: false,
        gate: gate1,
        activeSpecName: cur.candidate.spec.specName,
        activeProjectorId: cur.candidate.id,
      };
    }
    const gate2 = await runShadowProbes(candidate.sourceTs, this.shadowProbes);
    if (!gate2.ok) {
      return {
        ok: false,
        gate: gate2,
        activeSpecName: cur.candidate.spec.specName,
        activeProjectorId: cur.candidate.id,
      };
    }
    const fn = await loadVerifiedProjectorFn(candidate.sourceTs);
    const commit = await this.chord.commit([
      createSessionStoreModule(this.sessionId),
      createProjectorModule(candidate, fn),
    ]);
    this.history.push({
      rev: this.history.length,
      worldGen: commit.generation,
      candidate,
      fn,
    });
    return {
      ok: true,
      gate: gate1,
      commit,
      activeSpecName: candidate.spec.specName,
      activeProjectorId: candidate.id,
      sessionStoreRetained: commit.retained.includes("session-store"),
    };
  }

  /**
   * Host-only unbrickable rollback (never exposed as an agent tool):
   * Restores the previous verified generation — BOTH its code AND its active specification —
   * falling back safely to the permanent Gen 0 keel, while keeping `session-store` tied.
   */
  async rollback(): Promise<{
    readonly worldGen: number;
    readonly activeSpecName: string;
    readonly activeProjectorId: string;
    readonly sessionStoreRetained: boolean;
  }> {
    if (this.history.length <= 1) {
      const keel = this.activeGen();
      return {
        worldGen: this.chord.snapshot().generation,
        activeSpecName: keel.candidate.spec.specName,
        activeProjectorId: keel.candidate.id,
        sessionStoreRetained: true,
      };
    }
    this.history.pop();
    const prev = this.activeGen();
    const commit = await this.chord.commit([
      createSessionStoreModule(this.sessionId),
      createProjectorModule(prev.candidate, prev.fn),
    ]);
    return {
      worldGen: commit.generation,
      activeSpecName: prev.candidate.spec.specName,
      activeProjectorId: prev.candidate.id,
      sessionStoreRetained: commit.retained.includes("session-store"),
    };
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

  async dispose(): Promise<void> {
    await this.chord.dispose();
  }
}
