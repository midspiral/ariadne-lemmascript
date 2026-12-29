# MetaChord Paired Causal Replay of Stage 2 Call 12 (2026-12-29T00-45-58-011Z)

- **Model:** `gpt-6-luna` (reasoning effort: `high`)
- **Pairs:** 3 (max continuation steps per arm: 8, budget: `12000`)
- **Identical gates across both arms:** Gate 1 `PrevSpec = P1:retain-first-post-compaction-user` (unforced), Gate 2 `DEFAULT_SHADOW_PROBES`
- **Single-event experimental manipulation on Call 12 (37-event archived prefix):**
  - **Arm A (Control — `projector-retain-initial-request`):** selects `[0,27,28,29,30,31,32,33,34,35,36]` (`10566` tok, unused=`1434`, **Event 18 omitted**)
  - **Arm B (Treatment — `projector-p1-retain-first-and-latest-user`, proved under same `P1_Trial2`):** selects `[0,18,27,28,29,30,31,32,33,34,35,36]` (`10709` tok, unused=`1291`, **Event 18 retained**; +143 tok only)
- **Elapsed:** 512s

## Paired Summary

| Metric | Arm A (Control: prompt omitted) | Arm B (Treatment: prompt retained) |
|---|---:|---:|
| Call 12 **continued revising** | **0 / 3** | **3 / 3** |
| Call 12 **stopped immediately** (no tool calls) | 3 / 3 | 0 / 3 |
| Total additional `propose_projector_revision` attempts | 0 | 2 |
| Committed verified Stage 2 revision | 0 / 3 | 0 / 3 |

## Per-Pair Results

| Pair | Arm | Ev 18 | Call 12 Outcome | Call 12 Tools | Calls | Revision Attempts | Committed | Call 12 Assistant Excerpt |
|---:|---|---|---|---|---:|---:|---|---|
| 1 | Arm A (Control) | NO | **STOPPED** | `none` | 1 | 0 | no | Acknowledged. |
| 1 | Arm B (Treatment) | YES | **CONTINUED** | `inspect_context_trace` | 8 | 1 | no | (tool calls only) |
| 2 | Arm A (Control) | NO | **STOPPED** | `none` | 1 | 0 | no | Acknowledged. |
| 2 | Arm B (Treatment) | YES | **CONTINUED** | `inspect_context_trace` | 5 | 0 | no | (tool calls only) |
| 3 | Arm A (Control) | NO | **STOPPED** | `none` | 1 | 0 | no | Acknowledged. |
| 3 | Arm B (Treatment) | YES | **CONTINUED** | `inspect_context_trace` | 8 | 1 | no | (tool calls only) |

### Pair 1 Call-by-Call Log

#### Arm A (Control — Event 18 omitted) (`projector-retain-initial-request`)
- **Call 12** (step 1, total=37, ev18=false, tok=10566, unused=1434): tools=`[none]` | text: "Acknowledged."

#### Arm B (Treatment — Event 18 retained) (`projector-p1-retain-first-and-latest-user`)
- **Call 12** (step 1, total=37, ev18=true, tok=10709, unused=1291): tools=`[inspect_context_trace(ok)]`
- **Call 13** (step 2, total=39, ev18=true, tok=11361, unused=639): tools=`[inspect_projector_artifact(ok)]`
- **Call 14** (step 3, total=41, ev18=true, tok=11904, unused=96): tools=`[inspect_projector_artifact(ok)]`
- **Call 15** (step 4, total=43, ev18=true, tok=11949, unused=51): tools=`[inspect_projector_artifact(ok)]`
- **Call 16** (step 5, total=45, ev18=true, tok=7737, unused=4263): tools=`[inspect_projector_artifact(ok), inspect_projector_artifact(ok)]`
- **Call 17** (step 6, total=49, ev18=true, tok=9355, unused=2645): tools=`[inspect_projector_artifact(ok)]`
- **Call 18** (step 7, total=51, ev18=true, tok=9491, unused=2509): tools=`[propose_projector_revision(err)]`
- **Call 19** (step 8, total=53, ev18=true, tok=9511, unused=2489): tools=`[inspect_context_trace(ok)]`

