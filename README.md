# `metachord-lemmascript`

An experimental reflective agent harness combining [`chord-lemmascript`](https://github.com/midspiral/chord-lemmascript)'s verified live composition (atomic RCU `World` generations and maximal tied-note resource retention) with [`theseus-lemmascript`](https://github.com/midspiral/theseus-lemmascript)'s monotone specification ratcheting, isolated Worker shadow gate, and host-only unbrickable rollback.

MetaChord studies whether a live coding agent can diagnose inadequacies in its own `context-projector` infrastructure, formulate strictly stronger formal correctness obligations (`P0 -> P1 -> P2 -> P3`), and hot-swap both implementation and specification while keeping its live `session-store` tied across generations. Across chained Stage 1–3 live experiments and executable Dafny audits (`Theorems 1–7`), the project separates three dimensions of reflective evolution: **(1) what the specification permits**, **(2) what the agent can verify and install**, and **(3) what information the installed implementation makes available for its next revision**.

- [Design (`DESIGN.md`)](DESIGN.md)
- [Tutorial & Code Walkthrough (`TUTORIAL.md`)](TUTORIAL.md)
- [Consolidated Experimental Results & Formal Findings (`experiments/RESULTS.md`)](experiments/RESULTS.md)

## Quick Start (Offline Verification Suites, Zero API Key)

Requires Node.js 24+, Dafny 4.11+, and sibling checkouts of `../LemmaScript` and `../chord-lemmascript`. Run Dafny suites **sequentially** (avoid running concurrent Dafny processes to prevent SMT solver contention):

```sh
npm run typecheck       # strict TypeScript check
npm run prototype       # P0 -> P1 -> P2 ratchet, negative controls, malleability & host rollback
npm run test:retention  # gate hardening, Theorems 1-7 (Dafny proofs, archive audits, assisted Stage 3 proof & replay fix)
npm run test:offline    # scripted E2E Stage 1 agent loop: endogenous failure, zero-leak trace, prefix replay
npm run test:stage2-dry # offline Stage 2 fixture, paired Call 12 dry-run & equalized trace-observability dry-run
npm run test:stage3-dry # offline Stage 3 Pair 4 escape dry-run (Conditions 3A & 3B)
```

## Archived Live Experiments (`experiments/runs/`)

Verbatim JSON + Markdown trial records (transcripts, projections, discovered specs, synthesized TypeScript, Dafny proofs, and post-commit batteries) are archived under [`experiments/runs/`](experiments/runs/):

- **Stage 1 (`live-discovery.ts`):** Unforced & forced discovery from `Gen 0 (P0:root)` (`Trials 1–3`).
- **Stage 2 (`live-stage2.ts`, `live-stage2-paired-replay.ts`, `live-stage2-trace-replay.ts`):** Chained evolution from Trial 2 (`P1`), paired Call 12 causal replays across `gpt-6-luna` and `gpt-6-sol` (`0/6` vs. `6/6` continuation), and equalized trace-observability replays producing the opposite Pair 3 (impl-only repair) and Pair 4 (strict `P2:all-users-if-affordable` strengthening that blinded itself to tools) commits.
- **Stage 3 (`live-stage3-pair4-escape.ts`):** Escape attempts from Pair 4's self-made blindness under `PrevSpec = P2:all-users-if-affordable` (`0/5` autonomous recovery), plus separate human-assisted proof completion of Sol's archived `projector-p3-keep-tail-tool` proposal (`src/assisted_stage3_proof.ts`).

## Layout

```
DESIGN.md                                  Architecture, design-space analysis, experiment design, success rubric
TUTORIAL.md                                Code walkthrough, offline execution traces, Theorems 1–7 guide & authoring tips
specs/root.dfy                             Immutable RootObligation (P0) for `context-projector`
specs/harness.dfy                          Immutable host ratchet harness (NextSpec ==> PrevSpec ==> RootObligation + realizability)
src/ratchet_gate.ts                        Gate 1 (static audit + lsc gen-check + Dafny) & Gate 2 (env:{} Worker shadowGate)
src/shadow_worker.mjs                      Isolated Node 24 Worker runner for Gate 2
src/meta_harness.ts                        Single-control-plane Chord harness with tied `session-store` & host-only `rollback()`
src/workspace.ts                           Confined workspace FS + Stage 1 service-audit & unseen rollout task fixtures
src/stage2_fixture.ts                      Stage 2 3-turn `releases/` -> `release_plan.json` middle-amendment fixture
src/stage2_paired_replay.ts                Shared Call 12 prefix reconstruction, alternative P1 treatment & equalized trace windowing
src/assisted_stage3_proof.ts               Human-assisted proof completion for archived Stage 3 `projector-p3-keep-tail-tool` (byte-identical TS/spec)
src/llm.ts                                 OpenAI `/v1/responses` adapter + scripted mock client
src/agent_harness.ts                       Live reflective agent loop (zero projector bypass, metadata-only trace, ancestry-aware prefix replay)
prototype/candidates.ts                    Hand-authored P0/P1/P2 feasibility candidates & negative controls (never exposed to live agent)
prototype/feasibility.ts                   Deterministic end-to-end feasibility check (`npm run prototype`)
test/retention.test.ts                     Gate security, Theorems 1-7 (Dafny proofs, archive audits, assisted Stage 3 & counterfactuals)
test/offline_agent.test.ts                 Deterministic offline Stage 1 E2E test suite (`npm run test:offline`)
test/stage2_offline.test.ts                Deterministic offline Stage 2 E2E test suite (`npm run test:stage2-dry`)
experiments/RESULTS.md                     Consolidated summary & formal analysis of all live trials and offline audits
experiments/runs/                          Verbatim JSON + Markdown trial records
```
