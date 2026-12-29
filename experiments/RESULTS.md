# Live Discovery Experiment Results (`gpt-6-luna` & `gpt-6-sol`, `reasoning: high`)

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
| [Stage 2 Call 12 Paired Replay (`gpt-6-luna`)](runs/stage2-paired-replay-2026-12-29T00-45-58-011Z.md) | **Stage 2 Call 12 Paired Replay** (3 pairs, `gpt-6-luna`, shared reconstructed prefix) | Identical `PrevSpec = P1_Trial2` + `DEFAULT_SHADOW_PROBES` | Arm A: `0`; Arm B: `2` | `0/3` vs `0/3` | Arm B Pair 1 attempted `P2:retain all affordable post-compaction user instructions` (`out == UserEvents`) | **Arm A stopped `3/3` (`"Acknowledged."`) vs. Arm B continued `3/3`** | Causally proves losing Event 18 caused Call 12 halt (`0/3` vs `3/3`); trace tool (`latest 5`) hid Call 5 from all 3 treatments. |
| [Stage 2 Run 2 (`gpt-6-sol`)](runs/stage2-from-trial2-2026-12-29T01-01-10-972Z.md) | **Stage 2 (from Trial 2)**, **A (`unforced`)**, `gpt-6-sol` (independent full live run) | Hardened gates | 0 | No | n/a | n/a | Independently reproduced self-forgetting via a different path: batched all 6 harness reads in Step 1 (`6,957/12,000`), then read `changelog_archive.log` (`11,531` tok) during diagnosis — evicting Turn 4's repair prompt (`Event 20`) on Call 12 and halting immediately with `"Acknowledged."`. |
| [Stage 2 Call 12 Paired Replay (`gpt-6-sol`)](runs/stage2-paired-replay-2026-12-29T01-02-27-168Z.md) | **Stage 2 Call 12 Paired Replay** (3 pairs, `gpt-6-sol`, shared reconstructed prefix) | Identical `PrevSpec = P1_Trial2` + `DEFAULT_SHADOW_PROBES` | Arm A: `0`; Arm B: `2` | `0/3` vs `0/3` | Pair 1 proposed non-degenerate `P2:retain-affordable-user-instructions` (`pickUsers` fails Gate 2); Pair 3 proposed skip-oversized impl (`P1_Trial2` spec; incompatible with Pair 1 spec, `Theorem 5`) | **Arm A stopped `3/3` (`"Acknowledged."`) vs. Arm B continued `3/3`** | Replicates `6/6` vs `0/6` causal separation on the shared Call 12 prefix; offline 60s/120s audit classifies Pair 1 as Gate-1 verified / Gate-2 rejected and Pair 3 as **Outcome 2** (times out unchanged at 120s; verifies only with human-assisted fuel-0 annotation). |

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

### 5. Paired Causal Replay of Stage 2 Call 12 Across Two Models ([`gpt-6-luna`](runs/stage2-paired-replay-2026-12-29T00-45-58-011Z.md) & [`gpt-6-sol`](runs/stage2-paired-replay-2026-12-29T01-02-27-168Z.md))
To test causally whether losing the 143-token repair prompt (`Event 18`) caused the agent to stop revising on Call 12 — while separating **formal preservability** from **operational reachability** — we reconstructed a shared 37-event pre-Call-12 `session-store` history (`src/stage2_paired_replay.ts`) and ran **6 paired live replicates** (**3 on `gpt-6-luna` + 3 on `gpt-6-sol`**, both at `reasoning: high`, `maxSteps = 8`) with **identical Gate 1 (`PrevSpec = P1_Trial2`, unforced) and identical Gate 2 (`DEFAULT_SHADOW_PROBES`)**:

