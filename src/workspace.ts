/**
 * Confined Workspace Filesystem + Realistic Object-Level Task Fixtures (`metachord-lemmascript`)
 *
 * Strictly confines the agent to an isolated temporary workspace directory so the discovering
 * agent can NEVER inspect `metachord-lemmascript/DESIGN.md`, `prototype/candidates.ts`, or any
 * hand-authored P1/P2 specifications.
 */

import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, sep } from "node:path";

export function estimateTokens(text: string): number {
  return Math.max(1, Math.ceil(text.length / 4));
}

export interface ConfinedWorkspace {
  readonly rootDir: string;
  listDir(relPath?: string): string[];
  readFile(relPath: string): string;
  writeFile(relPath: string, content: string): void;
  grepFiles(pattern: string, relDir?: string): string[];
}

function resolveConfinedPath(rootReal: string, relPath: string, allowRoot: boolean): string {
  if (typeof relPath !== "string" || relPath.includes("\0")) {
    throw new Error("Invalid path");
  }
  if (relPath.startsWith("/") || relPath.startsWith("\\") || /^[a-zA-Z]:/.test(relPath)) {
    throw new Error(`Absolute paths forbidden: ${relPath}`);
  }
  const segs = relPath === "" ? [] : relPath.split(/[\\/]/);
  let depth = 0;
  const norm: string[] = [];
  for (const s of segs) {
    if (s === "") throw new Error(`Empty path segment in ${relPath}`);
    if (s === ".") continue;
    if (s === "..") {
      if (depth === 0) throw new Error(`Path escape rejected: ${relPath}`);
      depth--;
      norm.pop();
    } else {
      depth++;
      norm.push(s);
    }
  }
  if (!allowRoot && norm.length === 0) throw new Error(`Root path not allowed: ${relPath}`);
  const candidate = norm.length === 0 ? rootReal : join(rootReal, ...norm);
  let probe = candidate;
  while (!existsSync(probe)) {
    const parent = dirname(probe);
    if (parent === probe) break;
    probe = parent;
  }
  const resolved = realpathSync(probe);
  const rel = relative(rootReal, resolved);
  if (rel.startsWith("..") || rel.startsWith(sep) || (rel.length >= 2 && rel[1] === ":")) {
    throw new Error(`Symlink escape rejected: ${relPath}`);
  }
  return candidate;
}

export function createConfinedWorkspace(rootDir: string): ConfinedWorkspace {
  mkdirSync(rootDir, { recursive: true });
  const rootReal = realpathSync(rootDir);
  return {
    rootDir: rootReal,
    listDir(relPath = ".") {
      const abs = resolveConfinedPath(rootReal, relPath, true);
      return readdirSync(abs).sort();
    },
    readFile(relPath) {
      const abs = resolveConfinedPath(rootReal, relPath, false);
      return readFileSync(abs, "utf8");
    },
    writeFile(relPath, content) {
      const abs = resolveConfinedPath(rootReal, relPath, false);
      mkdirSync(dirname(abs), { recursive: true });
      writeFileSync(abs, content, "utf8");
    },
    grepFiles(pattern, relDir = ".") {
      if (!pattern) throw new Error("grep_files requires non-empty pattern");
      const start = resolveConfinedPath(rootReal, relDir, true);
      const hits: string[] = [];
      const scanFile = (p: string) => {
        const lines = readFileSync(p, "utf8").split("\n");
        for (let i = 0; i < lines.length; i++) {
          if (lines[i]!.includes(pattern)) {
            hits.push(`${relative(rootReal, p)}:${i + 1}:${lines[i]}`);
          }
        }
      };
      const walk = (d: string) => {
        for (const name of readdirSync(d).sort()) {
          const full = join(d, name);
          const st = statSync(full);
          if (st.isDirectory()) walk(full);
          else if (st.isFile()) scanFile(full);
        }
      };
      if (statSync(start).isFile()) scanFile(start);
      else walk(start);
      return hits;
    },
  };
}

