# Ariadne Tutorial

Ariadne is an experiment in **verified self-modification**: an agent inspects the memory infrastructure it is running on, rewrites it when it fails, and strengthens the formal rules governing its future changes — all without restarting or losing its live session.

In Greek mythology, Ariadne gives Theseus the thread that lets him find his way out of the labyrinth. As companion experiments, [Theseus](https://github.com/midspiral/theseus-lemmascript) asks *what a self-modifying system can become*, while **Ariadne** asks *whether it can preserve its ability to find its way there*.

This guide explains the core idea in plain terms, walks you through running the offline demos and two short hands-on exercises, and summarizes what we learned from live models. For architectural details and full data tables, see [`DESIGN.md`](DESIGN.md) and [`experiments/RESULTS.md`](experiments/RESULTS.md).

---

## 1. The Idea

Every coding agent relies on a piece of infrastructure that chooses which past messages fit into the model's context window. In Ariadne, that function is called **`selectContext`**. It receives only message kinds, token costs, tool call IDs, and a budget — never the message text itself.

The starting version is simple and common: keep the newest messages that fit inside the token budget, stopping as soon as an older message doesn't fit. It obeys all the basic safety rules (**P0**): valid indices, chronological order, within budget, no leaked failed attempts or pre-compaction history, and never splitting a tool call from its matching result.

Yet in normal use, it fails:
1. In Turn 1, the user gives formatting rules and asks the agent to read a large log file.
2. In Turn 2, the agent reads the service configuration files.
3. The large log output overflows the budget, so `selectContext` drops Turn 1.
4. The agent forgets the rules and produces the wrong file.

Ariadne asks: **can the agent diagnose its own forgetting, rewrite `selectContext` with a stronger formal guarantee, and recover the forgotten instructions inside the same live session?**

There is a complication. When the agent asks to inspect its own selector, the result of that inspection goes into the conversation log. **The very selector the agent is trying to repair decides whether the agent gets to see the answer.**

Can an agent make a verified improvement to itself and, in doing so, compromise its ability to improve itself again?

---

## 2. How Ariadne Works

Four simple ideas hold the system together:

```
  ┌─────────────── inspection results & gate diagnostics ───────────────────┐
  │                                                                         │
  ▼                                                                         │
Conversation Log (persists across upgrades)                                 │
  │                                                                         │
  ▼                                                                         │
selectContext(log, budget) ◄────────────── 3. Swap at turn boundary ─────┐  │
  │                                              (log stays intact)      │  │
  ▼                                                                      │  │
Model Call ──► inspect tools ────────────────────────────────────────────┼──┤
  │                                                                      │  ▲
  └──► propose_projector_revision(code, rule, proof)                     │  │
          │                                                              │  │
          ▼                                                              │  │
    1. Proof Check (Dafny) ──────────[fail]──────────────────────────────┼──┤
       - New rule >= old rule                                            │  │
       - Code obeys new rule                                             │  │
          │ [pass]                                                       │  │
          ▼                                                              │  │
    2. Sanity Check (Worker) ────────[fail]──────────────────────────────┼──┘
       - Isolated worker on normal inputs                                │
          │ [pass]                                                       │
          └──────────────────────────────────────────────────────────────┘
```

1. **The conversation log survives upgrades.**
   When `selectContext` is replaced, the underlying session log is untouched. Turn 1's instructions were never erased — they were only hidden. Once a better selector is installed, the agent sees Turn 1 again on the very next turn.

2. **No cheating during diagnosis.**
   Every model call — including during self-repair — goes through the active `selectContext`. The agent's trace tool shows *metadata* (message types, token sizes, and which indices were kept or dropped), never the text of dropped messages.

3. **Two gates before any rewrite takes effect.**
   - **Proof gate (Dafny):** Every proposal must include the new TypeScript code, a new specification (rule), and a proof that (a) every output allowed by the new rule is also allowed by the current rule and P0, and (b) the new code obeys the new rule for *all* valid logs. This creates a **one-way ratchet**: the agent can tighten its guarantees, never weaken them.
   - **Sanity gate (isolated worker):** Only after the proof passes does an isolated Node worker run two small checks where everything fits in budget (catching degenerate shortcuts like returning `[]`, which satisfies P0).

4. **Only the host can roll back.**
   Because the ratchet is one-way, an agent can accidentally box itself in with an overly strict rule. The agent cannot undo its own rules; only the host outside the agent can roll back to an earlier version (all the way back to Gen 0 if needed).

---

## 3. Try It Locally (No API Key Needed)

You need Node.js 24+, Dafny 4.11+, and built sibling checkouts of `../LemmaScript` (`tools/dist/lsc.js`) and `../chord-lemmascript`. Run `npm install` once from the repository root, then run Dafny-backed commands one at a time (running multiple Dafny processes concurrently can cause timeouts).

### Step 1: Watch the ratchet and live recovery (`npm run prototype`)

```sh
npm run prototype
```

This runs a scripted lifecycle with real Dafny verification and real isolated workers:
- **Starts on Gen 0** (newest-messages-first) with six events: a 30-token user rule (`0`), a 20-token failed attempt (`1`), a 155-token log read (`2,3`), and a 60-token module read (`4,5`). At budget `180`, Gen 0 returns `[4,5]` and leaves `120` tokens unused — **dropping Turn 1**.
- **Blocks three bad fixes:** splitting a tool pair and reordering messages are caught by Dafny before any code runs; returning `[]` passes P0 and is caught in ~20 ms by the isolated worker.
- **Upgrades the rule and code (`P0 -> P1`):** installs Gen 1 (skip oversized chunks; `P1` requires every omitted unit to exceed the unused budget), swaps it in live while retaining the session log (`sessionStoreRetained=true`, `acquiredGen=1`), and immediately recovers `[0,4,5]` without repeating Turn 1.
- **Upgrades again (`P1 -> P2`):** shows a second failure (two medium tool pairs crowd out Turn 1), tightens `P2` to keep all user messages whenever they fit together, and confirms that downgrading back to Gen 0 or Gen 1 is now rejected by Dafny.
- **Demonstrates host rollback:** rolls back to `P1` while keeping all session events intact.

#### Hands-on 1: Give the selector one more token and watch it forget

Even though Gen 1 is formally verified against `P1`, **adding a single token of budget** (`214 -> 215`) makes it drop the user instruction on the exact same six events. Run this snippet from the repository root (takes under a second, no proof rerun):

```sh
node --input-type=module <<'JS'
import {
  GEN1_SKIP_OVERSIZED,
  GEN2_USER_FIRST_NEWEST,
  GEN2B_USER_FIRST_OLDEST,
} from './prototype/candidates.ts'
import { loadVerifiedProjectorFn } from './src/ratchet_gate.ts'

// [user(30), failedAttempt(20), call(15), log(140), call(15), modules(45)]
const log = {
  kinds:   [1,  3,  4,   5,  4,  5],
  tokens:  [30, 20, 15, 140, 15, 45],
  callIds: [0,  0,  1,   1,  2,  2],
}

for (const candidate of [
  GEN1_SKIP_OVERSIZED, GEN2_USER_FIRST_NEWEST, GEN2B_USER_FIRST_OLDEST,
]) {
  const select = await loadVerifiedProjectorFn(candidate.sourceTs)
  for (const budget of [214, 215, 245]) {
    console.log(candidate.id, budget, JSON.stringify(select({ ...log, budget })))
  }
}
JS
```

| Budget | Gen 1 (`skip-oversized`, `P1`) | Gen 2 (`user-first-newest`, `P2`) | Alt Gen 2 (`user-first-oldest`, `P2`) |
|---:|---|---|---|
| `214` | `[0,4,5]` | `[0,4,5]` | `[0,2,3]` |
| `215` | **`[2,3,4,5]`** *(drops user `0`!)* | `[0,4,5]` | `[0,2,3]` |
| `245` | `[0,2,3,4,5]` | `[0,2,3,4,5]` | `[0,2,3,4,5]` |

At `215`, the two tool pairs (`155 + 60`) fit exactly, so Gen 1 packs both and drops event `0` — completely legally under `P1`. Meanwhile, **both** Gen 2 selectors satisfy `P2` (preserving event `0`), yet disagree on whether to keep the newer (`[4,5]`) or older (`[2,3]`) tool pair. That seemingly small choice turns out to matter a lot during self-diagnosis (see Hands-on 2 below).

### Step 2: Run the offline agent loop (`npm run test:offline`)

```sh
npm run test:offline
```

This runs a scripted agent through the full loop: failing a workspace task because Turn 1 was dropped, inspecting its own metadata trace and source code, installing a verified upgrade, and succeeding on Turn 4. It also runs a **clean causal replay** of the exact snapshot right before the failed write (with zero Turn 3 diagnostic chat) to verify that the new selector alone flips the outcome (`ev0=false` → `ev0=true`).

> **Note:** On slower machines, Dafny's concrete `failure_exclusion` check can occasionally time out (`failure_exclusion_inconclusive`, `timedOut=true`). If that happens, the harness leaves the original selector installed; all other offline checks below run independently.

### Step 3: Check the archived live findings (`npm run test:retention`)

```sh
npm run typecheck
npm run test:retention
npm run test:stage2-dry
npm run test:stage3-dry
```

`test:retention` verifies the gate security tests and reproduces the formal proofs and counterfactual audits over the archived live LLM runs.

---

## 4. What We Learned From Live Experiments

When we ran real models through multi-stage self-repair tasks (where an agent had to fix a problem caused by its *own earlier fix*), the most interesting findings weren't simple successes — they were how cleanly **three distinct layers** can come apart.

*(Note: the live experiments and the prototype use different `P1`/`P2` rules — the numbers simply label stages within each sequence.)*

### 1. Admissible futures (what the rules allow)
A verified improvement can silently cut off future repairs.
- In Stage 1, Trial 2, the model proposed a rule that recovered Turn 1: *if the first visible event is a user message and fits, keep it*. When the first visible event is a compaction marker, this rule says nothing about the next user message.
- Consider exactly three events `[user, tool_call, tool_result]`. The user message and the tool pair each fit separately, but together they exceed the budget. The rule requires the user, and P0 keeps the pair intact. Dafny proves that **only `[user]` is legal** (`Theorem 1`). Every forward revision inherits that restriction for this log and budget.

### 2. Installable revisions (what the agent can prove and install)
Designing a fix is different from proving it.
- In Stage 2, one proposal kept the missing user amendment and passed the worker probes. Its proof still timed out at 120 seconds. Offline, we limited the unfolding of four recursive helpers in one lemma; Dafny then verified the same implementation and specification without changing the proof body.
- In Stage 3, a model proposed a sound new selector and stronger rule to escape a broken selector, but never installed it autonomously: Dafny reported six verification errors, and on the next step the model called `inspect_context_trace`, pushing the log over budget and losing tool visibility again (`0/5` autonomous Stage 3 recoveries). Completing the proof offline — leaving the model's code and rule byte-for-byte unchanged — verified cleanly in ~3 seconds.

### 3. Evidence available for self-repair (what the active code lets the agent see)
Even when the formal rules *permit* a better future, the agent's current implementation controls whether it can observe enough to reach it.
- **Forgetting its own repair prompt:** On one reconstructed Stage 2 history, two selectors satisfied the same rule. Their inputs to the model on call 12 differed by one event, the 143-token repair request; the selector that dropped it left 1,434 tokens unused. Across six paired replays with two models, every run without the request stopped with `"Acknowledged."` and every run with it continued using tools (`6/6` vs. `6/6`). Neither group installed a revision within eight steps.
- **Losing access to inspection results:** In a separate Stage 2 experiment, the model strengthened its rule to retain all visible user messages **whenever they fit together**. Its implementation dropped every tool result on overflow, and both gates accepted it. In the two direct Stage 3 runs, all 12 model calls saw the same six user messages and no tool results — the agent kept asking to inspect its own selector without seeing the answers.
- **`37/37` alongside `0/10`:** Replaying the completed Stage 3 proposal over the archived logs restores tool feedback on **every** recorded Stage 3 follow-up (`37/37`) and retains all user messages plus the latest affordable tool pair on every affordable Stage 2 snapshot (`58/58`, measuring counterfactual retention rather than live task recovery), yet still drops **every** diagnostic trace requested in the direct overflow runs (`0/10`) — because the agent called several tools in parallel with `inspect_context_trace` *first*, and the proposal kept only the *last* tool pair even though the entire batch fit in budget. *(Note: the Stage 3 runs start from reconstructed Stage 2 histories, and the post-compaction summary also mentions the prior budget overrun, so those runs do not isolate compaction alone.)*

#### Hands-on 2: Fresh vs. stale diagnostic traces under the same `P2`

Return to the two prototype `P2` implementations from Hands-on 1 (`newest` vs. `oldest`) and run them on the 10 direct-overflow diagnostic follow-ups archived from Stage 3. Each new batch began with `inspect_context_trace`; a trace is **fresh** only if it answers the request from that batch rather than an earlier call:

```sh
node --input-type=module <<'JS'
import { GEN2_USER_FIRST_NEWEST, GEN2B_USER_FIRST_OLDEST } from './prototype/candidates.ts'
import { loadAssistedStage3Candidate } from './src/assisted_stage3_proof.ts'
import { encodeLogForKernel } from './src/meta_harness.ts'
import { loadVerifiedProjectorFn } from './src/ratchet_gate.ts'

const { stage3Archive } = loadAssistedStage3Candidate()
for (const candidate of [GEN2_USER_FIRST_NEWEST, GEN2B_USER_FIRST_OLDEST]) {
  const select = await loadVerifiedProjectorFn(candidate.sourceTs)
  let total = 0, allUsers = 0, anyTrace = 0, freshTrace = 0
  for (const { outcome: run } of stage3Archive.runs) {
    if (run.condition !== '3a_direct_overflowing_session') continue
    for (let i = 1; i < run.calls.length; i++) {
      const events = run.finalSessionEvents.slice(0, run.calls[i].totalEvents)
      const first = run.calls[i - 1].totalEvents
      const kept = select(encodeLogForKernel(events, 12000))
      const isTrace = j => events[j]?.kind === 'tool_call' &&
        JSON.parse(events[j].content).name === 'inspect_context_trace'
      if (!isTrace(first)) throw Error('Expected the trace call first')
      total++
      if (events.every((e, j) => e.kind !== 'user' || kept.includes(j))) allUsers++
      if (kept.some(j => events[j].kind === 'tool_result' && isTrace(j - 1))) anyTrace++
      if (kept.includes(first + 1)) freshTrace++
    }
  }
  console.log(candidate.id, { total, allUsers, anyTrace, freshTrace })
}
JS
```

| Prototype `P2` implementation | All user messages | Any diagnostic trace | **Fresh** diagnostic trace |
|---|---:|---:|---:|
| Newest first (`GEN2_USER_FIRST_NEWEST`) | `10/10` | `10/10` | **`10/10`** |
| Oldest first (`GEN2B_USER_FIRST_OLDEST`) | `10/10` | `10/10` | **`0/10`** |

Both implementations satisfy the prototype's `P2` and show *a* diagnostic trace every time — yet disagree every time on whether the agent sees **fresh** or **stale** evidence about itself. *(This measures counterfactual visibility on fixed histories; installing either in the live experiment would require a proof against that run's active specification.)*

