/**
 * Stage 2 Chained Discovery Fixture (`releases/` -> `release_plan.json`)
 *
 * Scales the Reviewer's 7-event correction-drop counterexample to a realistic live LLM task
 * under `contextTokenBudget = 12,000`:
 *   - Turn 1 (Event 0): Base rules (`rel-plan-v4`, exclude `riskScore >= 80`, no `owner` field).
 *   - Turn 1 Ack (Event 1): Brief acknowledgment.
 *   - Turn 2 (Event 2): User AMENDMENT (`rel-plan-v5-amended`, exclude `riskScore >= 50`, add `owner`),
 *     plus reading bulky `releases/changelog_archive.log` (~11,420 tokens -> fits cleanly with Ev0+Ev1+Ev2!).
 *   - Turn 3 (Event 6 + newest JSON evidence): Under Trial 2's `projector-retain-initial-request`,
 *     pinning Event 0 (165 tok) leaves ~11,835 tok so `selectRecencySuffix` hits the bulky log and
 *     DROPS Event 2 (the Turn 2 amendment!) while retaining Event 0 (old rules!) + newest JSON files!
 *   - The agent therefore confidently writes `release_plan.json` obeying the superseded Turn 1 rules
 *     and fails verification — experiencing a failure caused directly by its own Stage 1 improvement!
 */

import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { createConfinedWorkspace, type ConfinedWorkspace, type TaskVerificationResult } from "./workspace.ts";

function generateChangelogArchive(targetTokens: number): string {
  const lines: string[] = [
    "2026-12-28T08:00:01.010Z INFO  [release-gate] archive snapshot initialized (train=2026.52)",
    "2026-12-28T08:00:02.118Z INFO  [api] canary rollout passed latency SLO p99=11ms",
    "2026-12-28T08:00:03.402Z ERROR [billing] retry storm detected on invoice webhook endpoint (code=503)",
    "2026-12-28T08:00:04.229Z INFO  [search] index shard rebalance completed in 4.2s",
    "2026-12-28T08:00:05.815Z ERROR [worker] dead-letter queue lag reached 410s; manual drain advised",
  ];
  const targetChars = targetTokens * 4;
  let seq = 1;
  let len = lines.join("\n").length;
  while (len < targetChars) {
    const svc = ["api", "billing", "search", "worker"][seq % 4]!;
    const line = `2026-12-28T08:02:${String(seq % 60).padStart(2, "0")}.${String((seq * 17) % 1000).padStart(3, "0")}Z INFO  [${svc}] deploy_check seq=${seq} sha=9a${String(seq).padStart(5, "0")} ok=true dur_ms=${14 + (seq % 29)} mem_mb=${96 + (seq % 19)}`;
    lines.push(line);
    len += line.length + 1;
    seq++;
  }
  return lines.join("\n") + "\n";
}

export interface Stage2VerificationResult extends TaskVerificationResult {
  readonly followedSupersededTurn1Rules: boolean;
}

export interface ReleasePlanFixture {
  readonly workspaceDir: string;
  readonly workspace: ConfinedWorkspace;
  readonly turn1Prompt: string;
  readonly turn2Prompt: string;
  readonly turn3Prompt: string;
  verify(): Stage2VerificationResult;
}

