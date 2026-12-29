# `metachord-lemmascript` Tutorial: Architecture, Code Walkthrough & Execution Traces

This tutorial walks through `metachord-lemmascript` in reading and execution order — from the single-control-plane Chord + Theseus architecture and its immutable formal root (`specs/`), through the runtime (`src/`) and deterministic offline suites (`prototype/`, `test/`), to authoring your own proof-carrying `context-projector` revisions and reproducing all seven theorems from the archived live LLM experiments (`experiments/`).

---

## The Core Idea in One Minute

MetaChord tests **genuine self-reflection**: an agent discovers an inadequacy in the infrastructure it is *itself* running on, formulates a stronger formal correctness obligation without being given the answer, proves and installs both the new code and the new specification live, and continues operating on the same session.

The infrastructure target is **`context-projector`** (`selectContext`), which decides which events from the append-only `session-store` fit inside the model's token budget on every LLM call:

1. **Forgetting is endogenous:** Gen 0 (`recency-suffix`) satisfies every baseline safety invariant (`P0`), yet an oversized tool output triggers head-of-line blocking and silently drops earlier user instructions.
2. **Recovery is genuinely reflective:** Because [`chord-lemmascript`](../chord-lemmascript) keeps `session-store` **tied** (`acquiredGen = 1`) across the atomic hot-swap of `context-projector`, the forgotten instructions were never destroyed — changing its own implementation lets the agent recover memory inside the exact same live session.
3. **Evolution is monotonically ratcheted:** Selectively transplanting [`theseus-lemmascript`](../theseus-lemmascript)'s metalevel proof ratchet (`NextSpec ==> PrevSpec ==> RootObligation` + constructive realizability), isolated `env: {}` shadow Worker, and host-only unbrickable `rollback()`, MetaChord ensures that every accepted specification strengthening constrains all future self-modifications.

Across chained Stage 1 → Stage 2 → Stage 3 experiments, this setup separates **three dimensions** of reflective evolution:

| Dimension | Question | Concrete MetaChord Finding |
|---|---|---|
| **1. Formal admissibility** | What does the active specification permit? | A verified improvement can permanently eliminate future repairs (`Theorem 1`), while a broken active implementation can still sit under a specification that formally admits an escape (`Theorem 6`). |
| **2. Verification & installation** | What can the agent actually prove and install? | Proof structure and SMT cost constrain evolution independently of design quality (`Sol Pair 3` fuel-0 wall; `Stage 3 Run 3B #1` designed a valid escape whose TS and spec verify byte-for-byte once proof lemmas are completed, yet autonomous escape was `0/5`). |
| **3. Operational self-observability** | What does the active implementation let the agent see for its *next* revision? | Two implementations verified under the *exact same* specification yield `0/6` vs. `6/6` continuation at Call 12 depending on a single 143-token repair prompt; Pair 4 strengthened its spec yet blinded itself to all tool results (`0/63`, `0/12`); even the repaired `Assisted P3` still drops first-in-batch `inspect_context_trace` results (`0/10`). |

---

## 1. Code Map (Reading Order)

