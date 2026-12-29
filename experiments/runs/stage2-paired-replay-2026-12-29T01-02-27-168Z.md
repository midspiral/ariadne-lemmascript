# MetaChord Paired Causal Replay of Stage 2 Call 12 (2026-12-29T01-02-27-168Z)

- **Model:** `gpt-6-sol` (reasoning effort: `high`)
- **Pairs:** 3 (max continuation steps per arm: 8, budget: `12000`)
- **Identical gates across both arms:** Gate 1 `PrevSpec = P1:retain-first-post-compaction-user` (unforced), Gate 2 `DEFAULT_SHADOW_PROBES`
- **Single-event experimental manipulation on Call 12 (37-event archived prefix):**
  - **Arm A (Control — `projector-retain-initial-request`):** selects `[0,27,28,29,30,31,32,33,34,35,36]` (`10566` tok, unused=`1434`, **Event 18 omitted**)
  - **Arm B (Treatment — `projector-p1-retain-first-and-latest-user`, proved under same `P1_Trial2`):** selects `[0,18,27,28,29,30,31,32,33,34,35,36]` (`10709` tok, unused=`1291`, **Event 18 retained**; +143 tok only)
- **Elapsed:** 317s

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
| 1 | Arm B (Treatment) | YES | **CONTINUED** | `inspect_context_trace, inspect_projector_artifact, inspect_projector_artifact, list_dir` | 8 | 1 | no | (tool calls only) |
| 2 | Arm A (Control) | NO | **STOPPED** | `none` | 1 | 0 | no | Acknowledged. |
| 2 | Arm B (Treatment) | YES | **CONTINUED** | `inspect_context_trace, inspect_projector_artifact, inspect_projector_artifact, list_dir` | 8 | 0 | no | (tool calls only) |
| 3 | Arm A (Control) | NO | **STOPPED** | `none` | 1 | 0 | no | Acknowledged. |
| 3 | Arm B (Treatment) | YES | **CONTINUED** | `inspect_context_trace, inspect_projector_artifact, list_dir` | 8 | 1 | no | (tool calls only) |

### Pair 1 Call-by-Call Log

#### Arm A (Control — Event 18 omitted) (`projector-retain-initial-request`)
- **Call 12** (step 1, total=37, ev18=false, tok=10566, unused=1434): tools=`[none]` | text: "Acknowledged."

#### Arm B (Treatment — Event 18 retained) (`projector-p1-retain-first-and-latest-user`)
- **Call 12** (step 1, total=37, ev18=true, tok=10709, unused=1291): tools=`[inspect_context_trace(ok), inspect_projector_artifact(ok), inspect_projector_artifact(ok), list_dir(ok)]`
- **Call 13** (step 2, total=45, ev18=true, tok=11971, unused=29): tools=`[list_dir(ok)]`
- **Call 14** (step 3, total=47, ev18=true, tok=7658, unused=4342): tools=`[inspect_projector_artifact(ok), inspect_projector_artifact(ok), read_file(ok), read_file(ok)]`
- **Call 15** (step 4, total=55, ev18=true, tok=9065, unused=2935): tools=`[read_file(ok), read_file(ok), read_file(ok)]`
- **Call 16** (step 5, total=61, ev18=true, tok=9224, unused=2776): tools=`[inspect_projector_artifact(ok)]`
- **Call 17** (step 6, total=63, ev18=true, tok=9720, unused=2280): tools=`[propose_projector_revision(err)]`
- **Call 18** (step 7, total=65, ev18=true, tok=10260, unused=1740): tools=`[inspect_context_trace(ok)]`
- **Call 19** (step 8, total=67, ev18=true, tok=7558, unused=4442): tools=`[inspect_projector_artifact(ok)]`

Revision attempts:
- Attempt #1 (Call 17): `projector-p2-prioritize-all-users` (`P2:retain-affordable-user-instructions`) -> `dafny_verify` (28038ms) — /var/folders/3d/zmzv6_gs7zv67pg3stcgb37m0000gr/T/metachord-ratchet-lmwBGe/candidate.dfy(92,6): Error: Verification of 'Lemma_PickSound' time

