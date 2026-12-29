# MetaChord Tutorial

MetaChord is an experiment in **reflective AI agents**: agents that can inspect the infrastructure they are running on, rewrite it when it fails them, and strengthen the formal rules governing their future changes — all without restarting or losing their live session.

This guide explains the core idea in plain terms, walks you through running the offline demos, and summarizes the main lessons from our live experiments. For architectural details and full data tables, see [`DESIGN.md`](DESIGN.md) and [`experiments/RESULTS.md`](experiments/RESULTS.md).

---

## 1. The Idea

Every coding agent relies on a piece of infrastructure that chooses which past messages fit into the model's context window. In MetaChord, that function is called **`selectContext`**.

The starting version is simple and common: keep the newest messages that fit inside the token budget, stopping as soon as an older message doesn't fit. It obeys all the basic safety rules (valid message indices, chronological order, within budget, never splitting a tool call from its result).

Yet in normal use, it fails:
1. The user gives formatting rules in Turn 1.
2. In Turn 2, the agent reads a large log file.
3. The big tool output overflows the budget, so `selectContext` drops Turn 1.
4. The agent forgets the rules and produces the wrong file.

MetaChord asks: **can the agent diagnose its own forgetting, rewrite `selectContext` with a stronger formal guarantee, and recover the forgotten instructions inside the same live session?**

---

## 2. How MetaChord Works

Four simple ideas hold the system together:

```
  Conversation Log (persists across upgrades)
         │
         ▼
  selectContext(log, budget)  ◄── agent can inspect & rewrite this
         │
         ▼
    Model Call  ──►  propose_projector_revision(code, rule, proof)
                              │
                  ┌───────────┴───────────┐
                  ▼                       ▼
        1. Proof Check (Dafny)    2. Sanity Check (Worker)
        - New rule >= old rule    - Runs in an isolated worker
        - Code obeys new rule     - Checks normal inputs work
                  │                       │
                  └───────────┬───────────┘
                              ▼
             Swap in new selector at turn boundary
             (conversation log stays intact)
```

1. **The conversation log survives upgrades.**
   When `selectContext` is replaced, the underlying session log is untouched. Turn 1's instructions were never erased — they were only hidden. Once a better selector is installed, the agent sees Turn 1 again on the very next turn.

2. **No cheating during diagnosis.**
   Every model call — including during self-repair — goes through the active `selectContext`. The agent's trace tool shows *metadata* (message types, token sizes, and which indices were kept or dropped), never the text of dropped messages.

3. **Two gates before any rewrite takes effect.**
   - **Proof gate (Dafny):** Every proposal must include the new TypeScript code, a new specification (rule), and a proof that (a) the new rule is at least as strict as the current rule, and (b) the new code obeys the new rule for *all* valid logs. This creates a **one-way ratchet**: the agent can tighten its guarantees, never weaken them.
   - **Sanity gate (isolated worker):** Some bad implementations satisfy basic safety rules (for example, returning an empty list `[]`). A fast check in an isolated Node worker verifies that the selector behaves sensibly when everything fits in budget.

4. **Only the host can roll back.**
   Because the ratchet is one-way, an agent can accidentally box itself in with an overly strict rule. The agent cannot undo its own rules; only the host outside the agent can roll back to an earlier version (all the way back to the starting version if needed).

---

## 3. Try It Locally (No API Key Needed)

You need Node.js 24+, Dafny 4.11+, and sibling checkouts of `../LemmaScript` and `../chord-lemmascript`. Run `npm install` once, then run these commands one at a time (running multiple Dafny processes simultaneously can cause timeouts).

### Step 1: Watch the ratchet and live recovery (`npm run prototype`)

```sh
npm run prototype
```

This runs a scripted lifecycle with real Dafny verification and real isolated workers:
- **Starts on Gen 0** (newest-messages-first) and reproduces the forgetting failure: a large tool output drops Turn 1 even though plenty of budget is left over.
- **Blocks three bad fixes:** splitting a tool pair and reordering messages are caught by Dafny before any code runs; returning `[]` passes the baseline proof and is caught in ~20 ms by the isolated worker.
- **Upgrades the rule and code (`P0 -> P1`):** installs a selector that skips oversized chunks, swaps it in live, and immediately recovers Turn 1 from the same session log.
- **Upgrades again (`P1 -> P2`):** shows a second failure (two medium tool outputs crowd out Turn 1), tightens the rule to preserve user messages, and confirms that downgrading back to Gen 0 or Gen 1 is now rejected by Dafny.
- **Demonstrates host rollback:** rolls back to `P1` while keeping all session events intact.

### Step 2: Run the offline agent loop (`npm run test:offline`)

```sh
npm run test:offline
```

This runs a scripted agent through the full loop: failing a real workspace task because Turn 1 was dropped, inspecting its own metadata trace and source code, installing a verified upgrade, and succeeding on the next turn.

It also runs a **clean causal replay**: it takes the exact conversation snapshot from right before the failed turn (with none of the repair discussion) and replays it under the old and new selectors to verify that the new selector alone fixes the failure.

### Step 3: Check the archived live findings (`npm run test:retention`)

```sh
npm run test:retention
```

This checks the gate security tests and reproduces the formal proofs and counterexamples discovered during our live LLM experiments (described next). You can also run:

```sh
npm run typecheck
npm run test:stage2-dry
npm run test:stage3-dry
```

---

## 4. What We Learned From Live Experiments

When we put real models through multi-stage self-repair tasks (where an agent had to fix a problem caused by its *own earlier fix*), the most interesting results weren't simple successes — they were the ways self-modification can subtly go wrong.