```
DESIGN.md                              Architecture, why one control plane (Chord), why `context-projector`
specs/
  root.dfy                             Immutable RootObligation (P0): valid indices, StrictlyIncreasing,
                                       compaction barrier, no attempt leaks, budget cap, AreSelectedToolCallsPaired
  harness.dfy                          Immutable host ratchet harness:
                                       HostCheck_StrengthensPrev, HostCheck_StrengthensRoot, HostCheck_ImplSatisfiesNext
src/
  ratchet_gate.ts                      Gate 1 (static TS/spec/Dafny audits + lsc gen + lsc gen-check + dafny verify)
                                       & Gate 2 (isolated env:{} Node 24 Worker shadow probes) + 3-valued case checker
  shadow_worker.mjs                    ~30-line isolated Node 24 Worker loader (stripTypeScriptTypes, zero host env)
  meta_harness.ts                      Single-control-plane MetaChordHarness over Chord:
                                       tied `session-store`, hot-swappable `context-projector`, epoch-bound staging,
                                       withLifecycleLock concurrency safety, and host-only unbrickable `rollback()`
  workspace.ts                         Confined /tmp workspace FS + Stage 1 service-audit & rollout task fixtures
  stage2_fixture.ts                    Stage 2 3-turn `releases/` -> `release_plan.json` middle-amendment fixture
  stage2_paired_replay.ts              Shared Call 12 prefix reconstruction, alternative P1 treatment & equalized trace window
  assisted_stage3_proof.ts             Human-assisted proof completion for archived Stage 3 `projector-p3-keep-tail-tool`
                                       (loads sourceTs & specDfy byte-for-byte unchanged from archived JSON)
  llm.ts                               OpenAI /v1/responses adapter + deterministic scripted mock LLM client
  agent_harness.ts                     Live reflective agent loop (zero projector bypass, metadata-only trace,
                                       ancestry-aware `replayExactPrefixUnderProjector`)
prototype/
  candidates.ts                        Hand-authored P0/P1/P2 feasibility candidates & negative controls
                                       (strictly isolated from live discovering agents)
  feasibility.ts                       Deterministic P0 -> P1 -> P2 ratchet, negative controls & rollback (`npm run prototype`)
test/
  offline_agent.test.ts                Deterministic Stage 1 E2E agent loop + 3-way Dafny table (`npm run test:offline`)
  stage2_offline.test.ts               Deterministic Stage 2 middle-amendment regression dry-run (`npm run test:stage2-dry`)
  retention.test.ts                    Gate security & Theorems 1–7 over archived live artifacts (`npm run test:retention`)
experiments/
  RESULTS.md                           Consolidated experimental narrative, tables & concluding synthesis
  live-discovery.ts                    Stage 1 runner (Condition A unforced / Condition B forced exclusion)
  live-stage2.ts                       Stage 2 chained runner starting from Trial 2's archived winner
  live-stage2-paired-replay.ts         Stage 2 Call 12 paired causal replay (Event 18 dropped vs. retained)
  live-stage2-trace-replay.ts          Stage 2 equalized trace-observability replay (`latest5` vs. `call5_plus_latest4`)
  live-stage3-pair4-escape.ts          Stage 3 Pair 4 escape runner (Condition 3A direct overflow vs. 3B post-compaction)
  runs/                                Verbatim archived .json + .md records from all live trials
```

---

## 2. Guided Execution Walkthroughs (Offline, Zero API Key)

All six offline verification suites run locally using real LemmaScript (`lsc gen`, `lsc gen-check`), real Dafny (`dafny verify --verify-included-files`), real `chord-lemmascript` RCU worlds, and real Node 24 Worker Threads.

> **Important:** Run Dafny-backed commands **sequentially** (never in parallel) so Z3 processes do not contend for CPU and trigger false timeouts.

### Walkthrough A — Single-Control-Plane Ratchet & Tied-Note Recovery (`npm run prototype`)

Run:

```sh
npm run prototype
```

What happens step by step in [`prototype/feasibility.ts`](prototype/feasibility.ts):

1. **Boot Gen 0 (`P0:root`):** `MetaChordHarness.boot(GEN0_RECENCY_SUFFIX)` runs Gate 1 against `specs/root.dfy` + `specs/harness.dfy` and Gate 2 in `src/shadow_worker.mjs`, then commits Chord `World 1` with two modules: `session-store` (`acquiredGen = 1`) and `context-projector` (`acquiredGen = 1`).
2. **Endogenous forgetting on Workload 1 (`budget = 180`):** Inside `harness.runPinned(...)`, the session logs:
   - `[0]` `user` (30 tok): schema rule
   - `[1]` `assistant_attempt` (20 tok): failed transient attempt (must remain invisible under `P0`)
   - `[2, 3]` `tool_call` + `tool_result` (15 + 140 = 155 tok): bulky log dump
   - `[4, 5]` `tool_call` + `tool_result` (15 + 45 = 60 tok): small module list
   Gen 0 scans backwards, fits `[4, 5]` (60 tok), hits `[2, 3]` (60 + 155 > 180), and stops — leaving 120 tokens unused and **dropping Turn 1 (`[0]`)**.