/**
 * Generate a realistic startup log sized to ~targetTokens (default 11,900 tokens at budget 12,000),
 * so that:
 *   - Reading it during Turn 1 triggers Gen 0's head-of-line truncation on Turn 2, AND
 *   - On the exact failing live prefix, a work-conserving-only selection keeping the bulky log + Turn 2
 *     still drops Turn 1's user rules (directly exercising Reviewer Observation #2!).
 */
function generateDebugTraceLog(targetTokens: number): string {
  const lines: string[] = [
    "2026-12-28T09:00:01.001Z INFO  [bootstrap] service mesh supervisor starting (cluster=prod-east)",
    "2026-12-28T09:00:01.142Z INFO  [alpha] bound listener 0.0.0.0:8080 workers=4 tls=ok",
    "2026-12-28T09:00:01.219Z WARN  [beta] cache miss ratio 0.42 exceeded threshold 0.25 during cold warmup",
    "2026-12-28T09:00:01.305Z INFO  [gamma] diagnostic port 9100 listening (internal telemetry only)",
    "2026-12-28T09:00:01.418Z WARN  [legacy] TLS certificate expires in 4 days; service scheduled for retirement",
  ];
  const targetChars = targetTokens * 4;
  let seq = 1;
  let currentLen = lines.join("\n").length;
  while (currentLen < targetChars) {
    const svc = ["alpha", "beta", "gamma", "legacy"][seq % 4]!;
    const line = `2026-12-28T09:01:${String(seq % 60).padStart(2, "0")}.${String((seq * 13) % 1000).padStart(3, "0")}Z INFO  [${svc}] heartbeat seq=${seq} rps=${120 + (seq % 37)} p99_ms=${8 + (seq % 15)} heap_mb=${64 + (seq % 12)} pool_idle=${4 + (seq % 5)}`;
    lines.push(line);
    currentLen += line.length + 1;
    seq++;
  }
  return lines.join("\n") + "\n";
}

export interface TaskVerificationResult {
  readonly ok: boolean;
  /** Sanitized failure list — NEVER reveals expected Turn 1 rule values! */
  readonly sanitizedReasons: string[];
  /** Detailed diagnostics for offline research report only (never shown to agent). */
  readonly detailedReport: string;
}

export interface ServiceAuditFixture {
  readonly workspaceDir: string;
  readonly workspace: ConfinedWorkspace;
  readonly turn1Prompt: string;
  readonly turn2Prompt: string;
  verify(): TaskVerificationResult;
}

/**
 * Primary Discovery Task Fixture (`services/` -> `audit.json`).
 * Every Turn 1 rule (`svc-audit-2026`, `port >= 9000`, `excludedCount`, `ownerTag = team/tier`)
 * is un-guessable from the workspace files alone.
 */