Three separate layers emerged:

### 1. What the rules allow
A verified improvement can silently cut off future repairs.
- In Stage 1, the model discovered a clean rule: *always keep the first user message if it fits*. It fixed Turn 1 and passed every check.
- We later proved in Dafny that this rule has a permanent side effect: whenever a log has one user message and one large tool result that can't both fit, **the only allowed output is `[user]`**. Every future strengthening inherits that restriction, so no forward rewrite can ever inspect that large tool output without a host rollback.

### 2. What the agent can prove and install
Designing a fix is different from proving it.
- In Stage 2, one model wrote a fix that kept the missing user amendment and passed sanity checks, yet timed out in Dafny even at 120 seconds — purely because of how the inherited proof structure stressed the solver (a single fuel annotation let it verify with zero code changes).
- In Stage 3, a model escaped a broken selector by designing a sound new selector and stronger rule, failed Dafny verification on six missing proof steps, and then crossed the context budget on its next inspection call and lost tool visibility again (`0/5` autonomous Stage 3 recoveries). Completing only those proof steps offline — leaving the model's code and rule byte-for-byte unchanged — verified cleanly in ~3 seconds.

### 3. What the active code lets the agent see
Even when the formal rules *permit* a better future, the agent's current implementation controls whether it can observe enough to reach it.
- **Forgetting its own repair prompt:** In Stage 2, the agent's own Stage 1 selector dropped the 143-token prompt telling it to repair itself — even though over 1,400 tokens of budget were unused. In a controlled paired experiment across two models, two selectors obeying the **exact same proved rule** differed only on that one prompt: when it was dropped, the agent replied `"Acknowledged."` and stopped (`6/6` runs); when it was kept, the agent kept diagnosing (`6/6` runs).
- **Strengthening the rules while blinding itself:** One Stage 2 run successfully strengthened its rule to keep *all* user messages, but handled overflow by dropping *every* tool result. It passed both gates, locked out the old selector, and then trapped itself: whenever the session overflowed, every diagnostic tool call vanished immediately (`0/12` tool results visible), leaving the agent repeating the exact same inspection calls in a loop even though a valid escape existed under its own rules.
- **Even the repaired selector shows `37/37` alongside `0/10`:** Replaying the completed Stage 3 fix over the archived logs restores tool feedback on **every** recorded Stage 3 follow-up (`37/37`) and resolves every affordable Stage 2 snapshot (`58/58`), yet still drops **every** diagnostic trace requested in the direct overflow runs (`0/10`) — because the agent calls several tools in parallel with the trace tool *first*, and the fix only keeps the *last* tool pair, even though the entire batch fits comfortably in budget. *(Note: the Stage 3 runs start from reconstructed Stage 2 histories, and the post-compaction summary also informs the model of the prior budget overrun, so those runs do not isolate compaction alone.)*

**The takeaway:** Earlier work ([`theseus-lemmascript`](../theseus-lemmascript)) distinguished *present behavior* from *admissible futures* (what the rules permit). MetaChord adds a third dimension: **whether the system's current implementation still lets it observe enough of itself to reach those futures.**

---

## 5. Anatomy of a Proposal

If you want to write or inspect a `context-projector` revision, every candidate has just three strings:

| Field | What it is |
|---|---|
| `sourceTs` | Pure TypeScript implementing `selectContext(input)` (annotated with `//@ backend dafny` and `//@ verify` so LemmaScript can translate it to Dafny). No imports, I/O, or randomness. |
| `spec.specDfy` | A Dafny `Pointwise(...)` predicate stating what outputs are allowed for a given log and budget. |
| `proofDfy` | Two Dafny lemmas: `ProveStrengthensPrev` (new rule implies current rule) and `ProveSatisfiesNext` (`selectContext` satisfies the new rule), plus any helper lemmas you need. No `assume` or `axiom`. |

Concrete working examples:
- Hand-authored progression (`P0 -> P1 -> P2`) and negative controls: [`prototype/candidates.ts`](prototype/candidates.ts)
- Completed multi-generation proof on an archived live proposal: [`src/assisted_stage3_proof.ts`](src/assisted_stage3_proof.ts)

---

## 6. Repo Map & Running Live Experiments

**Core files to read first:**
- [`specs/root.dfy`](specs/root.dfy) & [`specs/harness.dfy`](specs/harness.dfy) — the immutable baseline rules and ratchet proof harness
- [`src/ratchet_gate.ts`](src/ratchet_gate.ts) — the proof gate (LemmaScript + Dafny) and isolated worker sanity gate
- [`src/meta_harness.ts`](src/meta_harness.ts) — live hot-swap over Chord with persistent session log and host-only rollback
- [`src/agent_harness.ts`](src/agent_harness.ts) — the agent loop, metadata-only inspection tools, and causal prefix replay

**Full write-ups & data:**
- [`DESIGN.md`](DESIGN.md) — why we chose `context-projector` and one control plane
- [`experiments/RESULTS.md`](experiments/RESULTS.md) — full results, proofs, and tables across all live trials
- [`experiments/runs/`](experiments/runs/) — verbatim transcripts and artifacts from every live run

**Optional live LLM runs** (require `OPENAI_API_KEY` and `OPENAI_MODEL`):

```sh
node experiments/live-discovery.ts --condition unforced
node experiments/live-stage2.ts
node experiments/live-stage2-paired-replay.ts --pairs 3 --max-steps 8
node experiments/live-stage2-trace-replay.ts --pairs 4 --max-steps 8
node experiments/live-stage3-pair4-escape.ts --runs-3a 2 --runs-3b 3
```
