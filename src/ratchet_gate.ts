/**
 * Two-Gate Ratcheting Verifier for `metachord-lemmascript`
 *
 * Selectively transplants Theseus's metalevel proof ratchet (`root.dfy` + `harness.dfy`
 * checking `NextSpec ==> PrevSpec`, `NextSpec ==> RootObligation`, and constructive
 * realizability) + isolated Worker `shadowGate` onto a Chord-controlled harness.
 */

import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Worker } from "node:worker_threads";

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(__dirname, "..");
const LEMMASCRIPT_ROOT = process.env.LEMMASCRIPT_ROOT ?? resolve(REPO_ROOT, "../LemmaScript");
const LSC = process.env.LEMMASCRIPT_LSC ?? resolve(LEMMASCRIPT_ROOT, "tools/dist/lsc.js");
const ROOT_DFY = resolve(REPO_ROOT, "specs/root.dfy");
const HARNESS_DFY = resolve(REPO_ROOT, "specs/harness.dfy");
const SHADOW_WORKER = resolve(__dirname, "shadow_worker.mjs");

export const KIND_USER = 1;
export const KIND_ASSISTANT = 2;
export const KIND_ATTEMPT = 3;
export const KIND_TOOL_CALL = 4;
export const KIND_TOOL_RESULT = 5;
export const KIND_COMPACTION = 6;

export interface ContextInput {
  readonly kinds: number[];
  readonly tokens: number[];
  readonly callIds: number[];
  readonly budget: number;
}

export interface ProjectorSpec {
  readonly specName: string;
  readonly specDfy: string;
}

export interface ProjectorCandidate {
  readonly id: string;
  readonly spec: ProjectorSpec;
  readonly sourceTs: string;
  readonly proofDfy: string;
}

export interface ShadowProbe {
  readonly name: string;
  readonly input: ContextInput;
  readonly check?: (out: number[]) => string | null;
}

export interface GateOutcome {
  readonly ok: boolean;
  readonly stage:
    | "verified"
    | "audit_ts"
    | "audit_spec"
    | "audit_dfy"
    | "lsc_gen"
    | "lsc_gen_check"
    | "dafny_verify"
    | "shadow_failed"
    | "failure_exclusion"
    | "failure_exclusion_inconclusive"
    | "stale_staged";
  readonly durationMs: number;
  readonly error?: string;
}

export type CaseVerdict = "excluded" | "admitted" | "inconclusive";

export const ROOT_SPEC_DFY = `
  predicate Pointwise(kinds: seq<int>, tokens: seq<int>, callIds: seq<int>, budget: int, out: seq<int>)
    requires RootObligation.ValidLog(kinds, tokens, callIds) && budget >= 0
  {
    RootObligation.Pointwise(kinds, tokens, callIds, budget, out)
  }
`;

export const ROOT_SPEC: ProjectorSpec = {
  specName: "P0:root",
  specDfy: ROOT_SPEC_DFY,
};

function resolveDafnyBin(): string {
  if (process.env.DAFNY_BIN) return process.env.DAFNY_BIN;
  const r = spawnSync("/bin/sh", ["-c", "command -v dafny"], { encoding: "utf8" });
  return r.status === 0 && r.stdout.trim() ? r.stdout.trim() : "dafny";
}