- **Reconstruction scope & audit caveat:** Every event visible to the LLM on Call 12 (`Events 0, 18, 27..36`) is byte-for-byte verbatim from the workspace fixture, immutable metalevel (`root.dfy`, `harness.dfy`), Trial 2 spec, and archived Stage 2 Run 1 Attempts #1 & #2 (`10,566` vs. `10,709` tokens, exact single-event delta = `Event 18`). Because Stage 2 Run 1 predated full `sessionEvents` archival, earlier evicted assistant messages (`1`, `5`, `17`) and Call 7 trace metadata (`20`) were reconstructed; as the Reviewer's independent audit caught, Event 5 originally differed by 2 estimated tokens (`52` vs. `54`), shifting Call 5's reconstructed projection until corrected in `src/stage2_paired_replay.ts` (all 12 historical prefix calls and all 51 archived paired-replay projections are now audited in `test/retention.test.ts`). Crucially, all 6 paired trials share this reconstructed prefix, while the **independent full chained `gpt-6-sol` Run 2** ([stage2-from-trial2-2026-12-29T01-01-10-972Z.md](runs/stage2-from-trial2-2026-12-29T01-01-10-972Z.md)) provides independent live evidence of generality outside the shared prefix.
- **Arm A (Control — archived Trial 2 `projector-retain-initial-request`, `P1_Trial2`):** Call 12 projects `[0, 27..36]` (`10,566` tokens, `1,434` unused, **`Event 18` omitted**).
- **Arm B (Treatment — legitimate Dafny-verified `projector-p1-retain-first-and-latest-user`, proved under the *exact same* `P1_Trial2` and passing identical Gate 2):** Call 12 projects `[0, 18, 27..36]` (`10,709` tokens, `1,291` unused, **`Event 18` retained** — differing from Arm A **solely** by the 143-token Event 18, while still dropping middle amendment Event 2 identically to Arm A on Turn 3 and on `STAGE2_3USER`).

| Metric (shared reconstructed Call 12 prefix) | `gpt-6-luna` Arm A / Arm B (3 pairs) | `gpt-6-sol` Arm A / Arm B (3 pairs) | **Combined (6 pairs)** Arm A vs. Arm B |
|---|---:|---:|---:|
| Call 12 **stopped immediately** (zero tool calls) | `3/3` vs `0/3` | `3/3` vs `0/3` | **`6 / 6` vs. `0 / 6`** |
| Call 12 **continued revising** | `0/3` vs `3/3` | `0/3` vs `3/3` | **`0 / 6` vs. `6 / 6`** |
| Exact Call 12 output when stopped | `"Acknowledged."` (`3/3`) | `"Acknowledged."` (`3/3`) | **`"Acknowledged."` (`6 / 6`)** |
| Total replay calls | `3` vs `21` | `3` vs `24` | `6` vs `45` |
| Additional `propose_projector_revision` attempts | `0` vs `2` | `0` vs `2` | `0` vs `4` |
| Committed verified Stage 2 revision (within 8 steps) | `0/3` vs `0/3` | `0/3` vs `0/3` | `0/6` vs `0/6` |

**What the paired replays + independent `gpt-6-sol` Run 2 establish:**
1. **An implementation can determine whether an agent even attempts to reach an admissible future (`6/6` vs. `0/6`):** Two implementations satisfy the *exact same* verified `P1_Trial2` contract, yet under Arm A all 6 Control runs halted immediately on Call 12 by replying **`"Acknowledged."`** (reverting to Event 0 once Event 18 vanished), whereas Arm B continued diagnosing/revising in 6/6 runs. Independently, on full live Stage 2 ([Run 2](runs/stage2-from-trial2-2026-12-29T01-01-10-972Z.md)), `gpt-6-sol` reproduced the same self-forgetting halt via a completely different sequence of actions (reading `releases/changelog_archive.log` during diagnosis evicted Event 20 → `"Acknowledged."`).
2. **Diagnostic observability blind spot (correcting earlier thrashing claim):** Re-examination of the archived traces shows that working-memory thrashing was **not** the primary barrier in Arm B — all three `gpt-6-luna` treatments eventually had `trace`, `source`, `proof`, `spec`, `root`, and `harness` simultaneously visible. Instead, `inspect_context_trace()` returned only `recentProjections.slice(-5)` (Calls 8–12+), so **none of the treatments ever saw Call 5's projection where the incorrect `release_plan.json` was written**. A dedicated paired trace-observability harness ([live-stage2-trace-replay.ts](live-stage2-trace-replay.ts)) is ready to compare `latest5` vs. `call5_plus_latest4` under identical alternative P1, budget, and zero hints.

