# `metachord-lemmascript`

An experimental reflective agent harness combining [`chord-lemmascript`](https://github.com/midspiral/chord-lemmascript)'s verified live composition (atomic RCU `World` generations and maximal tied-note resource retention) with [`theseus-lemmascript`](https://github.com/midspiral/theseus-lemmascript)'s monotone specification ratcheting, isolated Worker shadow gate, and host-only unbrickable rollback.

- [Design (`DESIGN.md`)](DESIGN.md)
- [Live Discovery Results (`experiments/RESULTS.md`)](experiments/RESULTS.md)

## Quick Start (Offline, Zero API Key)

Requires Node.js 24+, Dafny 4.11+, and sibling checkouts of `../LemmaScript` and `../chord-lemmascript`:

```sh
npm run typecheck      # strict TypeScript check
npm run prototype      # P0 -> P1 -> P2 ratchet, negative controls, malleability & rollback
npm run test:offline   # scripted E2E agent loop: endogenous failure, zero-leak trace, prefix replay, 3-way Dafny table
```

## Live Discovery Experiment (Requires `OPENAI_API_KEY` + `OPENAI_MODEL`)

```sh
node experiments/live-discovery.ts --condition unforced
node experiments/live-discovery.ts --condition forced
```

Verbatim transcripts, discovered specs, synthesized TypeScript, Dafny proofs, and post-commit checks are archived in [`experiments/runs/`](experiments/runs/).

## Layout

```
DESIGN.md                         Architecture, design-space analysis, experiment design, success rubric
specs/root.dfy                    Immutable RootObligation (P0) for `context-projector`
specs/harness.dfy                 Immutable host ratchet harness (NextSpec ==> PrevSpec ==> RootObligation + realizability)
src/ratchet_gate.ts               Gate 1 (static audit + lsc gen-check + Dafny) & Gate 2 (env:{} Worker shadowGate)
src/shadow_worker.mjs             Isolated Node 24 Worker runner for Gate 2
src/meta_harness.ts               Single-control-plane Chord harness with tied `session-store` & host-only `rollback()`
src/workspace.ts                  Confined workspace FS + service-audit & unseen rollout task fixtures
src/llm.ts                        OpenAI `/v1/responses` adapter + scripted mock client
src/agent_harness.ts              Live reflective agent loop (zero projector bypass, metadata-only trace, prefix replay)
prototype/candidates.ts           Hand-authored P0/P1/P2 feasibility candidates & negative controls (never exposed to live agent)
prototype/feasibility.ts          Deterministic end-to-end feasibility check (`npm run prototype`)
test/offline_agent.test.ts        Deterministic offline E2E test suite (`npm run test:offline`)
experiments/live-discovery.ts     Live LLM discovery runner (Conditions A & B + 7-part post-commit battery)
experiments/RESULTS.md            Summary & analysis of verbatim live trials
experiments/runs/                 Verbatim JSON + Markdown trial records
```