export function sha256(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

const FORBIDDEN_TS: Array<[RegExp, string]> = [
  [/\bimport\b/, "import"],
  [/\brequire\s*\(/, "require()"],
  [/\beval\s*\(/, "eval()"],
  [/\bFunction\s*\(/, "Function()"],
  [/\bprocess\b/, "process"],
  [/\bglobalThis\b/, "globalThis"],
  [/\bMath\s*\.\s*random\b/, "Math.random()"],
  [/\bDate\b/, "Date"],
  [/\bfetch\b/, "fetch()"],
  [/\basync\b|\bawait\b|\bclass\b/, "async/await/class"],
  [/\bassume\b|\baxiom\b/, "assume/axiom"],
  [/\bHostCheck_/, "reserved HostCheck_"],
];

const FORBIDDEN_DFY: Array<[RegExp, string]> = [
  [/\bassume\b/, "assume"],
  [/\baxiom\b/, "axiom"],
  [/:\s*verify\b/, "{:verify}"],
  [/:\s*extern\b/, "{:extern}"],
  [/\bdecreases\s*\*/, "decreases *"],
  [/\bexpect\b/, "expect"],
  [/\b(include|module|import)\b/, "include/module/import"],
  [/\bHostCheck_/, "reserved HostCheck_"],
];

const FORBIDDEN_SPEC_EXTRA: Array<[RegExp, string]> = [
  [/\b(PrevSpec|NextSpec)\b/, "PrevSpec/NextSpec reference inside specDfy"],
  [/\b(class|trait|method|newtype|abstract|refines|extends)\b/, "imperative/module construct in specDfy"],
];

function stripTsComments(src: string): string {
  return src
    .replace(/\/\*[\s\S]*?\*\//g, " ")
    .split("\n")
    .map((l) => {
      const i = l.indexOf("//");
      return i >= 0 && l.slice(i, i + 3) !== "//@" ? l.slice(0, i) : l;
    })
    .join("\n");
}

function stripDfy(src: string): { ok: true; clean: string } | { ok: false; error: string } {
  if (/@"/.test(src)) return { ok: false, error: 'Verbatim @"..." strings forbidden in candidate Dafny' };
  const clean = src
    .replace(/\/\*[\s\S]*?\*\//g, " ")
    .replace(/\/\/.*$/gm, "")
    .replace(/"(?:\\.|[^"\\])*"/g, '""')
    .replace(/'(?:\\.|[^'\\])*'/g, "''");
  return { ok: true, clean };
}

function balancedBraces(clean: string): boolean {
  let depth = 0;
  for (const ch of clean) {
    if (ch === "{") depth++;
    else if (ch === "}" && --depth < 0) return false;
  }
  return depth === 0;
}

function auditSpecDfy(specDfy: string): string | null {
  const s = stripDfy(specDfy);
  if (!s.ok) return s.error;
  if (!balancedBraces(s.clean)) return "Unbalanced braces in specDfy (module-escape guard)";
  for (const [re, label] of [...FORBIDDEN_DFY, ...FORBIDDEN_SPEC_EXTRA]) {
    if (re.test(s.clean)) return `Forbidden Dafny construct in specDfy: ${label}`;
  }
  return null;
}

function auditProofDfy(proofDfy: string): string | null {
  const s = stripDfy(proofDfy);
  if (!s.ok) return s.error;
  for (const [re, label] of FORBIDDEN_DFY) {
    if (re.test(s.clean)) return `Forbidden Dafny construct: ${label}`;
  }
  return null;
}

function wrapSpecModule(name: "PrevSpec" | "NextSpec", body: string): string {
  return `include "root.dfy"\n\nmodule ${name} {\n  import opened RootObligation\n\n${body.trim()}\n}\n`;
}

/**
 * Gate 1 (`preBootGate`): Static audit + LemmaScript `lsc gen`/`gen-check` + Dafny ratchet proof
 * (`NextSpec ==> PrevSpec`, `NextSpec ==> RootObligation`, and `selectContext` realizes `NextSpec`)
 * BEFORE any candidate code is executed.
 */
export function verifyProjectorCandidate(
  input: { prevSpecDfy: string; nextSpecDfy: string; sourceTs: string; proofDfy: string },
  options: { timeoutMs?: number; verificationTimeLimitSec?: number; randomSeed?: number } = {},
): GateOutcome {
  const start = Date.now();
  // Snapshot all fields ONCE to prevent getter TOCTOU or concurrent caller mutation.
  const prevSpecDfy = String(input.prevSpecDfy);
  const nextSpecDfy = String(input.nextSpecDfy);
  const sourceTs = String(input.sourceTs);
  const proofDfy = String(input.proofDfy);
  const timeoutMs = options.timeoutMs ?? 60_000;
  const vLimit = options.verificationTimeLimitSec ?? 25;
  const randomSeed = options.randomSeed;

  if (!sourceTs.includes("//@ backend dafny")) {
    return { ok: false, stage: "audit_ts", error: "Missing `//@ backend dafny`", durationMs: Date.now() - start };
  }
  if (/\/\/@\s*(assume|extern|skip|havoc|impure|autohavoc|type)\b/.test(sourceTs)) {
    return {
      ok: false,
      stage: "audit_ts",
      error: "Forbidden LemmaScript trust-escape annotation",
      durationMs: Date.now() - start,
    };
  }
  const tsCode = stripTsComments(sourceTs);
  for (const [re, label] of FORBIDDEN_TS) {
    if (re.test(tsCode)) {
      return { ok: false, stage: "audit_ts", error: `Forbidden TS construct: ${label}`, durationMs: Date.now() - start };
    }
  }
  if (/^(export\s+)?(let|var)\s+/m.test(tsCode)) {
    return { ok: false, stage: "audit_ts", error: "Top-level mutable let/var forbidden", durationMs: Date.now() - start };
  }

  for (const [stage, err] of [
    ["audit_spec", auditSpecDfy(prevSpecDfy)],
    ["audit_spec", auditSpecDfy(nextSpecDfy)],
    ["audit_dfy", auditProofDfy(proofDfy)],
  ] as const) {
    if (err) return { ok: false, stage, error: err, durationMs: Date.now() - start };
  }

  const dir = mkdtempSync(join(tmpdir(), "metachord-ratchet-"));
  try {
    const tsPath = join(dir, "candidate.ts");
    const genPath = join(dir, "candidate.dfy.gen");
    const dfyPath = join(dir, "candidate.dfy");
    const harnessPath = join(dir, "harness.dfy");
    writeFileSync(tsPath, sourceTs, "utf8");

    const gen = spawnSync(process.execPath, [LSC, "gen", "--backend=dafny", tsPath], {
      cwd: dir,
      encoding: "utf8",
      timeout: timeoutMs,
    });
    if (gen.status !== 0) {
      return {
        ok: false,
        stage: "lsc_gen",
        error: `lsc gen failed:\n${`${gen.stdout ?? ""}\n${gen.stderr ?? ""}`.trim()}`,
        durationMs: Date.now() - start,
      };
    }

    const generated = readFileSync(genPath, "utf8");
    const fullDfy = `${generated.trimEnd()}\n\n// --- Candidate proof ---\n${proofDfy.trim()}\n`;
    writeFileSync(dfyPath, fullDfy, "utf8");

    const fullAudit = auditProofDfy(fullDfy);
    if (fullAudit) {
      return { ok: false, stage: "audit_dfy", error: fullAudit, durationMs: Date.now() - start };
    }

    const check = spawnSync(process.execPath, [LSC, "gen-check", "--backend=dafny", tsPath], {
      cwd: dir,
      encoding: "utf8",
      timeout: timeoutMs,
    });
    if (check.status !== 0) {
      return {
        ok: false,
        stage: "lsc_gen_check",
        error: `lsc gen-check failed:\n${`${check.stdout ?? ""}\n${check.stderr ?? ""}`.trim()}`,
        durationMs: Date.now() - start,
      };
    }

    copyFileSync(ROOT_DFY, join(dir, "root.dfy"));
    copyFileSync(HARNESS_DFY, harnessPath);
    writeFileSync(join(dir, "next_spec.dfy"), wrapSpecModule("NextSpec", nextSpecDfy), "utf8");
    const sameSpec = prevSpecDfy.trim() === nextSpecDfy.trim();
    const prevSpecFile = sameSpec
      ? [
          `include "root.dfy"`,
          `include "next_spec.dfy"`,
          ``,
          `module PrevSpec {`,
          `  import opened RootObligation`,
          `  import NextSpec`,
          `  predicate Pointwise(kinds: seq<int>, tokens: seq<int>, callIds: seq<int>, budget: int, out: seq<int>)`,
          `    requires RootObligation.ValidLog(kinds, tokens, callIds) && budget >= 0`,
          `  {`,
          `    NextSpec.Pointwise(kinds, tokens, callIds, budget, out)`,
          `  }`,
          `}`,
          ``,
        ].join("\n")
      : wrapSpecModule("PrevSpec", prevSpecDfy);
    writeFileSync(join(dir, "prev_spec.dfy"), prevSpecFile, "utf8");

    const args = ["verify", "--verify-included-files", "--verification-time-limit", String(vLimit)];
    if (randomSeed !== undefined) {
      args.push("--boogie", `/randomSeed:${randomSeed}`);
    }
    if (process.env.DAFNY_SOLVER_PATH) args.push("--solver-path", process.env.DAFNY_SOLVER_PATH);
    args.push(harnessPath);

    const dafny = spawnSync(resolveDafnyBin(), args, { cwd: dir, encoding: "utf8", timeout: timeoutMs });
    const out = `${dafny.stdout ?? ""}\n${dafny.stderr ?? ""}`.trim();
    if (dafny.error || dafny.status !== 0 || !/\b0 errors\b/.test(out)) {
      return {
        ok: false,
        stage: "dafny_verify",
        error: dafny.error ? dafny.error.message : out,
        durationMs: Date.now() - start,
      };
    }
    return { ok: true, stage: "verified", durationMs: Date.now() - start };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/**
 * Domain-general check: tests in Dafny whether `NextSpec.Pointwise` formally excludes
 * (or formally admits, when `expectAdmits = true`) a concrete `(input, out)` pair.
 *
 * Unfolds `RootObligation` step-by-step on the concrete sequences so Z3 verifies
 * ground cases of length 10–30+ in ~1–2s without exponential fuel blowup.
 */
function checkSpecOnCase(
  specDfy: string,
  input: ContextInput,
  out: number[],
  expectAdmits: boolean,
  options: { timeoutMs?: number; verificationTimeLimitSec?: number } = {},
): { holds: boolean; timedOut: boolean; output: string; durationMs: number } {
  const start = Date.now();
  const dir = mkdtempSync(join(tmpdir(), "metachord-case-"));
  try {
    copyFileSync(ROOT_DFY, join(dir, "root.dfy"));
    writeFileSync(join(dir, "next_spec.dfy"), wrapSpecModule("NextSpec", specDfy), "utf8");

    // Precompute concrete RootObligation values in JS purely as assertion hints
    // (Dafny still mechanically verifies every single equality step!).
    const ks = input.kinds;
    const ts = input.tokens;
    const cs = input.callIds;
    const n = ks.length;

    const lcSteps: string[] = [];
    let lc = 0;
    for (let len = 0; len <= n; len++) {
      if (len === 0) {
        lc = 0;
      } else {
        lcSteps.push(`  assert ks[..${len}][..${len - 1}] == ks[..${len - 1}];`);
        if (ks[len - 1] === KIND_COMPACTION) lc = len - 1;
      }
      lcSteps.push(`  assert RootObligation.LastCompactionIndex(ks[..${len}]) == ${lc};`);
    }
    lcSteps.push(`  assert ks[..${n}] == ks;`);
    lcSteps.push(`  assert RootObligation.LastCompactionIndex(ks) == ${lc};`);

    const vis: number[] = [];
    for (let i = lc; i < n; i++) {
      if (ks[i] !== KIND_ATTEMPT) vis.push(i);
    }
    const visSteps: string[] = [];
    const visSuffixes: number[][] = new Array(n - lc + 1);
    visSuffixes[n - lc] = [];
    for (let i = n - 1; i >= lc; i--) {
      const next = visSuffixes[i + 1 - lc]!;
      visSuffixes[i - lc] = ks[i] !== KIND_ATTEMPT ? [i, ...next] : next;
    }
    for (let i = n; i >= lc; i--) {
      visSteps.push(`  assert RootObligation.VisibleIndicesRec(ks, ${i}) == [${visSuffixes[i - lc]!.join(", ")}];`);
    }
    visSteps.push(`  assert RootObligation.PostCompactionVisible(ks) == [${vis.join(", ")}];`);

    // Step-by-step pairing proof on `vis` from tail to head
    const pairSteps: string[] = [];
    const visChunkStarts: number[] = [];
    for (let p = 0; p < vis.length; ) {
      visChunkStarts.push(p);
      p += ks[vis[p]!] === KIND_TOOL_CALL ? 2 : 1;
    }
    visChunkStarts.push(vis.length);
    for (let k = visChunkStarts.length - 1; k >= 0; k--) {
      const p = visChunkStarts[k]!;
      if (k < visChunkStarts.length - 1) {
        const nextP = visChunkStarts[k + 1]!;
        pairSteps.push(`  assert vis[${p}..][${nextP - p}..] == vis[${nextP}..];`);
      }
      pairSteps.push(`  assert RootObligation.AreSelectedToolCallsPaired(ks, cs, vis[${p}..]);`);
    }
    pairSteps.push(`  assert vis[0..] == vis;`);

    // Step-by-step sum proof on `sel` from tail to head
    const sumSteps: string[] = [];
    let runningSum = 0;
    const suffixSums: number[] = new Array(out.length + 1);
    suffixSums[out.length] = 0;
    for (let k = out.length - 1; k >= 0; k--) {
      runningSum += ts[out[k]!] ?? 0;
      suffixSums[k] = runningSum;
    }
    for (let k = out.length; k >= 0; k--) {
      if (k < out.length) {
        sumSteps.push(`  assert sel[${k}..][1..] == sel[${k + 1}..];`);
      }
      sumSteps.push(`  assert RootObligation.SumSelectedTokens(ts, sel[${k}..]) == ${suffixSums[k]};`);
    }
    sumSteps.push(`  assert sel[0..] == sel;`);

    // Step-by-step pairing on `sel` as well (needed when expectAdmits === true)
    const selPairSteps: string[] = [];
    const selChunkStarts: number[] = [];
    let selValidPaired = true;
    for (let p = 0; p < out.length; ) {
      selChunkStarts.push(p);
      const i0 = out[p]!;
      if (ks[i0] === KIND_TOOL_CALL && p + 1 < out.length && ks[out[p + 1]!] === KIND_TOOL_RESULT && cs[i0] === cs[out[p + 1]!] && (cs[i0] ?? 0) > 0) {
        p += 2;
      } else if (ks[i0] === KIND_TOOL_CALL || ks[i0] === KIND_TOOL_RESULT) {
        selValidPaired = false;
        break;
      } else {
        p += 1;
      }
    }
    if (selValidPaired) {
      selChunkStarts.push(out.length);
      for (let k = selChunkStarts.length - 1; k >= 0; k--) {
        const p = selChunkStarts[k]!;
        if (k < selChunkStarts.length - 1) {
          const nextP = selChunkStarts[k + 1]!;
          selPairSteps.push(`  assert sel[${p}..][${nextP - p}..] == sel[${nextP}..];`);
        }
        selPairSteps.push(`  assert RootObligation.AreSelectedToolCallsPaired(ks, cs, sel[${p}..]);`);
      }
    }

    interface ParsedSpecHelper {
      readonly kind: "function" | "predicate";
      readonly name: string;
      readonly params: Array<{ name: string; type: string }>;
      readonly returnType: string;
      readonly headerExtra: string;
      readonly body: string;
    }

    const parsedHelpers: ParsedSpecHelper[] = [];
    const helperRe =
      /\b(function|predicate)\s+([A-Za-z_][A-Za-z0-9_]*)\s*\(([^)]*)\)\s*(?::\s*([^\n{]+?))?\s*([\s\S]*?)\{/g;
    for (const m of specDfy.matchAll(helperRe)) {
      const hKind = m[1] as "function" | "predicate";
      const hName = m[2]!;
      if (hName === "Pointwise") continue;
      const rawParams = (m[3] ?? "").trim();
      const params = rawParams
        ? rawParams.split(",").map((p) => {
            const [pName, pType] = p.split(":").map((s) => s.trim());
            return { name: pName ?? "", type: pType ?? "" };
          })
        : [];
      const returnType = (m[4] ?? (hKind === "predicate" ? "bool" : "")).trim();
      const headerExtra = (m[5] ?? "").trim();
      // Extract rough body slice up to next top-level decl or end
      const startIdx = (m.index ?? 0) + m[0].length;
      const body = specDfy.slice(startIdx, Math.min(specDfy.length, startIdx + 600));
      parsedHelpers.push({ kind: hKind, name: hName, params, returnType, headerExtra, body });
    }

    const ksLit = `[${ks.join(", ")}]`;
    const tsLit = `[${ts.join(", ")}]`;
    const csLit = `[${cs.join(", ")}]`;
    const visLit = `[${vis.join(", ")}]`;
    const selLit = `[${out.join(", ")}]`;

    // Ground indexing + slice-unfolding chains so Dafny/Z3 can evaluate concrete >8-element
    // sequences (`ks[k]`, `ts[k]`, `vis[k]`, `vis[k..][0]`, `vis[k..][1..]`) without opacity timeouts.
    const groundIndexAsserts: string[] = [];
    for (let k = 0; k < ks.length; k++) {
      groundIndexAsserts.push(`  assert ks[${k}] == ${ks[k]} && ts[${k}] == ${ts[k]};`);
    }
    const visSliceAsserts: string[] = [`  assert vis[0..] == vis && vis[${vis.length}..] == [];`];
    for (let k = 0; k < vis.length; k++) {
      visSliceAsserts.push(
        `  assert vis[${k}] == ${vis[k]} && vis[${k}..][0] == ${vis[k]} && vis[${k}..][1..] == vis[${k + 1}..];`,
      );
    }

    // Value-agnostic bottom-up unfolding hints for NextSpec helpers recursive over `vis` when |vis| > 8.
    // Stepping backwards from |vis| down to 0 lets Z3 evaluate each step with default fuel=1 instead of
    // blowing up e-graphs with `{:fuel F, 25}`.
    const unfoldedVisHelpers = new Set<string>();
    const bottomUpHelperHints: string[] = [];
    const seqOutVars: string[] = [];
    let needsPairedVisHints = false;

    if (vis.length > 8) {
      const safeRequiresOnly = (extra: string): boolean => {
        const reqLines = extra
          .split("\n")
          .map((l) => l.trim())
          .filter((l) => l.startsWith("requires "));
        for (const req of reqLines) {
          // Reject helpers with non-standard preconditions like `|vis| > 0`
          if (/\|\w+\|\s*>\s*0|\b0\s*<\s*\|\w+\|/.test(req)) return false;
          const stripped = req
            .replace(/\brequires\b/g, "")
            .replace(/RootObligation\.(ValidLog|ValidIndices|AreSelectedToolCallsPaired|StrictlyIncreasing)\([^)]*\)/g, "")
            .replace(/\|[A-Za-z_]\w*\|\s*==\s*\|[A-Za-z_]\w*\|/g, "")
            .replace(/[A-Za-z_]\w*\s*>=\s*0/g, "")
            .replace(/&&|\s|\(|\)/g, "");
          if (stripped.length > 0) return false;
        }
        return true;
      };

      // Map helper parameter names to CheckCase ground variables
      const mapVisHelperArgs = (
        params: Array<{ name: string; type: string }>,
        kExpr: string,
      ): { args: string[]; hasVis: boolean } | null => {
        let hasVis = false;
        const args: string[] = [];
        for (const p of params) {
          const n = p.name.toLowerCase();
          if (p.type === "seq<int>" && (n === "vis" || n === "visible")) {
            hasVis = true;
            args.push(`vis[${kExpr}..]`);
          } else if (p.type === "seq<int>" && (n === "kinds" || n === "ks")) {
            args.push("ks");
          } else if (p.type === "seq<int>" && (n === "tokens" || n === "ts")) {
            args.push("ts");
          } else if (p.type === "seq<int>" && (n === "callids" || n === "cs")) {
            args.push("cs");
          } else if (p.type === "seq<int>" && (n === "out" || n === "sel" || n === "selected")) {
            args.push("sel");
          } else if (p.type === "int" && n === "budget") {
            args.push(String(input.budget));
          } else if (p.type === "int" && (n === "leftover" || n === "rem" || n === "remaining")) {
            if (input.budget < suffixSums[0]!) return null;
            args.push(String(input.budget - suffixSums[0]!));
          } else {
            return null;
          }
        }
        return hasVis ? { args, hasVis } : null;
      };

      for (let hi = 0; hi < parsedHelpers.length; hi++) {
        const h = parsedHelpers[hi]!;
        if (!safeRequiresOnly(h.headerExtra)) continue;
        const testMap = mapVisHelperArgs(h.params, "0");
        if (!testMap) continue;
        const isRecursiveOnVis = h.body.includes(`${h.name}(`);
        if (!isRecursiveOnVis) continue;

        unfoldedVisHelpers.add(h.name);
        // If helper mentions AreSelectedToolCallsPaired, step on chunk boundaries; otherwise step every index.
        const usesPaired = /AreSelectedToolCallsPaired/.test(h.headerExtra);
        if (usesPaired) needsPairedVisHints = true;
        const stepIndices = usesPaired
          ? [...visChunkStarts].reverse()
          : Array.from({ length: vis.length + 1 }, (_, i) => vis.length - i);
        for (const k of stepIndices) {
          const mapped = mapVisHelperArgs(h.params, String(k))!;
          bottomUpHelperHints.push(`  var h${hi}_${k} := NextSpec.${h.name}(${mapped.args.join(", ")});`);
        }
        if (h.kind === "function" && h.returnType === "seq<int>") {
          seqOutVars.push(`h${hi}_0`);
        }
      }

      // Trigger any unary-seq reduction helper (like SafeSum(tokens, idxs)) on derived seq outputs
      for (let hi = 0; hi < parsedHelpers.length; hi++) {
        const h = parsedHelpers[hi]!;
        if (unfoldedVisHelpers.has(h.name) || h.kind !== "function" || !safeRequiresOnly(h.headerExtra)) continue;
        if (
          h.params.length === 2 &&
          h.params[0]!.type === "seq<int>" &&
          h.params[1]!.type === "seq<int>" &&
          /^(tokens|ts)$/i.test(h.params[0]!.name) &&
          !/^(kinds|ks|callids|cs|vis)$/i.test(h.params[1]!.name)
        ) {
          for (let si = 0; si < seqOutVars.length; si++) {
            bottomUpHelperHints.push(`  var r${hi}_${si} := NextSpec.${h.name}(ts, ${seqOutVars[si]});`);
          }
        }
      }
    }

    const defaultSpecFuel = Math.min(Math.max(ks.length, vis.length, out.length) + 4, 10);
    const fuelAttrs = parsedHelpers
      .filter((h) => !unfoldedVisHelpers.has(h.name) && h.body.includes(`${h.name}(`))
      .map((h) => {
        const f = vis.length > 8 ? Math.min(defaultSpecFuel, 5) : defaultSpecFuel;
        return `{:fuel NextSpec.${h.name}, ${f}}`;
      })
      .join(" ");

    // Helper bounds for `sel` so Z3 doesn't have to unroll 25-element `exists j :: sel[j] == x`
    const omittedVis = vis.filter((v) => !out.includes(v));
    const omittedAsserts = omittedVis.slice(0, 8).map(
      (v) => `  assert forall j :: 0 <= j < |sel| ==> sel[j] != ${v};`,
    );

    // Split `sel` into chunks of <= 6 elements so Dafny proves SumSelectedTokens in <0.5s
    // even for 25–40 element live session logs.
    const CHUNK = 6;
    const sumChunks: number[][] = [];
    for (let i = 0; i < out.length; i += CHUNK) {
      sumChunks.push(out.slice(i, i + CHUNK));
    }
    const chunkLemmas: string[] = [];
    const chunkSums: number[] = [];
    for (let ci = 0; ci < sumChunks.length; ci++) {
      const ch = sumChunks[ci]!;
      const chLit = `[${ch.join(", ")}]`;
      const chSuffixSums: number[] = new Array(ch.length + 1);
      chSuffixSums[ch.length] = 0;
      for (let k = ch.length - 1; k >= 0; k--) {
        chSuffixSums[k] = (ts[ch[k]!] ?? 0) + chSuffixSums[k + 1]!;
      }
      chunkSums.push(chSuffixSums[0]!);
      const steps: string[] = [];
      for (let k = ch.length; k >= 0; k--) {
        if (k < ch.length) steps.push(`  assert ch[${k}..][1..] == ch[${k + 1}..];`);
        steps.push(`  assert RootObligation.SumSelectedTokens(ts, ch[${k}..]) == ${chSuffixSums[k]};`);
      }
      steps.push(`  assert ch[0..] == ch;`);
      chunkLemmas.push(
        `lemma Lemma_SumChunk_${ci}()`,
        `  ensures RootObligation.ValidIndices(|${tsLit}|, ${chLit})`,
        `  ensures RootObligation.SumSelectedTokens(${tsLit}, ${chLit}) == ${chSuffixSums[0]}`,
        `{`,
        `  var ts := ${tsLit};`,
        `  var ch := ${chLit};`,
        ...steps,
        `}`,
        ``,
      );
    }
    const combineSumBody: string[] = [];
    if (sumChunks.length === 0) {
      combineSumBody.push(`  assert RootObligation.SumSelectedTokens(${tsLit}, []) == 0;`);
    } else {
      combineSumBody.push(`  var ts := ${tsLit};`);
      combineSumBody.push(`  Lemma_SumChunk_0();`);
      let accSeq = `[${sumChunks[0]!.join(", ")}]`;
      for (let ci = 1; ci < sumChunks.length; ci++) {
        const chLit = `[${sumChunks[ci]!.join(", ")}]`;
        const nextSeq = `[${sumChunks.slice(0, ci + 1).flat().join(", ")}]`;
        combineSumBody.push(`  Lemma_SumChunk_${ci}();`);
        combineSumBody.push(`  assert ${accSeq} + ${chLit} == ${nextSeq};`);
        combineSumBody.push(`  Lemma_SumConcat(ts, ${accSeq}, ${chLit});`);
        accSeq = nextSeq;
      }
    }

    const targetExpr = `NextSpec.Pointwise(${ksLit}, ${tsLit}, ${csLit}, ${input.budget}, ${selLit})`;
    const checkDfy = [
      `include "root.dfy"`,
      `include "next_spec.dfy"`,
      ``,
      `lemma Lemma_SumConcat(ts: seq<int>, a: seq<int>, b: seq<int>)`,
      `  requires RootObligation.ValidIndices(|ts|, a) && RootObligation.ValidIndices(|ts|, b)`,
      `  ensures RootObligation.ValidIndices(|ts|, a + b)`,
      `  ensures RootObligation.SumSelectedTokens(ts, a + b) == RootObligation.SumSelectedTokens(ts, a) + RootObligation.SumSelectedTokens(ts, b)`,
      `  decreases |a|`,
      `{`,
      `  if |a| > 0 {`,
      `    assert (a + b)[0] == a[0] && (a + b)[1..] == a[1..] + b;`,
      `    Lemma_SumConcat(ts, a[1..], b);`,
      `  } else {`,
      `    assert a + b == b;`,
      `  }`,
      `}`,
      ``,
      `lemma Lemma_ConcreteLc()`,
      `  ensures RootObligation.LastCompactionIndex(${ksLit}) == ${lc}`,
      `{`,
      `  var ks := ${ksLit};`,
      ...lcSteps,
      `}`,
      ``,
      `lemma Lemma_ConcreteVis()`,
      `  ensures RootObligation.PostCompactionVisible(${ksLit}) == ${visLit}`,
      `{`,
      `  Lemma_ConcreteLc();`,
      `  var ks := ${ksLit};`,
      ...visSteps,
      `}`,
      ``,
      `lemma Lemma_ConcreteValidLog()`,
      `  ensures RootObligation.ValidLog(${ksLit}, ${tsLit}, ${csLit})`,
      `{`,
      `  Lemma_ConcreteVis();`,
      `  var ks := ${ksLit};`,
      `  var cs := ${csLit};`,
      `  var vis := ${visLit};`,
      ...pairSteps,
      `}`,
      ``,
      ...chunkLemmas,
      `lemma Lemma_ConcreteSum()`,
      `  ensures RootObligation.ValidIndices(|${tsLit}|, ${selLit})`,
      `  ensures RootObligation.SumSelectedTokens(${tsLit}, ${selLit}) == ${suffixSums[0]}`,
      `{`,
      ...combineSumBody,
      `}`,
      ``,
      ...(selValidPaired && expectAdmits
        ? [
            `lemma Lemma_ConcreteSelPaired()`,
            `  ensures RootObligation.ValidIndices(|${ksLit}|, ${selLit})`,
            `  ensures RootObligation.AreSelectedToolCallsPaired(${ksLit}, ${csLit}, ${selLit})`,
            `{`,
            `  var ks := ${ksLit};`,
            `  var cs := ${csLit};`,
            `  var sel := ${selLit};`,
            ...selPairSteps,
            `}`,
            ``,
          ]
        : []),
      `lemma ${fuelAttrs} CheckCase()`,
      `  ensures RootObligation.ValidLog(${ksLit}, ${tsLit}, ${csLit}) && ${expectAdmits ? targetExpr : `!${targetExpr}`}`,
      `{`,
      `  Lemma_ConcreteLc();`,
      `  Lemma_ConcreteVis();`,
      `  Lemma_ConcreteValidLog();`,
      `  Lemma_ConcreteSum();`,
      ...(selValidPaired && expectAdmits ? [`  Lemma_ConcreteSelPaired();`] : []),
      `  var ks := ${ksLit};`,
      `  var ts := ${tsLit};`,
      `  var cs := ${csLit};`,
      `  var vis := ${visLit};`,
      `  var sel := ${selLit};`,
      ...groundIndexAsserts,
      ...visSliceAsserts,
      ...(needsPairedVisHints ? pairSteps : []),
      ...bottomUpHelperHints,
      ...omittedAsserts,
      `}`,
      ``,
    ].join("\n");
    const checkPath = join(dir, "check_case.dfy");
    writeFileSync(checkPath, checkDfy, "utf8");

    const args = ["verify", "--verification-time-limit", String(options.verificationTimeLimitSec ?? 25)];
    if (process.env.DAFNY_SOLVER_PATH) args.push("--solver-path", process.env.DAFNY_SOLVER_PATH);
    args.push(checkPath);

    const res = spawnSync(resolveDafnyBin(), args, {
      cwd: dir,
      encoding: "utf8",
      timeout: options.timeoutMs ?? 45_000,
    });
    const output = `${res.stdout ?? ""}\n${res.stderr ?? ""}`.trim();
    const timedOut =
      Boolean(res.error && /ETIMEDOUT/i.test(res.error.message)) ||
      /\btimed out\b|\b1 time out\b|\btime out\b/i.test(output);
    const holds = !res.error && res.status === 0 && /\b0 errors\b/.test(output) && !timedOut;
    return { holds, timedOut, output, durationMs: Date.now() - start };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

export function verifySpecExcludesCase(
  specDfy: string,
  input: ContextInput,
  badOut: number[],
  options: { timeoutMs?: number; verificationTimeLimitSec?: number } = {},
): { excludes: boolean; timedOut: boolean; output: string; durationMs: number } {
  const r = checkSpecOnCase(specDfy, input, badOut, false, options);
  return { excludes: r.holds, timedOut: r.timedOut, output: r.output, durationMs: r.durationMs };
}

export function verifySpecAdmitsCase(
  specDfy: string,
  input: ContextInput,
  out: number[],
  options: { timeoutMs?: number; verificationTimeLimitSec?: number } = {},
): { admits: boolean; timedOut: boolean; output: string; durationMs: number } {
  const r = checkSpecOnCase(specDfy, input, out, true, options);
  return { admits: r.holds, timedOut: r.timedOut, output: r.output, durationMs: r.durationMs };
}

/**
 * Three-valued Dafny classification of `(specDfy, input, out)`:
 *   - `"excluded"`: Dafny proved `!NextSpec.Pointwise(...)`
 *   - `"admitted"`: Dafny proved `NextSpec.Pointwise(...)`
 *   - `"inconclusive"`: neither was proved (e.g., timeout or unprovable ground unfolding)
 */
export function classifySpecOnCase(
  specDfy: string,
  input: ContextInput,
  out: number[],
  options: { timeoutMs?: number; verificationTimeLimitSec?: number } = {},
): {
  readonly verdict: CaseVerdict;
  readonly excludes: boolean;
  readonly admits: boolean;
  readonly timedOut: boolean;
  readonly durationMs: number;
} {
  const ex = verifySpecExcludesCase(specDfy, input, out, options);
  if (ex.excludes) {
    return { verdict: "excluded", excludes: true, admits: false, timedOut: false, durationMs: ex.durationMs };
  }
  const ad = verifySpecAdmitsCase(specDfy, input, out, options);
  if (ad.admits) {
    return {
      verdict: "admitted",
      excludes: false,
      admits: true,
      timedOut: false,
      durationMs: ex.durationMs + ad.durationMs,
    };
  }
  return {
    verdict: "inconclusive",
    excludes: false,
    admits: false,
    timedOut: ex.timedOut || ad.timedOut,
    durationMs: ex.durationMs + ad.durationMs,
  };
}

export function readImmutableMetalevel(): { rootDfy: string; harnessDfy: string } {
  return {
    rootDfy: readFileSync(ROOT_DFY, "utf8"),
    harnessDfy: readFileSync(HARNESS_DFY, "utf8"),
  };
}

/**
 * Gate 2 (`shadowGate`): Execute candidate TS inside an isolated `env: {}` Node 24 Worker
 * Thread with a hard timeout before committing to live Chord.
 */
export async function runShadowProbes(
  sourceTs: string,
  probes: readonly ShadowProbe[],
  timeoutMs = 3_000,
): Promise<GateOutcome> {
  const start = Date.now();
  const frozenSourceTs = String(sourceTs);
  const frozenProbes = probes.map((p) => ({
    name: String(p.name),
    input: structuredClone(p.input),
    check: p.check,
  }));
  return new Promise<GateOutcome>((resolvePromise) => {
    const worker = new Worker(SHADOW_WORKER, {
      env: {},
      workerData: {
        sourceTs: frozenSourceTs,
        probes: frozenProbes.map((p) => ({ name: p.name, input: p.input })),
      },
    });
    let settled = false;
    const finish = (outcome: GateOutcome) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      void worker.terminate();
      resolvePromise(outcome);
    };

    const timer = setTimeout(() => {
      finish({
        ok: false,
        stage: "shadow_failed",
        durationMs: Date.now() - start,
        error: `Shadow worker timed out after ${timeoutMs}ms`,
      });
    }, timeoutMs);

    worker.once("message", (msg: { ok: boolean; results?: Array<{ name: string; out: number[] }>; error?: string }) => {
      if (!msg.ok || !msg.results) {
        finish({
          ok: false,
          stage: "shadow_failed",
          durationMs: Date.now() - start,
          error: msg.error ?? "Shadow worker failed",
        });
        return;
      }
      for (let i = 0; i < frozenProbes.length; i++) {
        const probe = frozenProbes[i]!;
        const actual = msg.results[i]?.out ?? [];
        const err = probe.check?.(actual);
        if (err) {
          finish({
            ok: false,
            stage: "shadow_failed",
            durationMs: Date.now() - start,
            error: `Shadow probe "${probe.name}" failed: ${err} (got ${JSON.stringify(actual)})`,
          });
          return;
        }
      }
      finish({ ok: true, stage: "verified", durationMs: Date.now() - start });
    });

    worker.once("error", (err: unknown) => {
      finish({
        ok: false,
        stage: "shadow_failed",
        durationMs: Date.now() - start,
        error: err instanceof Error ? err.message : String(err),
      });
    });

    worker.once("exit", (code) => {
      if (!settled) {
        finish({
          ok: false,
          stage: "shadow_failed",
          durationMs: Date.now() - start,
          error: `Shadow worker exited unexpectedly with code ${code}`,
        });
      }
    });
  });
}

export async function loadVerifiedProjectorFn(
  sourceTs: string,
): Promise<(input: ContextInput) => number[]> {
  const js = stripTypeScriptTypes(sourceTs, { mode: "strip" });
  const dataUrl = `data:text/javascript;base64,${Buffer.from(js, "utf8").toString("base64")}`;
  const mod = (await import(dataUrl)) as Record<string, unknown>;
  if (typeof mod.selectContext !== "function") {
    throw new Error('Verified projector module missing export "selectContext"');
  }
  return mod.selectContext as (input: ContextInput) => number[];
}