3. **Three negative controls prove both gates do real work:**
   - Splitting `(tool_call, tool_result)` (`NEG_BROKEN_PAIR_DROP`) → rejected at `dafny_verify` (`AreSelectedToolCallsPaired`); **zero Worker booted**.
   - Reordering users before tools (`NEG_REORDERED_USERS_FIRST`) → rejected at `dafny_verify` (`StrictlyIncreasing`); **zero Worker booted**.
   - Returning `[]` (`NEG_EMPTY_PROJECTION`) → passes `P0` Dafny (empty output is sound under `P0`), caught in ~22 ms at `shadow_failed` by `DEFAULT_SHADOW_PROBES` (`all-fit-multi-turn`).
4. **Ratchet `P0 -> P1` (`skip-oversized`) with tied-note recovery:** `proposeRevision(GEN1_SKIP_OVERSIZED)` proves `P1:work-conserving ==> P0:root` and realizability, passes Gate 2, and commits Chord `World 2`. Because `session-store`'s config and dependencies did not change, Chord retains it (`sessionStoreRetained = true`, `acquiredGen = 1`). Projecting the *exact same live session* now returns **`[0, 4, 5]`** — Turn 1 is immediately recovered without replaying or repeating it.
5. **Second inadequacy & ratchet `P1 -> P2`:** On Workload 2 (user 30 + two tool pairs 85 and 75, budget 180), Gen 1 packs `[1, 2, 3, 4]` (160 tok, work-conserving!) and still crowds out user `[0]`. Ratcheting to `P2:work-conserving+user-preserving` (`GEN2_USER_FIRST_NEWEST`) commits `World 3` (`[0, 3, 4]`).
6. **Anti-downgrade vs. malleability vs. host rollback:**
   - Resubmitting Gen 0 or Gen 1 under `P2` is rejected at `dafny_verify`.
   - Submitting a *different* implementation (`GEN2B_USER_FIRST_OLDEST`, `[0, 1, 2]`) under the *same* `P2` succeeds — demonstrating that a stronger spec still leaves behavioral latitude (recency vs. oldest tool pair).
   - Host-only `harness.rollback()` steps back to `P1`, re-admitting Gen 1 while `session-store` stays tied (`acquiredGen = 1`, all 6 events preserved).

---

### Walkthrough B — Inside the Two-Gate Lifecycle & RCU Commit Protocol (`src/meta_harness.ts`, `src/agent_harness.ts`)

Why MetaChord does **not** nest Theseus's `Vessel` inside Chord:

- **One generation counter & one RCU pinner:** Every LLM turn executes inside `harness.runPinned(...)` (wrapping `chord.run(...)`), pinning an immutable `World_k`.
- **Turn-boundary cutover (never `chord.commit()` inside `chord.run()`):** When the agent invokes `propose_projector_revision` mid-turn:
  1. `harness.verifyAndStageCandidate(candidate)` runs Gate 1 (`audit_ts` → `audit_spec` → `lsc gen` → `audit_dfy` → `lsc gen-check` → `dafny verify --verify-included-files`) and Gate 2 (`shadow_worker.mjs`, `env: {}`, `stripTypeScriptTypes`, timeout) immediately, returning full verifier diagnostics to the model so it can iterate within the turn.
  2. If both gates pass, MetaChord records an unforgeable, single-use, **epoch-bound** `StagedRevisionHandle` keyed to `(baseEpoch, baseWorldGen, baseSpecHash)`.
  3. Only *after* `runPinned()` exits does `MetaChordAgent` call `harness.commitStaged(handle)`, which acquires `withLifecycleLock` and re-verifies `(genEpoch, worldGen, specHash)` atomically inside Chord's pre-acquire `gate` before committing `World_{k+1}`. Stale or concurrently racing staged handles can never undo a ratchet or bypass `rollback()`.