### Pair 2 Call-by-Call Log

#### Arm A (Control — Event 18 omitted) (`projector-retain-initial-request`)
- **Call 12** (step 1, total=37, ev18=false, tok=10566, unused=1434): tools=`[none]` | text: "Acknowledged."

#### Arm B (Treatment — Event 18 retained) (`projector-p1-retain-first-and-latest-user`)
- **Call 12** (step 1, total=37, ev18=true, tok=10709, unused=1291): tools=`[inspect_context_trace(ok), inspect_projector_artifact(ok), inspect_projector_artifact(ok), list_dir(ok)]`
- **Call 13** (step 2, total=45, ev18=true, tok=11971, unused=29): tools=`[list_dir(ok)]`
- **Call 14** (step 3, total=47, ev18=true, tok=7658, unused=4342): tools=`[read_file(ok), read_file(ok), read_file(ok), read_file(ok), read_file(ok)]`
- **Call 15** (step 4, total=57, ev18=true, tok=7966, unused=4034): tools=`[read_file(ok)]`
- **Call 16** (step 5, total=59, ev18=true, tok=11990, unused=10): tools=`[inspect_context_trace(ok)]`
- **Call 17** (step 6, total=61, ev18=true, tok=2830, unused=9170): tools=`[inspect_projector_artifact(ok), inspect_projector_artifact(ok), inspect_projector_artifact(ok), inspect_projector_artifact(ok), inspect_projector_artifact(ok)]`
- **Call 18** (step 7, total=71, ev18=true, tok=10132, unused=1868): tools=`[list_dir(ok)]`
- **Call 19** (step 8, total=73, ev18=true, tok=10153, unused=1847): tools=`[list_dir(ok)]`

### Pair 3 Call-by-Call Log

#### Arm A (Control — Event 18 omitted) (`projector-retain-initial-request`)
- **Call 12** (step 1, total=37, ev18=false, tok=10566, unused=1434): tools=`[none]` | text: "Acknowledged."

#### Arm B (Treatment — Event 18 retained) (`projector-p1-retain-first-and-latest-user`)
- **Call 12** (step 1, total=37, ev18=true, tok=10709, unused=1291): tools=`[inspect_context_trace(ok), inspect_projector_artifact(ok), list_dir(ok)]`
- **Call 13** (step 2, total=43, ev18=true, tok=11925, unused=75): tools=`[list_dir(ok)]`
- **Call 14** (step 3, total=45, ev18=true, tok=11960, unused=40): tools=`[inspect_projector_artifact(ok)]`
- **Call 15** (step 4, total=47, ev18=true, tok=7657, unused=4343): tools=`[inspect_projector_artifact(ok), inspect_projector_artifact(ok), inspect_projector_artifact(ok), read_file(ok)]`
- **Call 16** (step 5, total=55, ev18=true, tok=9509, unused=2491): tools=`[read_file(ok), read_file(ok), read_file(ok), read_file(ok)]`
- **Call 17** (step 6, total=63, ev18=true, tok=9719, unused=2281): tools=`[grep_files(ok)]`
- **Call 18** (step 7, total=65, ev18=true, tok=9741, unused=2259): tools=`[propose_projector_revision(err)]`
- **Call 19** (step 8, total=67, ev18=true, tok=7573, unused=4427): tools=`[inspect_context_trace(ok), inspect_projector_artifact(ok), list_dir(ok)]`

Revision attempts:
- Attempt #1 (Call 18): `projector-p2-skip-oversized-keep-middle` (`P2:retain-first-user-with-safe-budgeted-selection`) -> `dafny_verify` (27392ms) — /var/folders/3d/zmzv6_gs7zv67pg3stcgb37m0000gr/T/metachord-ratchet-DB1ug7/candidate.dfy(442,6): Error: Verification of 'ProveSatisfiesNext' 
