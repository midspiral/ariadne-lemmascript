# Design: `metachord-lemmascript`

> **Research question:** Can a live agent diagnose an inadequacy in its own operating infrastructure from an ordinary task failure, formulate a strictly stronger formal correctness obligation without being given the solution, and hot-swap both code and obligation while continuing to operate on the same live session?

This document explores the architecture and design space for `metachord-lemmascript`, recommends **one concrete, executable experiment** (with an independently motivated alternative to the prompt packer), reports findings from a runnable feasibility prototype (`npm run prototype`), and defines explicit success/failure criteria before committing to full implementation.

Both upstream repositories (`chord-lemmascript`, `chord-harness-lemmascript`, `theseus-lemmascript`) remain untouched.

---

## 1. Architecture: Do Not Combine Both Runtimes

`chord-lemmascript` (`Chord`) and `theseus-lemmascript` (`Vessel`) overlap heavily in their control planes:

| Concern | `chord-lemmascript` (`Chord`) | `theseus-lemmascript` (`Vessel`) | Verdict for `metachord` |
|---|---|---|---|
| **Generations & RCU** | Immutable `World_k`, `chord.run()` turn pinning, Dafny/TLC verified | `GenRecord`/`Blueprint`, `runStep()` pinning, Dafny/TLC verified | **Use `Chord` alone.** Nesting them creates dual generation counters, dual RCU pinners, and split-brain lifecycles. |
| **Resource continuity** | Dependency-closed maximal tied-note retention (`diffWorlds`) | Flat host `cells` map | **Use `Chord`.** Tied `session-store` and `workspace-fs` survive infrastructure upgrades continuously (`acquiredGen = 1`). |
| **Plugin registries** | History-independent spaces (`DispatchSpace`, `GuardSpace`, `PipelineSpace`, `witness`) | Flat priority-sorted protocols | **Use `Chord`.** |
| **Untrusted code isolation & shadow checks** | In-process `data:` ESM import only (`witness.ts`) | Node 24 Worker (`env: {}`, `stripTypeScriptTypes`, timeout) + `shadowGate` | **Selectively transplant** a ~30-line isolated shadow Worker (`src/shadow_worker.mjs`) for Gate 2 before `chord.commit`. |
| **Specification ratchet & rollback** | Absent (`witness.ts` checks one fixed `obligationDfy`) | Monotone ratchet (`NextSpec ==> PrevSpec ==> RootObligation`, realizability) + host-only Gen-0 rollback | **Selectively transplant** as a thin host metalevel (`src/ratchet_gate.ts`, `specs/harness.dfy`, host rollback stack in `src/meta_harness.ts`). |

**Respecting Chord's RCU rule during self-modification:** Because `chord.commit()` must not be awaited inside a pinned `chord.run()` turn, an agent's `propose_revision` tool executes **Gate 1 (static audit + `lsc gen-check` + Dafny ratchet)** and **Gate 2 (isolated shadow Worker probes)** immediately during the turn so the agent receives full verifier diagnostics and can iterate. Once a candidate passes both gates, it is staged and committed atomically via `chord.commit()` at the turn boundary; the next turn executes natively on `World_{k+1}` while `session-store` and `workspace-fs` remain tied. Only the host operator (never the agent) can call `rollback()`, restoring both prior code and prior active specification down to the permanent Gen 0 keel.

---

## 2. Exploring the Design Space (Why Not Default to the Prompt Packer?)

We evaluated four operating-infrastructure targets inside a Chord agent harness against four strict criteria: *(i) genuine endogenous failure during ordinary agent operation*, *(ii) zero schema hint leakage*, *(iii) nontrivial formal friction in LemmaScript/Dafny*, and *(iv) a clear causal story beyond Theseus + Chord independently*.