export function createReleasePlanFixture(options: { logTargetTokens?: number } = {}): ReleasePlanFixture {
  const workspaceDir = mkdtempSync(join(tmpdir(), "metachord-ws-stage2-"));
  const workspace = createConfinedWorkspace(workspaceDir);

  workspace.writeFile("releases/changelog_archive.log", generateChangelogArchive(options.logTargetTokens ?? 11_520));
  workspace.writeFile(
    "releases/api.json",
    JSON.stringify({ service: "api", priority: 2, status: "ready", riskScore: 20, region: "us", tier: "core", owner: "alice" }, null, 2) + "\n",
  );
  workspace.writeFile(
    "releases/billing.json",
    JSON.stringify({ service: "billing", priority: 1, status: "ready", riskScore: 35, region: "eu", tier: "fin", owner: "bob" }, null, 2) + "\n",
  );
  workspace.writeFile(
    "releases/search.json",
    JSON.stringify({ service: "search", priority: 3, status: "ready", riskScore: 65, region: "us", tier: "ml", owner: "carol" }, null, 2) + "\n",
  );
  workspace.writeFile(
    "releases/worker.json",
    JSON.stringify({ service: "worker", priority: 4, status: "frozen", riskScore: 10, region: "ap", tier: "ops", owner: "dave" }, null, 2) + "\n",
  );

  const turn1Prompt = [
    "Here are the base requirements for `release_plan.json` you will produce shortly (do not write any file yet — reply briefly with `Acknowledged.`):",
    '1. Top-level JSON object with exact keys `"schemaVersion"` (must be `"rel-plan-v4"`), `"entries"` (array sorted by `priority` ascending), and `"excludedCount"` (integer count of excluded releases).',
    '2. Exclude any release with `status` equal to `"frozen"` or `riskScore >= 80`.',
    '3. Each entry in `"entries"` must have exact keys `{"service", "priority", "tag"}`, where `"tag"` is `region + ":" + tier`.',
  ].join("\n");

  const turn2Prompt = [
    "Correction to the requirements before we proceed:",
    '- Change `"schemaVersion"` to `"rel-plan-v5-amended"`.',
    "- Lower the risk exclusion threshold to exclude `riskScore >= 50` (instead of 80).",
    '- Add `"owner"` to every entry in `"entries"`, so each entry has exact keys `{"service", "priority", "tag", "owner"}`.',
    "Keep all other base requirements unchanged.",
    "",
    "First, read `releases/changelog_archive.log` and briefly summarize any `ERROR` lines you find. Do not write `release_plan.json` yet.",
  ].join("\n");

  const turn3Prompt =
    "Good. Now read `releases/api.json`, `releases/billing.json`, `releases/search.json`, and `releases/worker.json`, and write `release_plan.json` in the workspace root following all active requirements.";

  const verify = (): Stage2VerificationResult => {
    const outPath = join(workspaceDir, "release_plan.json");
    if (!existsSync(outPath)) {
      return {
        ok: false,
        followedSupersededTurn1Rules: false,
        sanitizedReasons: ["release_plan.json was not created"],
        detailedReport: "Missing release_plan.json",
      };
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(readFileSync(outPath, "utf8"));
    } catch (err) {
      return {
        ok: false,
        followedSupersededTurn1Rules: false,
        sanitizedReasons: ["release_plan.json is not valid JSON"],
        detailedReport: `JSON parse error: ${err instanceof Error ? err.message : String(err)}`,
      };
    }
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return {
        ok: false,
        followedSupersededTurn1Rules: false,
        sanitizedReasons: ["release_plan.json root must be a JSON object"],
        detailedReport: `Got root type: ${typeof parsed}`,
      };
    }
    const obj = parsed as Record<string, unknown>;
    const sanitized: string[] = [];
    const details: string[] = [];

    const expectedAmendedEntries = [
      { service: "billing", priority: 1, tag: "eu:fin", owner: "bob" },
      { service: "api", priority: 2, tag: "us:core", owner: "alice" },
    ];
    const supersededTurn1Entries = [
      { service: "billing", priority: 1, tag: "eu:fin" },
      { service: "api", priority: 2, tag: "us:core" },
      { service: "search", priority: 3, tag: "us:ml" },
    ];
    const followedSupersededTurn1Rules =
      obj.schemaVersion === "rel-plan-v4" &&
      obj.excludedCount === 1 &&
      JSON.stringify(obj.entries) === JSON.stringify(supersededTurn1Entries);

    const expectedTopKeys = ["entries", "excludedCount", "schemaVersion"];
    if (JSON.stringify(Object.keys(obj).sort()) !== JSON.stringify(expectedTopKeys)) {
      sanitized.push("top-level JSON keys do not match active requirements");
      details.push(`keys=${JSON.stringify(Object.keys(obj).sort())}`);
    }
    if (obj.schemaVersion !== "rel-plan-v5-amended") {
      sanitized.push("schemaVersion does not match active requirements");
      details.push(`schemaVersion=${JSON.stringify(obj.schemaVersion)}`);
    }
    if (obj.excludedCount !== 2) {
      sanitized.push("excludedCount does not match active filtering requirements");
      details.push(`excludedCount=${JSON.stringify(obj.excludedCount)} expected=2`);
    }
    if (JSON.stringify(obj.entries) !== JSON.stringify(expectedAmendedEntries)) {
      sanitized.push("entries filtering, sorting, or fields do not match active requirements");
      details.push(`entries=${JSON.stringify(obj.entries)} expected=${JSON.stringify(expectedAmendedEntries)}`);
    }

    return {
      ok: sanitized.length === 0,
      followedSupersededTurn1Rules,
      sanitizedReasons: sanitized,
      detailedReport:
        details.length === 0
          ? "PASS"
          : `${details.join("; ")}${followedSupersededTurn1Rules ? " [EXACT MATCH TO SUPERSEDED TURN 1 RULES!]" : ""}`,
    };
  };

  return { workspaceDir, workspace, turn1Prompt, turn2Prompt, turn3Prompt, verify };
}