### 6. Offline Forensic Audit of Archived `gpt-6-sol` Proposals (Strict Provenance Separation)
Because `0 errors, 1 time out` leaves a proof unresolved, we audited both archived `gpt-6-sol` Arm B proposals (`stage2-paired-replay-2026-12-29T01-02-27-168Z.json`) offline before running any further live LLM experiments, strictly separating **unchanged archived artifacts** from **human-assisted proof diagnostics**:

| Archived `gpt-6-sol` Proposal | Gate 1 Unchanged (`60s` / `180s`) | Gate 1 Unchanged (`120s` / `300s`) | Gate 2 (`DEFAULT_SHADOW_PROBES`) | Classification |
|---|---|---|---|---|
| **Pair 1** (`projector-p2-prioritize-all-users`, `P2:retain-affordable-user-instructions`) | **PASS** (`2,086 ms`; also `8,179 ms` offline at `25s`) | n/a | **FAIL** (`shadow_failed` on `all-fit-multi-turn`: returns `[0, 4]`, dropping tools) | **Outcome 1 for Gate 1** (live `25s` timeout on `Lemma_PickSound` was SMT variance), **rejected by Gate 2** (users-only `pickUsers` impl, despite a non-degenerate spec). |
| **Pair 3** (`projector-p2-skip-oversized-keep-middle`, unchanged `P1_Trial2` spec) | **TIMEOUT** (`65 verified, 0 errors, 1 time out` on `ProveSatisfiesNext`, `62,402 ms`) | **TIMEOUT** (`65 verified, 0 errors, 1 time out` on `ProveSatisfiesNext`, `122,477 ms`) | **PASS** (`27 ms`) | **Outcome 2 (proof structuring / SMT-fuel control only)** — additional verification time alone does **not** suffice. |

- **Separate human-assisted proof diagnostic for Sol Pair 3 (human-assisted provenance — NOT an agent-verified commit):** Keeping Sol Pair 3's `sourceTs`, `specDfy`, and the entire body of `proofDfy` **100% byte-identical**, adding only `{:fuel selectRecencySuffix, 0} {:fuel lastUserPosInVis, 0} {:fuel visibleFrom, 0} {:fuel lastCompactionIdx, 0}` on the signature of `ProveSatisfiesNext` made Gate 1 verify cleanly in **`14,637 ms` (`ok = true, stage = verified`)**. Thus Sol Pair 3 had **zero logical defect** in its implementation, specification, or proof body — it was blocked strictly by SMT unfolding contention inherited from the baseline proof structure (`createTreatmentProjectorP1`), illustrating that **verification cost itself can constrain a reflective system's evolution**. Because additional time alone did not suffice (`120s` still timed out), we did **not** run a timeout-only live rerun.
- **Incompatibility of Sol Pair 3's implementation with Sol Pair 1's specification (`Theorem 5`, proved in Dafny in `test/retention.test.ts`):** Even though Sol Pair 3 keeps the middle amendment on `STAGE2_3USER` (`[0, 1, 2, 5, 6, 7]`) and `STAGE2_7EVENT` (`[0, 1, 2, 5, 6]`), **it does NOT satisfy Sol Pair 1's stronger `P2:retain-affordable-user-instructions` specification**. On the 5-event counterexample `[USER(30), USER(40), USER(30), TOOL_CALL(10), TOOL_RESULT(20)]` (`budget = 100`, where total `UserCost = 100 <= 100`), Sol Pair 3 packs `after = [3, 4]` (`30` tok) before `between = [1]` (`40` tok) and returns **`[0, 2, 3, 4]`** — dropping middle user `1`. Dafny formally classifies `[0, 2, 3, 4]` as **`excluded`** under Sol Pair 1's spec (`1,488 ms`) while admitting `[0, 1, 2]`.