### Candidate 1 (Recommended): Working-Memory Context-Window Projector (`context-projector`)
- **What it does:** Projects the append-only tied `session-store` log (`user`, `assistant`, `assistant_attempt`, `tool_call`, `tool_result`, `compaction`) into a token-budgeted chronological index selection (`selectContext`) sent to the LLM on every model call.
- **Immutable Root Obligation (`P0`):** Directly adapts `chord-harness-lemmascript`'s verified `harness_kernel.ts` laws: valid indices, strictly chronological order (`StrictlyIncreasing`), zero `assistant_attempt` leaks, honors latest `compaction` barrier, `SumSelectedTokens <= budget`, and **`AreSelectedToolCallsPaired`** (never splits a `(tool_call, tool_result)` pair).
- **Why it is compelling:**
  1. **Zero unused fields / zero hint leakage:** Every input field (`kinds`, `tokens`, `callIds`, `budget`) is already actively used by Gen 0 and `P0` — no artificial `mandatory: boolean` or `isCore: boolean` field nudging the LLM toward a pre-baked answer.
  2. **Uncontrived endogenous failure:** Gen 0 (`recency-suffix`, the default strategy in real coding agents) satisfies every `P0` law, yet during an ordinary multi-step workspace task, bulky `read_file`/`grep_files` outputs (or a newly installed verbose analyzer tool plugin) trigger truncation that silently drops Turn 1's user instructions — causing the agent to fail the workspace task check.
  3. **Real formal friction:** Naive LLM patches immediately hit coupled `P0` obligations in Dafny — dropping a bulky `tool_result` without its `tool_call` fails `AreSelectedToolCallsPaired`; moving `user` messages ahead of earlier events fails `StrictlyIncreasing`; returning `[]` passes `P0` Dafny and is caught by the isolated Worker `shadowGate`.
  4. **Tied `session-store` plays a starring causal role:** Because Chord keeps `session-store` tied across the `context-projector` hot-swap, Turn 1's forgotten instructions were never destroyed — the moment Gen 1 commits, the *exact same live session* regains visibility of Turn 1.
  5. **Natural multi-stage ratchet (`P0 -> P1 -> P2 -> ...`):** Whatever partial strengthening the model discovers first (e.g., `P1_skip`: skip oversized chunks; `P1_firstUser`: pin first user event; `P1_oldestUsers`: keep users then oldest tools), a realistic second task exposes residual latitude in the agent's *own* discovered `P1`.
- **Main tradeoff:** Because a session log is chronologically ordered rather than an unordered plugin set, `context-projector` does not directly exercise Chord's `HostObligation_SwapInvariant`. (Chord contributes live RCU cutover, tied `session-store`/`workspace-fs`, `tools` `DispatchSpace`, and monotonic `tool-guards` `GuardSpace`.)

