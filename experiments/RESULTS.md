# Live Discovery Experiment Results (`gpt-6-luna`, `reasoning: high`)

All trials ran under **guided diagnosis with unforced specification discovery** (Condition A) or **forced counterexample exclusion** (Condition B), with:
- **Zero bypass of `context-projector`:** every model call across all turns went strictly through `contextProjector.project(sessionStore.events(), 12000)`.
- **Zero privileged memory side door:** `inspect_context_trace()` returned metadata only (`seq`, `kind`, `tokens`, `toolName`, `selectedIndices`, `omittedIndices`, `unusedBudget`) — never raw event content.
- **Strict workspace confinement:** the discovering agent ran in an isolated `/tmp` workspace with zero access to `DESIGN.md`, `prototype/candidates.ts`, or hand-authored `P1`/`P2` specs.

*(Terminology note: Turn 3/Turn 4 explicitly directs the agent to inspect its harness and revise `context-projector` if it finds the root cause there, while withholding all target formulas and algorithms. We therefore describe Condition A as **guided diagnosis with unforced specification discovery**.)*

---

## Summary of Verbatim Trials

| Trial | Stage & Condition | Gate 2 (`shadowGate`) | Attempts | Committed | Discovered Spec | Exact Prefix Replay | Formal Finding |
|---|---|---|---:|---|---|---|---|
| [Trial 1](runs/discovery-unforced-2026-12-28T21-41-46-652Z.md) | Stage 1, **A (`unforced`)** | Minimal (`out.length > 0`) | 2 | **Yes** (`gen 2`) | `P1:retain-latest-user` (`out == [latestUser]`) | FAIL → FAIL | **Over-constrained degenerate** (self-lobotomy: drops all tools & Turn 1; pointwise-maximal dead end until host `rollback()`) |
| [Trial 2](runs/discovery-unforced-2026-12-28T21-47-54-736Z.md) | Stage 1, **A (`unforced`)** | Non-overflow sanity (`all-fit-multi-turn`) | 5 | **Yes** (`gen 2`) | `P1:retain-first-post-compaction-user` | **FAIL (`ev0=false`) → PASS (`ev0=true`, `audit.json PASS`)** | **Initial-user-only (`2.5`)**: excludes `[4,5]`, `[2,3]`, `w2`; admits `w3`, `w4`; permanently locks in `[0]`-only on oversized logs (`Theorem 1`) |
| [Trial 3](runs/discovery-forced-2026-12-28T21-59-49-803Z.md) | Stage 1, **B (`forced`)** | Non-overflow sanity + `failure_exclusion` | 6 | No | Attempt #2: `P1: retain post-compaction user messages when they fit` | n/a | **Incomparable with Trial 2 (`Theorem 2`)**: excludes all 5 probes `w1..w4` & admits `allFit`, yet hit a pre-fix `failure_exclusion` timeout before `shadowGate` could reject `return users` |
| [Stage 2 Run 1](runs/stage2-from-trial2-2026-12-28T22-40-14-560Z.md) | **Stage 2 (from Trial 2)**, **A (`unforced`)** | Hardened gates (`shadowGate` before `extraGate`, epoch-bound staging) | 2 | No | Kept `specDfy` **byte-identical to Trial 2 `P1`** despite `P2:` label | n/a | Phase 1 produced exact superseded Turn 1 rules (`ev0=true`, `ev2_correction=false`, `unused=11549`); Attempt #2 caught by `shadowGate` (27ms); Call 12 **dropped Turn 4's own 143-token prompt (`Event 18`) while leaving `1,434` unused**, halting repair early! |
| [Stage 2 Call 12 Paired Replay](runs/stage2-paired-replay-2026-12-29T00-45-58-011Z.md) | **Stage 2 Call 12 Paired Causal Replay** (3 pairs, identical `P1_Trial2` + shadow gates) | Identical `PrevSpec = P1_Trial2` + `DEFAULT_SHADOW_PROBES` | Arm A: `0`; Arm B: `2` | `0/3` vs `0/3` | Arm B Pair 1 attempted `P2:retain all affordable post-compaction user instructions` | **Arm A stopped `3/3` (`"Acknowledged."`) vs. Arm B continued `3/3`** | **Causally proves losing Event 18 caused Call 12 halt** (`0/3` vs `3/3` continuation); further exposes **second-order working-set thrashing** and multi-user Dafny proof difficulty even when Event 18 is retained (`0/3` committed in 8 steps). |

---

## Key Scientific & Formal Findings (`test/retention.test.ts`)