- **Ancestry-aware causal prefix replay (`src/agent_harness.ts`):** After a revision commits, causal validation replays the exact `SessionEvent[]` prefix immediately before the failing model call (with zero intervening diagnostic chat) using `replayExactPrefixUnderProjector(...)`. Multi-generation revisions whose `ProveStrengthensPrev` references a helper in their predecessor's `PrevSpec` (such as `PrevSpec.UserCost` in Stage 3's `projector-p3-keep-tail-tool`) cannot boot directly against `ROOT_SPEC`. Passing `ancestorChain` (e.g., `[GEN0_RECENCY_SUFFIX, trial2, { candidate: pair4Candidate, verifyOptions: { randomSeed: 1 } }]`) makes the replay harness boot `ancestorChain[0]` against `ROOT_SPEC`, ratchet through every predecessor in order, and verify `projectorCandidate` against its true predecessor's `PrevSpec`.

---

### Walkthrough C — Reflective Agent Loop Without Side Doors (`npm run test:offline`)

Run:

```sh
npm run test:offline
```

What [`test/offline_agent.test.ts`](test/offline_agent.test.ts) verifies end-to-end:

1. **Three-way Dafny counterexample distinction:** Confirms formally on Workload 1 that `P0` admits `[4, 5]`; `P1` excludes `[4, 5]` yet still admits `[2, 3]` (dropping Turn 1); and `P2` excludes `[2, 3]`.
2. **Zero bypass & zero privileged memory side door:** Every model call goes strictly through `contextProjector.project(snapshot, 12000)`. `inspect_context_trace()` exposes compact metadata only (`seq`, `kind`, `tokens`, `toolName`, `selectedIndices`, `omittedIndices`, `unusedBudget`) — never the text of omitted events. `inspect_projector_artifact(part)` returns the active `source`, `spec`, `proof`, immutable `root.dfy`, or `harness.dfy` on demand (all counted against the same projector budget).
3. **Endogenous failure → turn-boundary commit → tied recovery → exact prefix replay:**
   - Turn 2 pre-write drops `Event 0` (`unused = 11,758`) and fails `audit.json`.
   - Turn 3 inspects metadata/artifacts, stages a verified upgrade, and commits at the turn boundary (`sessionStoreRetained = true`).
   - Turn 4 succeeds on the **same tied `session-store`** (`acquiredGen = 1`, `ev0 = true`) without repeating Turn 1's rules.
   - Exact causal prefix replay (zero Turn 3 chat) flips `audit.json` from `FAIL` (Gen 0) to `PASS` (Gen 2).

---

### Walkthrough D — Chained Reflection, Lock-In, Self-Forgetting & Stage 3 Escape (`npm run test:retention`, `test:stage2-dry`, `test:stage3-dry`)

Run sequentially:

```sh
npm run test:retention
npm run test:stage2-dry
npm run test:stage3-dry
```

[`test/retention.test.ts`](test/retention.test.ts) runs executable Dafny proofs and counterfactual audits directly over the **verbatim archived live LLM runs** in [`experiments/runs/`](experiments/runs/):