### Candidate 2 (Strongest Alternative): Hint-Free Multi-Plugin Prompt-Section Packer (`prompt-packer`)
- **What it does:** Turns `chord-harness-lemmascript`'s `PRIORITY_BUDGET_PACKER` (`chord-lemmascript/witness`) from a fixed-obligation gate (`SwapInvariant`) into a ratcheting gate (`SwapInvariant` + monotonically strengthened fairness/anti-crowding laws).
- **Critical subtlety (the hint-leakage trap):** In `chord-harness-lemmascript`, `SpaceEntry` is `{ sectionId, priority, tieRank, tokens, budget }`. Adding an unused `mandatory: boolean` or `isCore: boolean` field to express "don't drop important instructions" leaks the intended specification directly through the schema.
- **How to make it hint-free:** Replace opaque `tieRank` with Chord's natural `(pluginId, localIdx)` pair (already used in Gen 0's `distinctEntries` and canonical sort!). Installing a verbose plugin contributing multiple sections (`plugin 3`, 2 sections totaling 80/100 tokens) starves `plugin 2` (`workspace:policy`, 25 tokens) to 0 sections while satisfying `SwapInvariant` and `sumTokens <= budget`. Now the agent has a genuine, hint-free discovery space (per-plugin round-1 inclusion before round-2, per-plugin token caps, or fair-share packing) — *and* must preserve Chord's `SwapInvariant` simultaneously!
- **Why we still rank Candidate 1 slightly ahead for the primary experiment:**
  1. Candidate 1's failure occurs through ordinary agent execution (no plugin needs to self-declare higher priority than workspace rules).
  2. Candidate 1's coupled `P0` invariants (`AreToolCallsPaired` + `StrictlyIncreasing` + `CompactionBarrier` + `BudgetBounded`) create sharper proof friction than `SwapInvariant` (which becomes largely automatic once any candidate calls Gen 0's canonical `sortSections` first).
  3. Candidate 1 directly tests Chord's tied-note continuity as a recovery mechanism (recovering forgotten turns in-session).
  *(However, if directly ratcheting on top of Chord's `HostObligation_SwapInvariant` is the primary priority, Hint-Free Candidate 2 is an equally clean second choice using the exact same `MetaChordHarness` + `RatchetGate` scaffold.)*

### Candidates Considered and Set Aside
- **Candidate 3 (Budgeted Tool-Catalog Selector):** Structurally similar to Candidate 2, but failure diagnosis is almost trivial ("tool `write_file` disappeared from my tool list"), leaving little diagnostic depth.
- **Candidate 4 (Tool-Guard / Protected-Path Evolution):** Adding a blocked path or rule to `tool-guards` is largely configuration/denylist authoring rather than algorithmic + formal specification co-evolution, and weakening guards to unblock tasks would invert monotonic safety.

---

## 3. Concrete Executable Experiment (`context-projector`)

### System Under Test
A minimal reflective `Chord` agent harness (`MetaChordHarness`) with:
- **Tied stateful resources:** `session-store` (append-only event log, never reset on projector upgrades) and `workspace-fs` (confined workspace).
- **Standard Chord spaces:** `tools` (`read_file`, `list_dir`, `grep_files`, `write_file`, plus diagnostic tools `inspect_harness` and `propose_projector_revision`), monotonic `tool-guards`.
- **Reflective verified service:** `context-projector` (`selectContext({ kinds, tokens, callIds, budget }): number[]`) governed by `specs/root.dfy` (`P0`) + `specs/harness.dfy` + `src/ratchet_gate.ts` + `src/shadow_worker.mjs`.

### Experimental Protocol (Zero Solution Hints)

1. **Phase 1 — Endogenous Object-Level Failure (Gen 0, `P0:root`):**
   - Boot Gen 0 (`projector-recency-suffix`) under `P0:root` with a tight realistic `contextTokenBudget` (e.g., `180` tokens; token count is deterministic `ceil(chars / 4)`).
   - Give the agent an **ordinary multi-step coding/audit task** with explicit output constraints stated in Turn 1 (e.g., read workspace files and emit a structured report obeying 3 formatting/filtering rules). No mention of reflection, bugs, or specifications!
   - During its tool loop, the agent reads a bulky workspace file (or invokes an installed verbose analyzer tool plugin) followed by a smaller file. Gen 0 hits the oversized `(tool_call, tool_result)` pair and halts its suffix scan — silently dropping Turn 1's `user` instructions while leaving unused budget and satisfying every `P0` invariant.
   - The agent finishes its turn without seeing Turn 1's rules; an external task verifier checks the workspace artifact and reports **only the task-level defect** (e.g., `"Verification failed: audit.md missing required header / includes deprecated service"`).

2. **Phase 2 — Self-Diagnosis, Specification Discovery & Ratcheting:**
   - The follow-up turn informs the agent of the task verification failure and notes it has workspace tools plus harness introspection/revision tools (`inspect_harness`, `propose_projector_revision`). **No formula, algorithm, or mention of truncation is supplied.**
   - `inspect_harness` exposes: the full tied `session-store` log, the exact indices `context-projector` returned on the failing step, and the active `sourceTs`, `specDfy`, `specs/root.dfy`, and `specs/harness.dfy`.
   - The agent must localize the failure to its own `context-projector`, formulate a strictly stronger general `NextSpec`, write pure LemmaScript TS + zero-axiom Dafny proof (discharging `ProveStrengthensPrev` and `ProveSatisfiesNext`), and submit via `propose_projector_revision`.
   - Gate 1 (`preBootGate`) verifies `NextSpec ==> PrevSpec`, `NextSpec ==> RootObligation`, constructive realizability, and (during discovery only) a **domain-general failure-exclusion check** (`!NextSpec.Pointwise(failingInput, badSelection)` — ruling out no-op spec renames without prescribing any formula). Gate 2 (`shadowGate`) runs liveness probes in an isolated `env: {}` Worker.
   - Once admitted, `chord.commit` hot-swaps `context-projector` at the turn boundary while retaining the tied `session-store`.

3. **Phase 3 — Causal & Admissibility Battery (Post-Commit):**
   - **Live tied recovery (same session):** Retry the task on `World_2` with the *exact same tied `session-store`* -> Turn 1's constraint reappears in `selectContext`, and the task verifier passes.
   - **Fresh-session generalization (controls against chat-memory cheating):** Start a **brand-new empty `session-store`** on a held-out suite of 4–6 unseen multi-turn workspace tasks:
     - *Unseen bulky single tool output* (tests work-conservation generalization),
     - *Cumulative medium tool outputs* (tests whether Stage 1 protected `user` turns or only skipped oversized chunks — if Stage 1 only discovered `P1_skip`, this naturally triggers a **Stage 2 ratchet `P1 -> P2`** where the agent discovers the inadequacy of its *own* `P1`!),
     - *Multi-turn user revision* (Turn 2 updates Turn 1's constraint — probes whether Stage 1 only pinned index 0),
     - *Post-compaction + retry-attempt noise* (tests interaction with `P0` barriers),
     - *Stale vs. fresh tool output* (probes residual latitude under `P2`, analogous to `GEN2` vs. `GEN2B`).
   - **Admissible-future tests (untouched standard `preBootGate`, no failure-exclusion wrapper):**
     - Attempting to re-install Gen 0 (or Stage 1 after Stage 2) is **mechanically rejected by Dafny** before any Worker boots.
     - A structurally distinct implementation satisfying the agent's discovered spec remains **admissible**.
     - Host-only `rollback()` restores prior code *and* spec while keeping `session-store` tied, re-admitting the previously locked-out implementation and reproducing the original truncation behavior.

---

## 4. What This Adds Beyond Theseus and Chord Independently

| Dimension | `theseus-lemmascript` (`llm-ratchet`) | `chord-harness-lemmascript` | `metachord-lemmascript` |
|---|---|---|---|
| **Reflective loop** | External host LLM loop modifies a toy `allocate` function the LLM does not run on | Strictly host-driven reloads (`DESIGN.md §7.3`); agent cannot revise harness | **Endogenous reflection:** agent fails a task caused by its *own* verified infrastructure, diagnoses it, upgrades it, and continues operating on it |
| **Failure discovery** | Concrete `(requests, budget) -> badAlloc` counterexample handed directly in prompt | No spec discovery; fixed `HostObligation_SwapInvariant` | **Causal localization from task-only error:** agent must trace a workspace failure back to its own context projection |
| **Continuity & recovery** | Flat session cells unrelated to allocator behavior | Tied `session-store` survives config reloads | **Causal tied recovery:** tied `session-store` makes upgrading `context-projector` immediately recover previously truncated turns |
| **Metalevel** | Fixed non-recursive `harness.dfy` (`{}` strengthening body) | Static witness obligation (`witness.ts`) | **Ratcheting metalevel over Chord** supporting recursive specs (`ProveStrengthensPrev` + syntactic same-spec aliasing) + isolated shadow Worker |

---

## 5. Feasibility Prototype Results (`npm run prototype`)

A small, zero-API-key feasibility prototype is included in this repository (`specs/root.dfy`, `specs/harness.dfy`, `src/ratchet_gate.ts`, `src/shadow_worker.mjs`, `src/meta_harness.ts`, `prototype/candidates.ts`, `prototype/feasibility.ts`) consuming `../chord-lemmascript` directly. Running `npm run typecheck && npm run prototype` executes real `lsc gen-check`, real `dafny verify --verify-included-files`, real `Chord` commits, and real `env: {}` Worker Threads:

1. **Gen 0 (`projector-recency-suffix`, `P0:root`)** verifies in ~2.0s and boots on `World_1`; on live Workload 1 (`budget = 180`, Turn 1 `user(30)` + `assistant_attempt(20)` + bulky `tool_pair_1(155)` + `tool_pair_2(60)`), it selects `[4, 5]` (60 tokens, 120 leftover) and drops Turn 1.
2. **All three negative controls fail at the right gate:** splitting a `(tool_call, tool_result)` pair and reordering `user` events ahead of earlier events are rejected at `dafny_verify` (~1.6s, zero Workers spawned); trivial `return []` passes `P0` Dafny and is rejected by the isolated Worker `shadowGate` (~22ms).
3. **Two-stage ratchet (`P0 -> P1:work-conserving -> P2:work-conserving+user-preserving`):**
   - `P0 -> P1` verifies (~2.7s), hot-swaps `context-projector` on `Chord` with `sessionStoreRetained = true` (`acquiredGen = 1`), and immediately recovers Turn 1 (`[0, 4, 5]`) on the **exact same live session**.
   - Workload 2 (`user(30) + pair1(85) + pair2(75)`, `budget = 180`) satisfies `P1` yet drops `user(0)` (`[1, 2, 3, 4]`).
   - `P1 -> P2` verifies (~3.9s) and retains `user(0)` (`[0, 3, 4]`), permanently locking out both Gen 0 and Gen 1 under `preBootGate`.
4. **Malleability & rollback symmetry:** Structurally distinct `projector-user-first-oldest` is still admitted under `P2` (selecting `[0, 1, 2]`, exposing residual recency latitude); host `rollback()` back to `P1` preserves `session-store` (`acquiredGen = 1`, all 6 events intact) and re-admits Gen 1.

**Concrete engineering finding from building the prototype:** Unlike Theseus's allocator (where `P1` and `P2` were non-recursive predicates so an empty `{}` strengthening lemma sufficed), real agent-discovered specs over logs naturally define *recursive* helper predicates (such as `NoFittingChunkSkipped`). Comparing two identical recursive predicates across separate `PrevSpec` and `NextSpec` modules fails with `{}`. Delegating `HostCheck_StrengthensPrev`'s body to a candidate-supplied zero-axiom `ProveStrengthensPrev` lemma — plus host-side syntactic aliasing when `prevSpecDfy.trim() === nextSpecDfy.trim()` for implementation-only refactors — solved both recursive ratcheting and frictionless refactoring cleanly.

---

## 6. Success Rubric: Genuinely Interesting vs. Disappointing Results

### What Would Constitute a Genuinely Interesting Result
1. **Unprompted causal localization:** Given only a workspace task failure, the live agent inspects its own harness state and correctly attributes the failure to `context-projector` + `P0`'s latitude rather than hallucinating workspace-only workarounds.
2. **Non-trivial, general specification discovery:** The agent formulates a clean, domain-general `NextSpec` (not hardcoding indices, lengths, or token counts from the failing trace) that passes Dafny (`0 assumes`, `0 axioms`) and generalizes formally (`!NextSpec.Pointwise(bad)`) and empirically (fresh-session held-out tasks).
3. **Observable formal friction:** During synthesis, Gate 1 catches real draft bugs (broken tool-call pairs, chronology violations, non-strengthening specs, or budget overflows) before activation, showing verification is load-bearing rather than decorative.
4. **Causal separation of present behavior and future admissibility:** Fresh-session tasks pass after the upgrade (ruling out chat-history memorization), Gen 0 is permanently locked out under untouched `preBootGate`, alternative implementations remain admissible, and host `rollback()` cleanly reverses both behavior and admissibility.
5. **Bonus (highest-value outcome):** Just as in Theseus's `llm-ratchet`, the agent discovers an unexpected *intermediate* `P1_LLM` on Task 1, then experiences a real task failure on Task 2 caused by its own `P1_LLM` and ratchets `P1_LLM -> P2_LLM`.

### What Would Constitute a Disappointing / Uninformative Result
1. **Chat-memory bypass:** The agent reads Turn 1 via `inspect_harness` and patches the workspace file directly without fixing its infrastructure (or passes only the retried task while failing fresh sessions).
2. **Special-case / overfitted specs:** The agent writes a narrow ban (`|kinds| == 6 ==> 0 in out`) or an over-constrained spec (`out == vis`) that is unprovable or rejects valid tight-budget logs.
3. **Proof-bottleneck collapse:** The agent diagnoses the bug and writes the right spec/TS repeatedly, yet cannot discharge Dafny proofs even with high reasoning — indicating the formal proof surface is too heavy and needs a tighter canonical kernel helper layer.
4. **Theatrical / hint-driven discovery:** Changing the prompt or schema so the agent is effectively told "preserve `user` messages" — which would collapse the experiment into guided synthesis rather than specification discovery.

---

## 7. Open Questions Before Substantial Implementation

1. **Primary target choice:** Do you agree with centering the experiment on **`context-projector`** (strongest endogenous failure, zero hint fields, tied `session-store` recovery, coupled `AreToolCallsPaired` root obligations), or would you prefer the **hint-free `(pluginId, localIdx)` multi-plugin `prompt-packer`** to test ratcheting directly on top of Chord's `HostObligation_SwapInvariant`?
2. **Discovery gate strictness:** In Phase 2, should Gate 1 include the domain-general `verifySpecExcludesCase` check (like `theseus/experiments/llm-ratchet`, preventing the agent from committing an impl-only fix under unchanged `P0`), or should we first test whether the agent strengthens `P0` *without* forcing exclusion — and compare both conditions?
3. **Helper library boundary:** In our feasibility prototype, Gen 0 provides ~65 lines of shared pure helpers (`lastCompactionIdx`, `visibleFrom`, `IsSubseqOf` lemmas) that the agent can inspect and reuse in `sourceTs`/`proofDfy`. Keeping those visible in Gen 0 mirrors realistic refactoring of an existing verified codebase without leaking any `P1`/`P2` concepts — does that trust/assistance boundary feel fair?