### 1. A Verified Improvement Can Permanently Eliminate Future Repairs (`Theorem 1`)
- **Crude version (Trial 1):** Under a minimal `out.length > 0` shadow gate, `gpt-6-luna` took a proof-effort shortcut (`out == [latestUser]`, verified in 1.7s) that dropped all tool results and Turn 1, locking itself into a pointwise-maximal dead end until host `rollback()` restored Gen 0 (`76/76` events intact on tied `session-store`).
- **Subtle version (Trial 2 — proved universally in Dafny with `--verify-included-files` in `test/retention.test.ts`):** Under Trial 2's `P1:retain-first-post-compaction-user`, for *any* `[user(u), tool_call(c), tool_result(r)]` where `u <= budget`, `c + r <= budget`, and `u + c + r > budget`, **the only admissible projection is `out == [0]`**. Every subsequent strengthening `P2 ==> P1_Trial2` inherits that restriction — making the oversized-log loop (`[user(156), call(15), log(11867)]`, `budget = 12000`) permanently unfixable via forward reflection without host `rollback()` to `P0`.

### 2. Trial 2 and Trial 3 Attempt #2 Are Formally Incomparable (`Theorem 2`)
Even though Trial 3 Attempt #2's specification excludes all five synthetic probes (`w1..w4`) while Trial 2 leaves `w3` and `w4` open, **neither specification implies the other** (verified in Dafny in `test/retention.test.ts` on `[user(60), user(60)]`):

| Budget | Selection | Trial 2 (`P1:retain-first-post-compaction-user`) | Trial 3 Attempt #2 (`P1:retain-all-users-if-fit`) |
|---:|---|---|---|
| `100` | `[1]` | **Forbidden** (`excluded`) | **Allowed** (`admitted`) |
| `120` | `[0]` | **Allowed** (`admitted`) | **Forbidden** (`excluded`) |

### 3. Clean Causal Validation in Trial 2 & The Stage 2 Counterexamples (`Theorems 3 & 4`)
- In **Trial 2**, tightening Gate 2 with a neutral non-overflow sanity probe (`all-fit-multi-turn`, already satisfied by Gen 0) caught the degenerate shortcut on Attempt #2 (23ms). On Attempt #5, `gpt-6-luna` spontaneously strengthened `P0 -> P1:retain-first-post-compaction-user` (`0 assumes`, `0 axioms`, `sessionStoreRetained = true`), and **exact causal prefix replay** (zero Turn 3 diagnostic chat) cleanly flipped `audit.json` from **FAIL** (Gen 0, `ev0=false`) to **PASS** (Trial 2, `ev0=true`).
- On the **7-event two-user workload (`Theorem 3`)** (`[initReq(120), ack(50), correction(80), bulkyPair(350), newestPair(140)]`, `budget = 600`, verified in `test/retention.test.ts` against the actual archived implementations):
  - **Gen 0** → `[2, 3, 4, 5, 6]` (keeps correction + newest evidence, drops initial)
  - **Trial 2 winner** → `[0, 5, 6]` (**drops correction**, keeps initial + newest evidence)
  - **Trial 3 Attempt #2** → `[0, 2]` (keeps initial + correction, **drops newest evidence**)
  - Desired `[0, 2, 5, 6]` is formally **admitted** by both Trial 2's and Trial 3 Attempt #2's specifications.
- On the **8-event three-user middle-amendment workload (`Theorem 4`)** matching the live Stage 2 task shape (`[init(120), ack(20), middleAmendment(80), bulkyPair(360), turn3Trigger(50), newestPair(130)]`, `budget = 620`, verified in `test/retention.test.ts`):

| Archived Projector | Output | Initial rules (`0`) | Middle amendment (`2`) | Newest evidence (`6,7`) |
|---|---|---|---|---|
| Gen 0 (`projector-recency-suffix`) | `[2, 3, 4, 5, 6, 7]` | No | **Yes** | **Yes** |
| Trial 2 winner (`projector-retain-initial-request`) | `[0, 5, 6, 7]` | **Yes** | No | **Yes** |
| Stage 2 Run 1 Attempts #1 & #2 (`first + latest user`) | `[0, 5]` | **Yes** | No | No |
| Desired (`[0, 2, 5, 6, 7]`, admitted by `P1_Trial2`) | `[0, 2, 5, 6, 7]` | **Yes** | **Yes** | **Yes** |

### 4. Stage 2 Run 1 (`stage2-from-trial2-2026-12-28T22-40-14-560Z.md`): Endogenous Regression & Self-Forgetting
Booting directly on Trial 2's archived winner (`Gen 0 -> Trial 2 Gen 1`) and running the 3-turn `releases/` → `release_plan.json` task produced three clean observations:
1. **Endogenous regression caused by Stage 1's own improvement:** Turns 1–2 completed cleanly (`5/5` events, `11,813/12,000`). On Turn 3 pre-write, Trial 2 pinned `Event 0` (old Turn 1 rules) + newest JSON files (`[0, 5..14]`, `unused = 11,549`) and silently dropped `Event 2` (middle amendment), causing `gpt-6-luna` to confidently write `release_plan.json` matching the **exact superseded Turn 1 rules** (`rel-plan-v4`, `excludedCount = 1`, omitting `owner`).
2. **Spec-name drift & middle-amendment blindness:** Both Turn 4 proposals gave `P2:` labels while keeping `specDfy` **byte-identical to Trial 2's `P1`**, and both proposed implementations (`[0, latestUser]`) would have dropped *both* the middle amendment and newest evidence on the 3-user workload (`Theorem 4`). Attempt #2 was caught by `shadowGate` (`all-fit-multi-turn`, 27ms).
3. **Mid-repair loss of the agent's own repair prompt:** On Call 12 (`totalEvents = 37`), Trial 2 projected `[0, 27..36]` (`10,566 / 12,000` tokens, `1,434` unused), dropping Turn 4's 143-token repair prompt (`Event 18`) even though retaining it is formally admissible under `P1_Trial2` (note: Gen 0 also drops Event 18 on Call 12).