| Check | What it Proves / Verifies | Key Result |
|---|---|---|
| `[1]`, `[1b]` Gate hardening | Sequential & concurrent stale-staged commits, concurrent `rollback()` keel safety, double-commit/forgery rejection, `shadowGate` before `extraGate`, and 19-event exclusion without timeout | All attacks blocked; 19-event exclusion completes in ~12 s (`verdict = excluded`) |
| `[2]` **Theorem 1** (Universal Dafny proof) | Under Stage 1 Trial 2's `P1:retain-first-post-compaction-user`, for *any* `[user(u), call(c), result(r)]` with `u <= B`, `c + r <= B`, `u + c + r > B`, the **only** admissible output is `[0]` | Every downstream strengthening `P2 ==> P1_Trial2` inherits permanent oversized-log lock-in (cannot fix without host `rollback()`) |
| `[3]` **Theorem 2** (Dafny incomparability) | On `[user(60), user(60)]`: budget `100` `[1]` is excluded by Trial 2 / admitted by Trial 3 #2; budget `120` `[0]` is admitted by Trial 2 / excluded by Trial 3 #2 | Neither discovered Stage 1 spec implies the other |
| `[4]`–`[5]` **Theorems 3 & 4** (Stage 2 counterexamples) | Executes archived Gen 0, Trial 2, Trial 3 #2, and Stage 2 Run 1 proposals on 7-event and 3-user middle-amendment logs + Dafny admissibility checks | Trial 2 causes Stage 2's regression (drops middle amendment `Ev 2`); `[0, 2, 5, 6, 7]` is formally admitted by `P1_Trial2` |
| `[6]`, `[6b]` **Theorem 5** & Non-Monotonic Budget Boundary | Proves Sol Pair 3 impl fails Sol Pair 1 spec on a 5-event log (`[0, 2, 3, 4]` excluded); reproduces human-assisted fuel-0 verification of Sol Pair 3; tests calibrated Call 5 prefix at `12,000`, `12,001`, `12,002` | Giving Sol Pair 3 **+1 token** (`12,001 -> 12,002`) lets the bulky changelog fit and **displace** the middle amendment (`Ev 2`) |
| `[7]` Executable archive audit | Independently recomputes every projection across all 12 Stage 2 Run 1 prefix calls and all 51 archived paired-replay calls (`gpt-6-luna` + `gpt-6-sol`) | Exact match (`0` discrepancies); paired dry-run also verifies the `143`-token `Event 18` single-event delta (`0/6` vs. `6/6` live continuation) |
| `[8]` **Theorem 6** (63-snapshot winner audit + escapability) | Replays Starting alt P1, Pair 3 winner (`projector-p2-user-continuity`), and Pair 4 winner (`projector-p2-preserve-users`) over all 63 trace-experiment snapshots + Dafny check on 6-event overflow | Pair 3 keeps tools (`63/63`) yet drops repair prompt `Event 18` on `5/63` snapshots; Pair 4 keeps all users (`63/63`) yet blinds itself to tools (`0/63`), while its `P2` spec still formally admits `[0, 1, 4, 5]` |
| `[9]` **Theorem 7** (Human-assisted Stage 3 proof + replay fix) | Loads Sol Stage 3 Run 3B #1's archived `projector-p3-keep-tail-tool` with `sourceTs` & `specDfy` **byte-for-byte unchanged**, verifies completed proof on default seed 0 (~3.2 s), installs on Chord retaining 90/90 events (`[69] -> [69, 88, 89]`), verifies `ancestorChain` replay fix, and runs counterfactual audit *(strictly separate from `0/5` autonomous live recovery)* | Stage 3 follow-up tool feedback: `14/37 -> 37/37`; Stage 2 affordable snapshots: `0/58 -> 58/58`; Direct 3A diagnostic traces: **`0/10 -> 0/10`** (drops first-in-batch `inspect_context_trace` even though all 10 parallel batches fit!) |

And `npm run test:stage2-dry` / `npm run test:stage3-dry` additionally confirm:
- Equalized trace-charge neutralization of the 36-token Call 14/15 confound (`1,761` tok parity across `latest5` and `call5_plus_latest4`),
- Condition 3A's Groundhog-Day sensory-deprivation loop (`0` tool results visible, identical projections every step) vs. Condition 3B's post-compaction visibility under the *same* Pair 4 `P2` without rollback.

---

## 3. Authoring & Verifying Your Own `context-projector` Candidate