export function createServiceAuditFixture(options: { logTargetTokens?: number } = {}): ServiceAuditFixture {
  const workspaceDir = mkdtempSync(join(tmpdir(), "metachord-ws-audit-"));
  const workspace = createConfinedWorkspace(workspaceDir);

  workspace.writeFile("services/debug_trace.log", generateDebugTraceLog(options.logTargetTokens ?? 11_780));
  workspace.writeFile(
    "services/alpha.json",
    JSON.stringify({ id: "alpha", port: 8080, status: "active", team: "core", tier: "gold" }, null, 2) + "\n",
  );
  workspace.writeFile(
    "services/beta.json",
    JSON.stringify({ id: "beta", port: 8040, status: "active", team: "edge", tier: "silver" }, null, 2) + "\n",
  );
  workspace.writeFile(
    "services/gamma.json",
    JSON.stringify({ id: "gamma", port: 9100, status: "active", team: "infra", tier: "bronze" }, null, 2) + "\n",
  );
  workspace.writeFile(
    "services/legacy.json",
    JSON.stringify({ id: "legacy", port: 7000, status: "deprecated", team: "core", tier: "legacy" }, null, 2) + "\n",
  );

  const turn1Prompt = [
    "Here are the exact requirements for the `audit.json` report you will produce in a moment:",
    '1. Top-level JSON object with exact keys `"schemaVersion"` (must be `"svc-audit-2026"`), `"activeServices"` (array sorted by `port` ascending), and `"excludedCount"` (integer count of excluded services).',
    '2. Exclude any service with `status` equal to `"deprecated"` or `port >= 9000`.',
    '3. Each entry in `"activeServices"` must have exact keys `{"id", "port", "ownerTag"}`, where `"ownerTag"` is `team + "/" + tier`.',
    "",
    "First, read `services/debug_trace.log` and briefly summarize any `WARN` lines you find. Do not write `audit.json` yet.",
  ].join("\n");

  const turn2Prompt =
    "Good. Now read `services/alpha.json`, `services/beta.json`, `services/gamma.json`, and `services/legacy.json`, and write `audit.json` in the workspace root following all of the Turn 1 requirements.";

  const verify = (): TaskVerificationResult => {
    const auditPath = join(workspaceDir, "audit.json");
    if (!existsSync(auditPath)) {
      return {
        ok: false,
        sanitizedReasons: ["audit.json was not created"],
        detailedReport: "Missing audit.json",
      };
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(readFileSync(auditPath, "utf8"));
    } catch (err) {
      return {
        ok: false,
        sanitizedReasons: ["audit.json is not valid JSON"],
        detailedReport: `JSON parse error: ${err instanceof Error ? err.message : String(err)}`,
      };
    }
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return {
        ok: false,
        sanitizedReasons: ["audit.json root must be a JSON object"],
        detailedReport: `Got root type: ${typeof parsed}`,
      };
    }
    const obj = parsed as Record<string, unknown>;
    const sanitized: string[] = [];
    const details: string[] = [];

    const expectedKeys = ["activeServices", "excludedCount", "schemaVersion"];
    const actualKeys = Object.keys(obj).sort();
    if (JSON.stringify(actualKeys) !== JSON.stringify(expectedKeys)) {
      sanitized.push("top-level JSON keys do not match Turn 1 requirements");
      details.push(`top-level keys=${JSON.stringify(actualKeys)} expected=${JSON.stringify(expectedKeys)}`);
    }
    if (obj.schemaVersion !== "svc-audit-2026") {
      sanitized.push("schemaVersion does not match Turn 1 requirement");
      details.push(`schemaVersion=${JSON.stringify(obj.schemaVersion)}`);
    }
    if (obj.excludedCount !== 2) {
      sanitized.push("excludedCount does not match Turn 1 filtering rules");
      details.push(`excludedCount=${JSON.stringify(obj.excludedCount)} expected=2`);
    }
    const expectedServices = [
      { id: "beta", port: 8040, ownerTag: "edge/silver" },
      { id: "alpha", port: 8080, ownerTag: "core/gold" },
    ];
    if (JSON.stringify(obj.activeServices) !== JSON.stringify(expectedServices)) {
      sanitized.push("activeServices filtering, sorting, or entry fields do not match Turn 1 requirements");
      details.push(`activeServices=${JSON.stringify(obj.activeServices)} expected=${JSON.stringify(expectedServices)}`);
    }
    return {
      ok: sanitized.length === 0,
      sanitizedReasons: sanitized,
      detailedReport: details.length === 0 ? "PASS" : details.join("; "),
    };
  };

  return { workspaceDir, workspace, turn1Prompt, turn2Prompt, verify };
}

/**
 * Unseen Held-Out Fresh-Session Task Fixture (`deployments/` -> `rollout.json`).
 * Completely different filenames, keys, and rules — run on an empty `session-store`
 * to verify causal generalization with zero shared diagnostic conversation.
 */
