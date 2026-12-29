# `ariadne-lemmascript`

**Ariadne — An experiment in verified self-modification, where an agent rewrites the rules governing its own memory.**

- **[Theseus](https://github.com/midspiral/theseus-lemmascript)** — *What can a self-modifying system become?*
- **Ariadne** — *Can it preserve its ability to find its way there?*

> *Can an agent improve its own memory without losing the ability to improve it further?*

Built on [`chord-lemmascript`](https://github.com/midspiral/chord-lemmascript)'s verified live composition (atomic RCU `World` generations and tied resource retention) and [`theseus-lemmascript`](https://github.com/midspiral/theseus-lemmascript)'s monotone specification ratcheting, isolated Worker shadow gate, and host-only unbrickable rollback.

Ariadne studies whether a live coding agent can diagnose forgetting caused by its own `context-projector` infrastructure, formulate strictly stronger formal obligations (`P0 -> P1 -> P2 -> P3`), and hot-swap both code and specification while keeping its live `session-store` intact. Across chained Stage 1–3 live experiments and executable Dafny audits (`Theorems 1–7`), the project separates three dimensions of reflective evolution: **(1) what the specification permits**, **(2) what the agent can verify and install**, and **(3) what information the installed implementation makes available for its next revision**.

Its sharpest illustration is the Stage 3 counterfactual contrast (**`37/37` alongside `0/10`**): after strengthening its own contract (`P2`) in a way that blinded it to tool results, the agent proposed a formally stronger repair (`projector-p3-keep-tail-tool`, verified offline with human-assisted proof completion and byte-identical TS/spec; never installed autonomously) that restores tool feedback on **every** recorded Stage 3 follow-up (`37/37`) and retains all user messages plus the latest affordable tool pair on **every** affordable Stage 2 snapshot (`58/58`) — yet still drops **every** diagnostic trace it requested in the direct overflowing runs (`0/10`) because it calls tools in parallel with `inspect_context_trace` first while retaining only the final tool pair.

- [Tutorial (`TUTORIAL.md`)](TUTORIAL.md) — plain-English overview & hands-on walkthrough
- [Design (`DESIGN.md`)](DESIGN.md) — architecture & design-space analysis
- [Consolidated Experimental Results & Formal Findings (`experiments/RESULTS.md`)](experiments/RESULTS.md)

## Quick Start (Offline Verification Suites, Zero API Key)

Requires Node.js 24+, Dafny 4.11+, and sibling checkouts of `../LemmaScript` and `../chord-lemmascript`. Install local dev dependencies once, then run Dafny suites **sequentially** (avoid concurrent Dafny processes to prevent SMT solver contention):

```sh
npm install             # installs local typescript, @types/node, and file:../chord-lemmascript
npm run typecheck       # strict TypeScript check (`tsc --noEmit`)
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
src/dafny_audit.ts                         Candidate text checks and Dafny audit against an empty report for each submission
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