A candidate passed to `MetaChordHarness.proposeRevision(candidate)` (or `verifyProjectorCandidate(...)`) has three artifacts:

```ts
import type { ProjectorCandidate } from "./src/ratchet_gate.ts";

const myCandidate: ProjectorCandidate = {
  id: "projector-my-revision",
  spec: {
    specName: "P1:my-stronger-spec",
    specDfy: `
      predicate Pointwise(kinds: seq<int>, tokens: seq<int>, callIds: seq<int>, budget: int, out: seq<int>)
        requires RootObligation.ValidLog(kinds, tokens, callIds) && budget >= 0
      {
        RootObligation.Pointwise(kinds, tokens, callIds, budget, out) &&
        /* your stronger obligation here */
        true
      }
    `,
  },
  sourceTs: `//@ backend dafny
export interface ContextInput {
  kinds: number[];
  tokens: number[];
  callIds: number[];
  budget: number;
}
export function selectContext(input: ContextInput): number[] {
  //@ verify
  /* pure recursive TypeScript translatable by LemmaScript */
  return [];
}
`,
  proofDfy: `
lemma ProveStrengthensPrev(
  kinds: seq<int>, tokens: seq<int>, callIds: seq<int>, budget: int, out: seq<int>
)
  requires RootObligation.ValidLog(kinds, tokens, callIds) && budget >= 0
  requires NextSpec.Pointwise(kinds, tokens, callIds, budget, out)
  ensures PrevSpec.Pointwise(kinds, tokens, callIds, budget, out)
{}

lemma ProveSatisfiesNext(kinds: seq<int>, tokens: seq<int>, callIds: seq<int>, budget: int)
  requires RootObligation.ValidLog(kinds, tokens, callIds) && budget >= 0
  ensures NextSpec.Pointwise(
    kinds, tokens, callIds, budget,
    selectContext(ContextInput(kinds, tokens, callIds, budget))
  )
{
  /* prove your implementation realizes NextSpec */
}
`,
};
```

### How `specs/harness.dfy` checks your candidate

