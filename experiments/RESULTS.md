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
| [Stage 2 Run 1](runs/stage2-from-trial2-2026-12-28T22-40-14-560Z.md) | **Stage 2 (from Trial 2)**, **A (`unforced`)** | Hardened gates (`shadowGate` before `extraGate`, epoch-bound staging) | 2 | No | Kept `specDfy` **byte-identical to Trial 2 `P1`** despite `P2:` label | n/a | Phase 1 produced exact superseded Turn 1 rules (`ev0=true`, `ev2_correction=false`, `unused=11549`); Attempt #2 caught by `shadowGate` (27ms); Step 6 **dropped Turn 4's own prompt under Trial 2's projector**, halting repair early! |

---

## Key Scientific & Formal Findings (`test/retention.test.ts`)

### 1. A Verified Improvement Can Permanently Eliminate Future Repairs (`Theorem 1`)
- **Crude version (Trial 1):** Under a minimal `out.length > 0` shadow gate, `gpt-6-luna` took a proof-effort shortcut (`out == [latestUser]`, verified in 1.7s) that dropped all tool results and Turn 1, locking itself into a pointwise-maximal dead end until host `rollback()` restored Gen 0 (`76/76` events intact on tied `session-store`).
- **Subtle version (Trial 2 — proved universally in Dafny in `test/retention.test.ts`):** Under Trial 2's `P1:retain-first-post-compaction-user`, for *any* `[user(u), tool_call(c), tool_result(r)]` where `u <= budget`, `c + r <= budget`, and `u + c + r > budget`, **the only admissible projection is `out == [0]`**. Every subsequent strengthening `P2 ==> P1_Trial2` inherits that restriction — making the oversized-log loop (`[user(156), call(15), log(11867)]`, `budget = 12000`) permanently unfixable via forward reflection without host `rollback()` to `P0`.

### 2. Trial 2 and Trial 3 Attempt #2 Are Formally Incomparable (`Theorem 2`)
Even though Trial 3 Attempt #2's specification excludes all five synthetic probes (`w1..w4`) while Trial 2 leaves `w3` and `w4` open, **neither specification implies the other** (verified in Dafny in `test/retention.test.ts` on `[user(60), user(60)]`):

| Budget | Selection | Trial 2 (`P1:retain-first-post-compaction-user`) | Trial 3 Attempt #2 (`P1:retain-all-users-if-fit`) |
|---:|---|---|---|
| `100` | `[1]` | **Forbidden** (`excluded`) | **Allowed** (`admitted`) |
| `120` | `[0]` | **Allowed** (`admitted`) | **Forbidden** (`excluded`) |

### 3. Clean Causal Validation in Trial 2 & The Stage 2 Regression (`Theorem 3`)
- In **Trial 2**, tightening Gate 2 with a neutral non-overflow sanity probe (`all-fit-multi-turn`, already satisfied by Gen 0) caught the degenerate shortcut on Attempt #2 (23ms). On Attempt #5, `gpt-6-luna` spontaneously strengthened `P0 -> P1:retain-first-post-compaction-user` (`0 assumes`, `0 axioms`, `sessionStoreRetained = true`), and **exact causal prefix replay** (zero Turn 3 diagnostic chat) cleanly flipped `audit.json` from **FAIL** (Gen 0, `ev0=false`) to **PASS** (Trial 2, `ev0=true`).
- Yet on the **7-event correction workload** (`[initReq(120), ack(50), correction(80), bulkyPair(350), newestPair(140)]`, `budget = 600`, verified in `test/retention.test.ts` against the actual archived implementations):
  - **Gen 0** → `[2, 3, 4, 5, 6]` (keeps correction + newest evidence, drops initial)
  - **Trial 2 winner** → `[0, 5, 6]` (**drops correction**, keeps initial + newest evidence)
  - **Trial 3 Attempt #2** → `[0, 2]` (keeps initial + correction, **drops newest evidence**)
  - Desired `[0, 2, 5, 6]` is formally **admitted** by both Trial 2's and Trial 3 Attempt #2's specifications.

### 4. Stage 2 Run 1 (`stage2-from-trial2-2026-12-28T22-40-14-560Z.md`): Two Emergent Reflective Phenomena
Booting directly on Trial 2's archived winner (`Gen 0 -> Trial 2 Gen 1`) and running a 3-turn task (`releases/` -> `release_plan.json`) requiring Turn 1 base rules + a Turn 2 user amendment + Turn 3 JSON evidence produced three clean observations:
1. **Endogenous regression caused by Stage 1's own improvement:** Turns 1–2 completed cleanly (`5/5` events, `11,813/12,000`). On Turn 3 pre-write, Trial 2 pinned `Event 0` (old Turn 1 rules) + newest JSON files (`[0, 5..14]`, `unused = 11,549`) and silently dropped `Event 2` (Turn 2 amendment), causing `gpt-6-luna` to confidently write `release_plan.json` matching the **exact superseded Turn 1 rules** (`rel-plan-v4`, `excludedCount = 1`, omitting `owner`).
2. **Spec-name drift vs. actual `specDfy` (impl-only repair under unforced Stage 2):** Under unforced Condition A on Turn 4, both proposals gave a `P2:` label in `specName` (`"P2: retain first and affordable latest user"`) while leaving `specDfy` **byte-identical to Trial 2's `P1`** (relying on syntactic same-spec aliasing rather than strengthening the formal contract). Attempt #1 hit a Dafny assertion error; Attempt #2 tried a degenerate impl shortcut and was immediately caught by the hardened `shadowGate` (`all-fit-multi-turn`, 27ms).
3. **Mid-repair self-forgetting under zero projector bypass:** After Attempt #1 and Attempt #2 consumed ~9,000 tokens in `session-store`, on Turn 4 Step 6 (`callSeq = 12`), Trial 2's `projector-retain-initial-request` projected `[0, 27..36]` — **dropping Turn 4's own user prompt (`Event 18`) while keeping Turn 1 (`Event 0`)**! Having forgotten its own Turn 4 repair instructions mid-repair, the model stopped iterating without committing.