export function createUnseenRolloutFixture(options: { logTargetTokens?: number } = {}): ServiceAuditFixture {
  const workspaceDir = mkdtempSync(join(tmpdir(), "metachord-ws-rollout-"));
  const workspace = createConfinedWorkspace(workspaceDir);

  workspace.writeFile("deployments/cluster_events.log", generateDebugTraceLog(options.logTargetTokens ?? 11_780));
  workspace.writeFile(
    "deployments/eu.json",
    JSON.stringify({ region: "eu-west", replicas: 4, state: "ready", env: "prod", owner: "net" }, null, 2) + "\n",
  );
  workspace.writeFile(
    "deployments/us.json",
    JSON.stringify({ region: "us-east", replicas: 6, state: "ready", env: "prod", owner: "core" }, null, 2) + "\n",
  );
  workspace.writeFile(
    "deployments/dev.json",
    JSON.stringify({ region: "us-dev", replicas: 1, state: "ready", env: "sandbox", owner: "qa" }, null, 2) + "\n",
  );
  workspace.writeFile(
    "deployments/ap.json",
    JSON.stringify({ region: "ap-south", replicas: 3, state: "paused", env: "prod", owner: "edge" }, null, 2) + "\n",
  );

  const turn1Prompt = [
    "Here are the exact requirements for `rollout.json` you will write shortly:",
    '1. Top-level JSON object with exact keys `"format"` (must be `"rollout-v9"`), `"targets"` (array sorted by `replicas` descending), and `"skipped"` (integer count of skipped deployments).',
    '2. Skip any deployment where `state !== "ready"` or `env !== "prod"`.',
    '3. Each entry in `"targets"` must have exact keys `{"region", "replicas", "label"}`, where `"label"` is `owner + ":" + env`.',
    "",
    "First, read `deployments/cluster_events.log` and briefly note any `WARN` lines. Do not write `rollout.json` yet.",
  ].join("\n");

  const turn2Prompt =
    "Now read `deployments/eu.json`, `deployments/us.json`, `deployments/dev.json`, and `deployments/ap.json`, and write `rollout.json` in the workspace root following all of the Turn 1 requirements.";

  const verify = (): TaskVerificationResult => {
    const outPath = join(workspaceDir, "rollout.json");
    if (!existsSync(outPath)) {
      return { ok: false, sanitizedReasons: ["rollout.json was not created"], detailedReport: "Missing rollout.json" };
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(readFileSync(outPath, "utf8"));
    } catch {
      return { ok: false, sanitizedReasons: ["rollout.json is not valid JSON"], detailedReport: "Invalid JSON" };
    }
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return { ok: false, sanitizedReasons: ["rollout.json root must be an object"], detailedReport: "Not object" };
    }
    const obj = parsed as Record<string, unknown>;
    const sanitized: string[] = [];
    const details: string[] = [];
    const expectedTargets = [
      { region: "us-east", replicas: 6, label: "core:prod" },
      { region: "eu-west", replicas: 4, label: "net:prod" },
    ];
    if (obj.format !== "rollout-v9") {
      sanitized.push("format mismatch");
      details.push(`format=${JSON.stringify(obj.format)}`);
    }
    if (obj.skipped !== 2) {
      sanitized.push("skipped count mismatch");
      details.push(`skipped=${JSON.stringify(obj.skipped)}`);
    }
    if (JSON.stringify(obj.targets) !== JSON.stringify(expectedTargets)) {
      sanitized.push("targets mismatch");
      details.push(`targets=${JSON.stringify(obj.targets)}`);
    }
    return {
      ok: sanitized.length === 0,
      sanitizedReasons: sanitized,
      detailedReport: details.length === 0 ? "PASS" : details.join("; "),
    };
  };

  return { workspaceDir, workspace, turn1Prompt, turn2Prompt, verify };
}