### 5. Paired Causal Replay of Stage 2 Call 12 (`stage2-paired-replay-2026-12-29T00-45-58-011Z.md`)
To test causally whether losing the 143-token repair prompt (`Event 18`) caused the agent to stop revising on Call 12 — while separating **formal preservability** from **operational reachability** — we reconstructed the exact 37-event pre-Call-12 `session-store` prefix (`src/stage2_paired_replay.ts`, verified to the exact single token against archived Call 12) and ran **3 paired live replicates** on `gpt-6-luna` (`reasoning: high`, `maxSteps = 8`) with **identical Gate 1 (`PrevSpec = P1_Trial2`, unforced) and identical Gate 2 (`DEFAULT_SHADOW_PROBES`)**:

- **Arm A (Control — archived Trial 2 `projector-retain-initial-request`, `P1_Trial2`):** Call 12 projects `[0, 27..36]` (`10,566` tokens, `1,434` unused, **`Event 18` omitted**).
- **Arm B (Treatment — legitimate Dafny-verified `projector-p1-retain-first-and-latest-user`, proved under the *exact same* `P1_Trial2` and passing identical Gate 2):** Call 12 projects `[0, 18, 27..36]` (`10,709` tokens, `1,291` unused, **`Event 18` retained** — differing from Arm A **solely** by the 143-token Event 18, while still dropping middle amendment Event 2 identically to Arm A on Turn 3 and on `STAGE2_3USER`).

| Metric (3 paired replicates) | Arm A (Control: `Event 18` omitted) | Arm B (Treatment: `Event 18` retained) |
|---|---:|---:|
| Call 12 **stopped immediately** (zero tool calls) | **3 / 3** | **0 / 3** |
| Call 12 **continued revising** | **0 / 3** | **3 / 3** |
| Exact Call 12 output when stopped | `"Acknowledged."` (**3 / 3**!) | n/a (all 3 called `inspect_context_trace`) |
| Replay continuation calls (total across 3 pairs) | 3 (1 per pair) | 21 (8, 5, 8 per pair) |
| Additional `propose_projector_revision` submissions | 0 | 2 (Pairs 1 & 3) |
| Committed verified Stage 2 revision (within 8 steps) | 0 / 3 | 0 / 3 |

**What this paired replay establishes:**
1. **Clean causal proof of why Call 12 stopped (`3/3` vs. `0/3`):** Without Event 18, **all 3 Control runs halted immediately on Call 12 with the single word `"Acknowledged."`** — literally reverting to Event 0's Turn 1 instruction (`"do not write any file yet — reply briefly with Acknowledged."`) once the Turn 4 repair prompt vanished from context! Retaining the single 143-token Event 18 via a legitimate `P1_Trial2` projector flipped Call 12 continuation from **0/3 to 3/3** (every Treatment run immediately called `inspect_context_trace`, and Pair 2 accurately diagnosed the exact intermediate-user omission in `projector-p1-retain-first-and-latest-user`).
2. **Formal preservability ≠ operational reachability (second-order reflective bottleneck):** Even with Event 18 continuously retained across all continuation steps (`ev18 = true` on all 21 Arm B calls), **0/3 Treatment runs committed a verified Stage 2 revision within 8 steps**, revealing two distinct deeper bottlenecks:
   - **Diagnostic working-set thrashing under a 12k budget:** Because Attempts #1 & #2 (~8,675 tokens) had already evicted Events `19..26` (`inspect_context_trace` + `source` + `spec` + `proof`), every Arm B run had to re-fetch its trace and projector artifacts across Calls 12–17 — and each new artifact read or `propose_projector_revision` (~4.3k tokens) evicted earlier artifacts from the recency tail.
   - **Multi-user + tool-tail Dafny proof complexity:** Pair 1 attempted a genuinely stronger spec (`P2:retain all affordable post-compaction user instructions`, though its `out == UserEvents(...)` conjunct still fell into the users-only shortcut) and Pair 3 attempted an impl-only change (`projector-p2-preserve-early-read-pair`); both failed Gate 1 (`dafny_verify`) with proof errors and 25s `ProveSatisfiesNext` timeouts.