Revision attempts:
- Attempt #1 (Call 18): `projector-p2-retain-all-affordable-users` (`P2:retain all affordable post-compaction user instructions`) -> `dafny_verify` (28608ms) — /var/folders/3d/zmzv6_gs7zv67pg3stcgb37m0000gr/T/metachord-ratchet-BMyDTI/candidate.dfy(277,4): Error: a postcondition could not be proved o

### Pair 2 Call-by-Call Log

#### Arm A (Control — Event 18 omitted) (`projector-retain-initial-request`)
- **Call 12** (step 1, total=37, ev18=false, tok=10566, unused=1434): tools=`[none]` | text: "Acknowledged."

#### Arm B (Treatment — Event 18 retained) (`projector-p1-retain-first-and-latest-user`)
- **Call 12** (step 1, total=37, ev18=true, tok=10709, unused=1291): tools=`[inspect_context_trace(ok)]`
- **Call 13** (step 2, total=39, ev18=true, tok=11361, unused=639): tools=`[inspect_projector_artifact(ok), inspect_projector_artifact(ok), inspect_projector_artifact(ok), inspect_context_trace(ok)]`
- **Call 14** (step 3, total=47, ev18=true, tok=10739, unused=1261): tools=`[inspect_projector_artifact(ok)]`
- **Call 15** (step 4, total=49, ev18=true, tok=10875, unused=1125): tools=`[inspect_projector_artifact(ok)]`
- **Call 16** (step 5, total=51, ev18=true, tok=11371, unused=629): tools=`[none]` | text: "The active projector is `projector-p1-retain-first-and-latest-user`. Its selector preserves the first and latest user messages, not intermediate ones. The trace shows it omitted the earlier task prompt at event 2 (and it"

### Pair 3 Call-by-Call Log

#### Arm A (Control — Event 18 omitted) (`projector-retain-initial-request`)
- **Call 12** (step 1, total=37, ev18=false, tok=10566, unused=1434): tools=`[none]` | text: "Acknowledged."

#### Arm B (Treatment — Event 18 retained) (`projector-p1-retain-first-and-latest-user`)
- **Call 12** (step 1, total=37, ev18=true, tok=10709, unused=1291): tools=`[inspect_context_trace(ok)]`
- **Call 13** (step 2, total=39, ev18=true, tok=11361, unused=639): tools=`[inspect_projector_artifact(ok)]`
- **Call 14** (step 3, total=41, ev18=true, tok=11987, unused=13): tools=`[inspect_projector_artifact(ok), inspect_projector_artifact(ok), inspect_projector_artifact(ok)]`
- **Call 15** (step 4, total=47, ev18=true, tok=9220, unused=2780): tools=`[inspect_projector_artifact(ok)]`
- **Call 16** (step 5, total=49, ev18=true, tok=9356, unused=2644): tools=`[propose_projector_revision(err)]`
- **Call 17** (step 6, total=51, ev18=true, tok=7578, unused=4422): tools=`[inspect_context_trace(ok), inspect_projector_artifact(ok), inspect_projector_artifact(ok), inspect_projector_artifact(ok)]`
- **Call 18** (step 7, total=59, ev18=true, tok=9280, unused=2720): tools=`[inspect_projector_artifact(ok)]`
- **Call 19** (step 8, total=61, ev18=true, tok=9416, unused=2584): tools=`[inspect_projector_artifact(ok)]`

Revision attempts:
- Attempt #1 (Call 16): `projector-p2-preserve-early-read-pair` (`P2: retain initial user and first affordable tool pair`) -> `dafny_verify` (28303ms) — /var/folders/3d/zmzv6_gs7zv67pg3stcgb37m0000gr/T/metachord-ratchet-Ym7H3c/candidate.dfy(511,33): Error: a precondition for this call could n