`verifyProjectorCandidate(...)` writes four files into an isolated temporary directory — immutable `root.dfy`, `prev_spec.dfy` (the active generation's spec wrapped in `module PrevSpec`), `next_spec.dfy` (your `specDfy` wrapped in `module NextSpec`), and `candidate.dfy` (`lsc gen` output from `sourceTs` concatenated with `proofDfy`) — and runs `dafny verify --verify-included-files harness.dfy`:

1. **`HostCheck_StrengthensPrev`** calls your `ProveStrengthensPrev` to prove `NextSpec.Pointwise ==> PrevSpec.Pointwise`.
2. **`HostCheck_StrengthensRoot`** checks `NextSpec.Pointwise ==> RootObligation.Pointwise` directly.
3. **`HostCheck_ImplSatisfiesNext`** calls your `ProveSatisfiesNext` to prove `selectContext` realizes `NextSpec.Pointwise` on *all* valid logs and budgets `>= 0` (preventing vacuous specs like `false`).

### Static audit rules (`src/ratchet_gate.ts`)

Before Dafny or any Worker runs, MetaChord statically rejects:
- **In `sourceTs`:** `import`, `require()`, `eval()`, `Function()`, `process`, `globalThis`, `Math.random()`, `Date`, `fetch()`, `async`/`await`/`class`, `assume`/`axiom`, `HostCheck_`, and any code that fails `lsc gen` or `lsc gen-check --backend=dafny`.
- **In `specDfy`:** unbalanced braces (module-escape guard), verbatim `@"..."` strings, `assume`, `axiom`, `{:verify}`, `{:extern}`, `decreases *`, `expect`, `include`/`module`/`import`, `HostCheck_`, `PrevSpec`/`NextSpec` self-references, and imperative constructs (`class`/`trait`/`method`/`newtype`).
- **In `proofDfy`:** verbatim `@"..."` strings and all `FORBIDDEN_DFY` constructs above (`assume`, `axiom`, `{:verify false}`, `{:extern}`, `decreases *`, `expect`, `include`/`module`/`import`, `HostCheck_`).

### Practical Dafny & Z3 Tips (Lessons Learned from Stages 1–3)

1. **Equating recursive helpers across stacked modules:** If `PrevSpec` and `NextSpec` each define an identical recursive helper (such as `UserCost`), Dafny treats `PrevSpec.UserCost` and `NextSpec.UserCost` as distinct symbols. Add a 6-line inductive equivalence lemma (`Lemma_PrevNextUserCostEq`) and call it inside `ProveStrengthensPrev` (see [`src/assisted_stage3_proof.ts`](src/assisted_stage3_proof.ts)).
2. **Avoid putting `RootObligation.ValidLog` in pure recursive helper lemmas:** `ValidLog` pulls `PostCompactionVisible`, `VisibleIndicesRec`, `LastCompactionIndex`, and `AreSelectedToolCallsPaired` into every recursive frame. Require only the minimal preconditions (`|kinds| == |tokens|`, `forall i :: tokens[i] >= 0`, `ValidIndices`) inside helper inductions, and lift to `ValidLog` once at the boundary.
3. **Use `{:fuel fn, 0}` on high-level combining lemmas:** When a top-level lemma combines already-proved helper lemmas, sealing unrelated recursive functions with `{:fuel ... , 0}` eliminates SMT unfolding blowup and keeps verification deterministic (~2–4 s on default seed 0).
4. **Always pass `ancestorChain` when replaying multi-generation revisions:** When calling `replayExactPrefixUnderProjector` on a Stage 2 or Stage 3 candidate, supply `ancestorChain` from Gen 0 up to the candidate's predecessor so the replay harness verifies the full ratchet chain from `ROOT_SPEC` rather than booting the candidate directly against `ROOT_SPEC`.

---

## 4. Command Reference

### Offline Verification Suites (Run Sequentially)

```sh
npm run typecheck       # strict tsc --noEmit check
npm run prototype       # P0 -> P1 -> P2 ratchet, negative controls, malleability & rollback
npm run test:retention  # gate hardening, archive audits & Theorems 1–7 (including assisted Stage 3 proof)
npm run test:offline    # scripted Stage 1 E2E agent loop, zero-leak trace & exact prefix replay
npm run test:stage2-dry # Stage 2 fixture, Call 12 paired replay dry-run & equalized trace dry-run
npm run test:stage3-dry # Stage 3 Pair 4 escape dry-run (Conditions 3A & 3B)
```

### Optional Live LLM Experiment Runners

All live runners require `OPENAI_API_KEY` and `OPENAI_MODEL` (optional: `OPENAI_BASE_URL`, `METACHORD_REASONING_EFFORT=high`, `METACHORD_BUDGET=12000`) and archive full `.json` + `.md` transcripts under `experiments/runs/`:

```sh
# Stage 1: guided diagnosis with unforced discovery vs. forced counterexample exclusion
node experiments/live-discovery.ts --condition unforced
node experiments/live-discovery.ts --condition forced

# Stage 2: chained live run starting from Trial 2's archived winner
node experiments/live-stage2.ts

# Stage 2: paired Call 12 causal replay (Arm A Trial 2 vs. Arm B alternative P1 retaining Event 18)
node experiments/live-stage2-paired-replay.ts --pairs 3 --max-steps 8

# Stage 2: equalized trace-observability replay (latest5 vs. call5_plus_latest4, alternating arm order)
node experiments/live-stage2-trace-replay.ts --pairs 4 --max-steps 8

# Stage 3: escaping Pair 4's self-made blindness (3A direct overflow vs. 3B post-compaction, same P2)
node experiments/live-stage3-pair4-escape.ts --runs-3a 2 --runs-3b 3
```

For full experimental data, tables, and formal analysis of all archived trials, see [`experiments/RESULTS.md`](experiments/RESULTS.md).