[Theseus](https://github.com/midspiral/theseus-lemmascript) distinguished present behavior from admissible futures. Ariadne asks which of those futures the system can reach through its own efforts: a repair can be legal yet hard to prove, and even when the proof is within reach, the active selector decides how much of its own thread the agent gets to see. **Can we specify and verify that a self-modifying system preserves its own capacity for future self-modification?**

Try a smaller version of that question. Look at [`encodeLogForKernel`](src/meta_harness.ts): call IDs link each tool call to its result, but the selector receives no batch boundaries. Suppose the log ends with a batch of inspection calls and their results. Can you guarantee that the agent sees the whole batch whenever it fits alongside the user messages? Would you need to know exactly where the batch starts?

---

## 5. Anatomy of a Proposal

When an agent calls `propose_projector_revision`, it provides `id`, `specName`, and three verified artifacts:

| Field | What it is |
|---|---|
| `sourceTs` | Pure TypeScript implementing `selectContext(input)` (annotated with `//@ backend dafny` and `//@ verify` so LemmaScript translates it to Dafny). No imports, I/O, or randomness. |
| `specDfy` | A Dafny `Pointwise(...)` predicate stating which outputs are allowed for a given log and budget. |
| `proofDfy` | Two Dafny lemmas: `ProveStrengthensPrev` (new rule implies current rule) and `ProveSatisfiesNext` (`selectContext` satisfies the new rule), plus any helper lemmas. No `assume` or `axiom`. |

Concrete working examples:
- Hand-authored progression (`P0 -> P1 -> P2`) and negative controls: [`prototype/candidates.ts`](prototype/candidates.ts)
- Completed multi-generation proof on an archived live proposal: [`src/assisted_stage3_proof.ts`](src/assisted_stage3_proof.ts)

---

## 6. Repo Map & Optional Live Runs

**Core files to read first:**
- [`specs/root.dfy`](specs/root.dfy) & [`specs/harness.dfy`](specs/harness.dfy) — immutable baseline rules (`P0`) and ratchet proof harness
- [`src/ratchet_gate.ts`](src/ratchet_gate.ts) — proof gate (LemmaScript + Dafny) and isolated worker sanity gate
- [`src/meta_harness.ts`](src/meta_harness.ts) — live hot-swap over Chord with persistent session log and host-only rollback
- [`src/agent_harness.ts`](src/agent_harness.ts) — agent loop, metadata-only inspection tools, and causal prefix replay

**Full write-ups & data:**
- [`DESIGN.md`](DESIGN.md) — why we chose `context-projector` and one control plane
- [`experiments/RESULTS.md`](experiments/RESULTS.md) — full results, proofs, and tables across all live trials
- [`experiments/runs/`](experiments/runs/) — verbatim transcripts and artifacts from every live run

**Optional live LLM runs** (incur API calls; require `OPENAI_API_KEY` and `OPENAI_MODEL`; later stages boot from archived histories so each command runs independently):

```sh
node experiments/live-discovery.ts --condition unforced
node experiments/live-stage2.ts
node experiments/live-stage2-paired-replay.ts --pairs 3 --max-steps 8
node experiments/live-stage2-trace-replay.ts --pairs 4 --max-steps 8
node experiments/live-stage3-pair4-escape.ts --runs-3a 2 --runs-3b 3
```
