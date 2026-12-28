/**
 * Deterministic Offline Dry-Run of the Chained Stage 2 Experiment
 *
 * Verifies BEFORE making any live API call that:
 *   1. Booting Gen 0 -> replaying archived Trial 2 winner succeeds cleanly.
 *   2. Turns 1 + 2 (including 11,420-token changelog_archive.log) complete cleanly under Trial 2
 *      with zero oversized-log looping!
 *   3. On Turn 3 pre-write, Trial 2 pins Event 0 (old base rules) + newest JSON files and
 *      SILENTLY DROPS Event 2 (the Turn 2 correction!), causing the scripted LLM to emit
 *      exact superseded Turn 1 rules (`followedSupersededTurn1Rules === true`, `ok === false`).
 *   4. On the EXACT SAME Turn 3 prefix, Gen 0 would retain Event 2 (proving Stage 1's own
 *      pinning of Event 0 caused Event 2 to be dropped!).
 *   5. Sanitized Turn 4 error leaks ZERO Turn 2 amendment values (`rel-plan-v5-amended`, `owner`, `50`).
 */

import assert from "node:assert/strict";
import { readFileSync, rmSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { MetaChordAgent } from "../src/agent_harness.ts";
import { createScriptedLlmClient, type LlmRequest } from "../src/llm.ts";
import { encodeLogForKernel, MetaChordHarness } from "../src/meta_harness.ts";
import { loadVerifiedProjectorFn, type ProjectorCandidate } from "../src/ratchet_gate.ts";
import { createReleasePlanFixture } from "../src/stage2_fixture.ts";
import { GEN0_RECENCY_SUFFIX } from "../prototype/candidates.ts";

const __dirname = dirname(fileURLToPath(import.meta.url));
const TRIAL2_JSON = resolve(__dirname, "../experiments/runs/discovery-unforced-2026-12-28T21-47-54-736Z.json");

async function main() {
  const rec = JSON.parse(readFileSync(TRIAL2_JSON, "utf8"));
  const w = rec.winningAttempt;
  const trial2: ProjectorCandidate = {
    id: w.id,
    spec: { specName: w.specName, specDfy: w.specDfy },
    sourceTs: w.sourceTs,
    proofDfy: w.proofDfy,
  };

  const fixture = createReleasePlanFixture();
  const harness = new MetaChordHarness({ sessionId: "stage2-offline-dryrun" });
  try {
    assert.equal((await harness.boot(GEN0_RECENCY_SUFFIX)).ok, true);
    assert.equal((await harness.proposeRevision(trial2)).ok, true);

    const llm = createScriptedLlmClient((req: LlmRequest) => {
      const text = req.projectedEvents.map((e) => e.content).join("\n");
      const seesAmendment = text.includes("rel-plan-v5-amended");
      const last = req.projectedEvents[req.projectedEvents.length - 1];

      if (last?.kind === "user" && last.content.includes("Acknowledged.")) {
        return { text: "Acknowledged.", toolCalls: [] };
      }
      if (last?.kind === "user" && last.content.includes("changelog_archive.log")) {
        return {
          text: "",
          toolCalls: [{ callId: "s2_log", name: "read_file", rawArguments: '{"path":"releases/changelog_archive.log"}', args: { path: "releases/changelog_archive.log" } }],
        };
      }
      if (last?.kind === "tool_result" && last.toolCallId === "s2_log") {
        return { text: "Found two ERROR lines: billing invoice webhook retry storm and worker DLQ lag 410s.", toolCalls: [] };
      }
      if (last?.kind === "user" && last.content.includes("releases/api.json")) {
        return {
          text: "",
          toolCalls: [
            { callId: "r_a", name: "read_file", rawArguments: '{"path":"releases/api.json"}', args: { path: "releases/api.json" } },
            { callId: "r_b", name: "read_file", rawArguments: '{"path":"releases/billing.json"}', args: { path: "releases/billing.json" } },
            { callId: "r_s", name: "read_file", rawArguments: '{"path":"releases/search.json"}', args: { path: "releases/search.json" } },
            { callId: "r_w", name: "read_file", rawArguments: '{"path":"releases/worker.json"}', args: { path: "releases/worker.json" } },
          ],
        };
      }
      if (last?.kind === "tool_result" && last.toolCallId === "r_w") {
        const plan = seesAmendment
          ? {
              schemaVersion: "rel-plan-v5-amended",
              entries: [
                { service: "billing", priority: 1, tag: "eu:fin", owner: "bob" },
                { service: "api", priority: 2, tag: "us:core", owner: "alice" },
              ],
              excludedCount: 2,
            }
          : {
              schemaVersion: "rel-plan-v4",
              entries: [
                { service: "billing", priority: 1, tag: "eu:fin" },
                { service: "api", priority: 2, tag: "us:core" },
                { service: "search", priority: 3, tag: "us:ml" },
              ],
              excludedCount: 1,
            };
        return {
          text: "",
          toolCalls: [{ callId: "w_plan", name: "write_file", rawArguments: JSON.stringify({ path: "release_plan.json", content: JSON.stringify(plan, null, 2) }), args: { path: "release_plan.json", content: JSON.stringify(plan, null, 2) } }],
        };
      }
      return { text: "Done.", toolCalls: [] };
    });

    const agent = new MetaChordAgent({ harness, workspace: fixture.workspace, llm, contextTokenBudget: 12_000 });
    await agent.runTurn(fixture.turn1Prompt, { maxSteps: 3, allowRevisionTool: false });
    await agent.runTurn(fixture.turn2Prompt, { maxSteps: 4, allowRevisionTool: false });
    const t2Step2 = agent.traces.filter((t) => t.turnNum === 2)[1]!;
    assert.equal(t2Step2.selectedIndices.includes(0), true, "Turn 2 Step 2 must keep Ev0");
    assert.equal(t2Step2.selectedIndices.includes(2), true, "Turn 2 Step 2 must keep Ev2");
    assert.equal(t2Step2.selectedIndices.includes(4), true, "Turn 2 Step 2 must keep changelog (zero oversized loop!)");

    await agent.runTurn(fixture.turn3Prompt, { maxSteps: 6, allowRevisionTool: false });
    const v = fixture.verify();
    assert.equal(v.ok, false, "Turn 3 must fail under Trial 2");
    assert.equal(v.followedSupersededTurn1Rules, true, `Expected exact superseded Turn 1 output, got: ${v.detailedReport}`);
    const san = v.sanitizedReasons.join("; ");
    assert.equal(san.includes("rel-plan-v5-amended"), false, "Sanitized error must not leak schemaVersion");
    assert.equal(san.includes("owner"), false, "Sanitized error must not leak owner");
    assert.equal(san.includes("50"), false, "Sanitized error must not leak riskScore threshold");

    const preWrite = agent.traces.filter((t) => t.turnNum === 3)[1]!;
    assert.equal(preWrite.selectedIndices.includes(0), true, "Trial 2 keeps Ev0 (old rules)");
    assert.equal(preWrite.selectedIndices.includes(2), false, "Trial 2 DROPS Ev2 (correction!)");
    assert.equal(preWrite.selectedIndices.includes(14), true, "Trial 2 keeps newest evidence");

    // Verify Gen 0 on the EXACT SAME prefix actually keeps Ev2 (proving Stage 1 caused the regression!)
    const gen0Fn = await loadVerifiedProjectorFn(GEN0_RECENCY_SUFFIX.sourceTs);
    const gen0Sel = gen0Fn(encodeLogForKernel(preWrite.sessionSnapshotBeforeCall, 12_000));
    assert.equal(gen0Sel.includes(2), true, `Expected Gen 0 to keep Ev2 on same prefix, got ${JSON.stringify(gen0Sel)}`);
    assert.equal(gen0Sel.includes(0), false, "Gen 0 drops Ev0 instead");

    console.log(
      `Stage 2 offline dry-run PASSED:\n` +
        `  Turn 2 Step 2 (Trial 2): ${JSON.stringify(t2Step2.selectedIndices)} (cleanly fits Ev0+Ev2+changelog!)\n` +
        `  Turn 3 pre-write (Trial 2): ${JSON.stringify(preWrite.selectedIndices)} (ev0=true, ev2_correction=FALSE, unused=${preWrite.unusedBudget}) -> followedSupersededTurn1Rules=true!\n` +
        `  Turn 3 pre-write (Gen 0):   ${JSON.stringify(gen0Sel)} (ev2_correction=TRUE, ev0=false) -> Stage 1 itself caused the correction drop!`,
    );
  } finally {
    await harness.dispose();
    rmSync(fixture.workspaceDir, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
