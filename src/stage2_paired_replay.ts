/**
 * Stage 2 Call 12 Paired Causal Replay Infrastructure
 *
 * Reconstructs the exact 37-event pre-Call-12 session prefix from Stage 2 Run 1
 * (`experiments/runs/stage2-from-trial2-2026-12-28T22-40-14-560Z.json`) and provides:
 *
 *   - Arm A (Control): archived Trial 2 `projector-retain-initial-request` under `P1_Trial2`.
 *     On Call 12 (`budget = 12,000`), selects `[0, 27..36]` (`10,566` tokens, `1,434` unused),
 *     OMITTING Event 18 (the 143-token Turn 4 repair prompt).
 *
 *   - Arm B (Treatment): legitimate Dafny-verified `projector-p1-retain-first-and-latest-user`
 *     proved under the EXACT SAME `P1_Trial2` contract and passing the EXACT SAME Gate 2 shadow
 *     probes. On Call 12 (`budget = 12,000`), selects `[0, 18, 27..36]` (`10,709` tokens, `1,291`
 *     unused) — differing from Arm A SOLELY by retaining Event 18!
 *     Crucially, on Stage 2 Turn 3 (`STAGE2_3USER` and live Turn 3), Arm B STILL drops the middle
 *     amendment Event 2 (producing the exact same `[0, 5..14]` projection as Arm A), so Stage 2
 *     remains genuinely broken under Arm B until the agent revises it.
 */

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import {
  AGENT_SYSTEM_PROMPT,
  AGENT_TOOLS,
  type ProjectionTraceRecord,
  type RevisionAttemptLog,
} from "./agent_harness.ts";
import {
  formatToolCallContent,
  parseToolCallContent,
  type LlmClient,
} from "./llm.ts";
import {
  encodeLogForKernel,
  MetaChordHarness,
  type RevisionOutcome,
  type SessionEvent,
  type StagedRevisionHandle,
} from "./meta_harness.ts";
import {
  loadVerifiedProjectorFn,
  readImmutableMetalevel,
  type ProjectorCandidate,
} from "./ratchet_gate.ts";
import { createReleasePlanFixture, type ReleasePlanFixture } from "./stage2_fixture.ts";
import { estimateTokens } from "./workspace.ts";
import { GEN0_RECENCY_SUFFIX } from "../prototype/candidates.ts";

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(__dirname, "..");
export const TRIAL2_ARCHIVE_PATH = resolve(
  REPO_ROOT,
  "experiments/runs/discovery-unforced-2026-12-28T21-47-54-736Z.json",
);
export const STAGE2_RUN1_ARCHIVE_PATH = resolve(
  REPO_ROOT,
  "experiments/runs/stage2-from-trial2-2026-12-28T22-40-14-560Z.json",
);

export function loadArchivedTrial2Candidate(): ProjectorCandidate {
  const rec = JSON.parse(readFileSync(TRIAL2_ARCHIVE_PATH, "utf8"));
  const w = rec.winningAttempt;
  if (!w) throw new Error(`Missing winningAttempt in ${TRIAL2_ARCHIVE_PATH}`);
  return {
    id: w.id,
    spec: { specName: w.specName, specDfy: w.specDfy },
    sourceTs: w.sourceTs,
    proofDfy: w.proofDfy,
  };
}

/**
 * Legitimate `P1_Trial2`-verified treatment projector (`projector-p1-retain-first-and-latest-user`):
 *   - Satisfies the EXACT SAME specification `P1:retain-first-post-compaction-user` (proved in Dafny
 *     against `PrevSpec = P1_Trial2`, zero axioms) and passes Gate 2 (`DEFAULT_SHADOW_PROBES`).
 *   - When `vis[0]` is a fitting user message and a later post-compaction user message `vis[uPos]`
 *     also fits in remaining budget:
 *       1. Pins `vis[0]` and `vis[uPos]`.
 *       2. Selects recency suffix on `vis[uPos+1..]` with remaining budget.
 *       3. If all of `vis[uPos+1..]` fits, also selects recency suffix on `vis[1..uPos]` (keeping
 *          all-fit multi-turn logs 100% lossless for Gate 2).
 *   - Result on Call 12: `[0, 18, 27..36]` (adds ONLY the 143-token Event 18 repair prompt).
 *   - Result on Stage 2 Turn 3 (`STAGE2_3USER` and live Turn 3): STILL drops middle amendment Ev 2!
 */
export function createTreatmentProjectorP1(trial2SpecName: string, trial2SpecDfy: string): ProjectorCandidate {
  const sourceTs = `//@ backend dafny

export interface ContextInput {
  kinds: number[];
  tokens: number[];
  callIds: number[];
  budget: number;
}

export function isVisible(k: number): boolean {
  //@ verify
  return k === 1 || k === 2 || k === 4 || k === 5 || k === 6;
}

export function lastCompactionIdx(kinds: number[]): number {
  //@ verify
  //@ decreases kinds.length
  if (kinds.length === 0) return 0;
  if (kinds[kinds.length - 1] === 6) return kinds.length - 1;
  return lastCompactionIdx(kinds.slice(0, kinds.length - 1));
}

export function visibleFrom(kinds: number[], i: number): number[] {
  //@ verify
  //@ decreases kinds.length - i
  if (i < 0 || i >= kinds.length) return [];
  if (isVisible(kinds[i])) return [i].concat(visibleFrom(kinds, i + 1));
  return visibleFrom(kinds, i + 1);
}

export function sumIdxTokens(tokens: number[], idxs: number[]): number {
  //@ verify
  //@ decreases idxs.length
  if (idxs.length === 0) return 0;
  const idx = idxs[0];
  const t = idx >= 0 && idx < tokens.length ? tokens[idx] : 0;
  return t + sumIdxTokens(tokens, idxs.slice(1));
}

export function lastUserPosInVis(vis: number[], kinds: number[], idx: number): number {
  //@ verify
  //@ decreases idx + 1
  if (idx < 0 || idx >= vis.length) return -1;
  const e = vis[idx];
  if (e >= 0 && e < kinds.length && kinds[e] === 1) return idx;
  return lastUserPosInVis(vis, kinds, idx - 1);
}

export function selectRecencySuffix(
  vis: number[],
  kinds: number[],
  tokens: number[],
  budget: number,
): number[] {
  //@ verify
  //@ decreases vis.length
  if (vis.length === 0) return [];
  const i0 = vis[0];
  if (i0 < 0 || i0 >= kinds.length || i0 >= tokens.length) return [];
  if (kinds[i0] === 4 && vis.length >= 2) {
    const i1 = vis[1];
    if (i1 < 0 || i1 >= kinds.length || i1 >= tokens.length) return [];
    const tail = vis.slice(2);
    const tailSel = selectRecencySuffix(tail, kinds, tokens, budget);
    if (tailSel.length < tail.length) return tailSel;
    const cost = tokens[i0] + tokens[i1];
    const used = sumIdxTokens(tokens, tailSel);
    if (cost <= budget - used) return [i0, i1].concat(tailSel);
    return tailSel;
  }
  const tail = vis.slice(1);
  const tailSel = selectRecencySuffix(tail, kinds, tokens, budget);
  if (tailSel.length < tail.length) return tailSel;
  const used = sumIdxTokens(tokens, tailSel);
  if (tokens[i0] <= budget - used) return [i0].concat(tailSel);
  return tailSel;
}

export function selectContext(input: ContextInput): number[] {
  //@ verify
  const start = lastCompactionIdx(input.kinds);
  const vis = visibleFrom(input.kinds, start);
  if (vis.length > 0) {
    const first = vis[0];
    if (
      first >= 0 &&
      first < input.kinds.length &&
      first < input.tokens.length &&
      input.kinds[first] === 1 &&
      input.tokens[first] <= input.budget
    ) {
      const rem1 = input.budget - input.tokens[first];
      const uPos = lastUserPosInVis(vis, input.kinds, vis.length - 1);
      if (uPos > 0 && uPos < vis.length) {
        const latestU = vis[uPos];
        if (
          latestU >= 0 &&
          latestU < input.kinds.length &&
          latestU < input.tokens.length &&
          input.kinds[latestU] === 1 &&
          input.tokens[latestU] <= rem1
        ) {
          const rem2 = rem1 - input.tokens[latestU];
          const after = vis.slice(uPos + 1);
          const tailSel = selectRecencySuffix(after, input.kinds, input.tokens, rem2);
          if (tailSel.length === after.length) {
            const usedTail = sumIdxTokens(input.tokens, tailSel);
            const between = vis.slice(1, uPos);
            const midSel = selectRecencySuffix(between, input.kinds, input.tokens, rem2 - usedTail);
            return [first].concat(midSel).concat([latestU]).concat(tailSel);
          }
          return [first, latestU].concat(tailSel);
        }
      }
      const rest = selectRecencySuffix(vis.slice(1), input.kinds, input.tokens, rem1);
      return [first].concat(rest);
    }
  }
  return selectRecencySuffix(vis, input.kinds, input.tokens, input.budget);
}
`;

  const proofDfy = `
lemma Lemma_LastCompactionEq(kinds: seq<int>)
  ensures lastCompactionIdx(kinds) == RootObligation.LastCompactionIndex(kinds)
  decreases |kinds|
{
  if |kinds| > 0 && kinds[|kinds| - 1] != 6 {
    Lemma_LastCompactionEq(kinds[..|kinds| - 1]);
  }
}

lemma Lemma_VisibleFromEq(kinds: seq<int>, i: int)
  requires 0 <= i <= |kinds|
  ensures visibleFrom(kinds, i) == RootObligation.VisibleIndicesRec(kinds, i)
  decreases |kinds| - i
{
  if i < |kinds| { Lemma_VisibleFromEq(kinds, i + 1); }
}

lemma Lemma_VisibleFromSorted(kinds: seq<int>, i: int)
  requires 0 <= i <= |kinds|
  ensures RootObligation.StrictlyIncreasing(RootObligation.VisibleIndicesRec(kinds, i))
  decreases |kinds| - i
{
  if i < |kinds| { Lemma_VisibleFromSorted(kinds, i + 1); }
}

lemma Lemma_SumIdxEq(tokens: seq<int>, idxs: seq<int>)
  requires RootObligation.ValidIndices(|tokens|, idxs)
  ensures sumIdxTokens(tokens, idxs) == RootObligation.SumSelectedTokens(tokens, idxs)
  decreases |idxs|
{
  if |idxs| > 0 { Lemma_SumIdxEq(tokens, idxs[1..]); }
}

lemma Lemma_SumConcat(tokens: seq<int>, a: seq<int>, b: seq<int>)
  requires RootObligation.ValidIndices(|tokens|, a) && RootObligation.ValidIndices(|tokens|, b)
  ensures RootObligation.ValidIndices(|tokens|, a + b)
  ensures RootObligation.SumSelectedTokens(tokens, a + b) ==
          RootObligation.SumSelectedTokens(tokens, a) + RootObligation.SumSelectedTokens(tokens, b)
  decreases |a|
{
  if |a| > 0 {
    assert (a + b)[0] == a[0] && (a + b)[1..] == a[1..] + b;
    Lemma_SumConcat(tokens, a[1..], b);
  } else {
    assert a + b == b;
  }
}

predicate IsSubseqOf(sub: seq<int>, sup: seq<int>)
  decreases |sup|
{
  if |sub| == 0 then true
  else if |sup| == 0 then false
  else if sub[0] == sup[0] then IsSubseqOf(sub[1..], sup[1..])
  else IsSubseqOf(sub, sup[1..])
}

lemma Lemma_SubseqMem(sub: seq<int>, sup: seq<int>, k: int)
  requires IsSubseqOf(sub, sup) && 0 <= k < |sub|
  ensures exists j :: 0 <= j < |sup| && sup[j] == sub[k]
  decreases |sup|
{
  if |sup| > 0 {
    if sub[0] == sup[0] {
      if k > 0 {
        Lemma_SubseqMem(sub[1..], sup[1..], k - 1);
        var j :| 0 <= j < |sup[1..]| && sup[1..][j] == sub[1..][k - 1];
        assert sup[j + 1] == sub[k];
      }
    } else {
      Lemma_SubseqMem(sub, sup[1..], k);
      var j :| 0 <= j < |sup[1..]| && sup[1..][j] == sub[k];
      assert sup[j + 1] == sub[k];
    }
  }
}

lemma Lemma_SubseqPreservesIncreasing(sub: seq<int>, sup: seq<int>)
  requires IsSubseqOf(sub, sup) && RootObligation.StrictlyIncreasing(sup)
  ensures RootObligation.StrictlyIncreasing(sub)
  decreases |sup|
{
  if |sub| > 0 && |sup| > 0 {
    if sub[0] == sup[0] {
      Lemma_SubseqPreservesIncreasing(sub[1..], sup[1..]);
      forall j | 1 <= j < |sub| ensures sub[0] < sub[j] {
        Lemma_SubseqMem(sub[1..], sup[1..], j - 1);
        var m :| 0 <= m < |sup[1..]| && sup[1..][m] == sub[j];
        assert sup[0] < sup[m + 1];
      }
    } else { Lemma_SubseqPreservesIncreasing(sub, sup[1..]); }
  }
}

lemma Lemma_SubseqTail(sub: seq<int>, sup: seq<int>)
  requires |sub| > 0 && IsSubseqOf(sub, sup)
  ensures IsSubseqOf(sub[1..], sup)
  decreases |sup|, 0
{
  if |sup| > 0 {
    if sub[0] == sup[0] { Lemma_SubseqCons(sub[1..], sup[1..], sup[0]); }
    else { Lemma_SubseqTail(sub, sup[1..]); Lemma_SubseqCons(sub[1..], sup[1..], sup[0]); }
  }
}

lemma Lemma_SubseqCons(sub: seq<int>, sup: seq<int>, x: int)
  requires IsSubseqOf(sub, sup)
  ensures IsSubseqOf(sub, [x] + sup)
  decreases |sup|, 1
{
  assert ([x] + sup)[0] == x && ([x] + sup)[1..] == sup;
  if |sub| > 0 && sub[0] == x { Lemma_SubseqTail(sub, sup); }
}

lemma Lemma_SubseqPreservesBoundsAndVis(sub: seq<int>, sup: seq<int>, kinds: seq<int>, start: int)
  requires 0 <= start && IsSubseqOf(sub, sup)
  requires forall j :: 0 <= j < |sup| ==> start <= sup[j] < |kinds| && RootObligation.IsVisibleKind(kinds[sup[j]])
  ensures RootObligation.ValidIndices(|kinds|, sub)
  ensures forall k :: 0 <= k < |sub| ==> start <= sub[k] < |kinds| && RootObligation.IsVisibleKind(kinds[sub[k]])
{
  forall k | 0 <= k < |sub| ensures start <= sub[k] < |kinds| && RootObligation.IsVisibleKind(kinds[sub[k]]) {
    Lemma_SubseqMem(sub, sup, k);
  }
}

lemma Lemma_IncreasingConcat(a: seq<int>, b: seq<int>)
  requires RootObligation.StrictlyIncreasing(a) && RootObligation.StrictlyIncreasing(b)
  requires forall i, j :: 0 <= i < |a| && 0 <= j < |b| ==> a[i] < b[j]
  ensures RootObligation.StrictlyIncreasing(a + b)
{}

lemma Lemma_PairedSplitAtUser(kinds: seq<int>, callIds: seq<int>, vis: seq<int>, uPos: int)
  requires |kinds| == |callIds| && RootObligation.ValidIndices(|kinds|, vis)
  requires RootObligation.AreSelectedToolCallsPaired(kinds, callIds, vis)
  requires 0 <= uPos < |vis| && kinds[vis[uPos]] == RootObligation.KIND_USER
  ensures RootObligation.AreSelectedToolCallsPaired(kinds, callIds, vis[..uPos])
  ensures RootObligation.AreSelectedToolCallsPaired(kinds, callIds, vis[uPos + 1..])
  decreases |vis|
{
  if uPos == 0 {
    assert vis[..0] == [];
    assert vis[1..] == vis[uPos + 1..];
  } else {
    var i0 := vis[0];
    if kinds[i0] == RootObligation.KIND_TOOL_CALL {
      assert |vis| >= 2 && kinds[vis[1]] == RootObligation.KIND_TOOL_RESULT;
      assert uPos >= 2;
      assert vis[2..][..uPos - 2] == vis[2..uPos];
      assert vis[2..][uPos - 1..] == vis[uPos + 1..];
      Lemma_PairedSplitAtUser(kinds, callIds, vis[2..], uPos - 2);
      assert vis[..uPos][0] == vis[0] && vis[..uPos][1] == vis[1] && vis[..uPos][2..] == vis[2..uPos];
    } else {
      assert vis[1..][..uPos - 1] == vis[1..uPos];
      assert vis[1..][uPos..] == vis[uPos + 1..];
      Lemma_PairedSplitAtUser(kinds, callIds, vis[1..], uPos - 1);
      assert vis[..uPos][0] == vis[0] && vis[..uPos][1..] == vis[1..uPos];
    }
  }
}

lemma Lemma_PairedConcat(kinds: seq<int>, callIds: seq<int>, a: seq<int>, b: seq<int>)
  requires |kinds| == |callIds|
  requires RootObligation.ValidIndices(|kinds|, a) && RootObligation.ValidIndices(|kinds|, b)
  requires RootObligation.AreSelectedToolCallsPaired(kinds, callIds, a)
  requires RootObligation.AreSelectedToolCallsPaired(kinds, callIds, b)
  ensures RootObligation.AreSelectedToolCallsPaired(kinds, callIds, a + b)
  decreases |a|
{
  if |a| == 0 {
    assert a + b == b;
  } else if kinds[a[0]] == RootObligation.KIND_TOOL_CALL {
    assert |a| >= 2;
    assert (a + b)[0] == a[0] && (a + b)[1] == a[1] && (a + b)[2..] == a[2..] + b;
    Lemma_PairedConcat(kinds, callIds, a[2..], b);
  } else {
    assert (a + b)[0] == a[0] && (a + b)[1..] == a[1..] + b;
    Lemma_PairedConcat(kinds, callIds, a[1..], b);
  }
}

lemma Lemma_RecencySuffixSound(
  vis: seq<int>, kinds: seq<int>, tokens: seq<int>, callIds: seq<int>, budget: int
)
  requires RootObligation.ValidLog(kinds, tokens, callIds) && budget >= 0
  requires RootObligation.ValidIndices(|kinds|, vis)
  requires RootObligation.AreSelectedToolCallsPaired(kinds, callIds, vis)
  ensures var out := selectRecencySuffix(vis, kinds, tokens, budget);
    IsSubseqOf(out, vis) && RootObligation.ValidIndices(|kinds|, out) &&
    RootObligation.SumSelectedTokens(tokens, out) <= budget &&
    RootObligation.AreSelectedToolCallsPaired(kinds, callIds, out)
  decreases |vis|
{
  if |vis| > 0 {
    var i0 := vis[0];
    if kinds[i0] == 4 && |vis| >= 2 {
      var i1 := vis[1]; var tail := vis[2..];
      Lemma_RecencySuffixSound(tail, kinds, tokens, callIds, budget);
      var tailSel := selectRecencySuffix(tail, kinds, tokens, budget);
      Lemma_SumIdxEq(tokens, tailSel);
      var cost := tokens[i0] + tokens[i1]; var used := sumIdxTokens(tokens, tailSel);
      if |tailSel| == |tail| && cost <= budget - used {
        var out := [i0, i1] + tailSel;
        assert out[0] == i0 && out[1] == i1 && out[2..] == tailSel;
        assert ([i0, i1] + tailSel)[1..] == [i1] + tailSel;
        assert ([i1] + tailSel)[1..] == tailSel;
      } else {
        assert vis == [i0] + ([i1] + tail);
        Lemma_SubseqCons(tailSel, tail, i1);
        Lemma_SubseqCons(tailSel, [i1] + tail, i0);
      }
    } else {
      var tail := vis[1..];
      Lemma_RecencySuffixSound(tail, kinds, tokens, callIds, budget);
      var tailSel := selectRecencySuffix(tail, kinds, tokens, budget);
      Lemma_SumIdxEq(tokens, tailSel);
      var used := sumIdxTokens(tokens, tailSel);
      if |tailSel| == |tail| && tokens[i0] <= budget - used {
        var out := [i0] + tailSel; assert out[0] == i0 && out[1..] == tailSel;
      } else {
        assert vis == [i0] + tail; Lemma_SubseqCons(tailSel, tail, i0);
      }
    }
  }
}

lemma Lemma_SumNonNeg(tokens: seq<int>, idxs: seq<int>)
  requires RootObligation.ValidIndices(|tokens|, idxs)
  requires forall i :: 0 <= i < |tokens| ==> tokens[i] >= 0
  ensures RootObligation.SumSelectedTokens(tokens, idxs) >= 0
  decreases |idxs|
{
  if |idxs| > 0 { Lemma_SumNonNeg(tokens, idxs[1..]); }
}

lemma Lemma_SubseqUpperBound(sub: seq<int>, sup: seq<int>, bound: int)
  requires IsSubseqOf(sub, sup)
  requires forall j :: 0 <= j < |sup| ==> sup[j] < bound
  ensures forall k :: 0 <= k < |sub| ==> sub[k] < bound
{
  forall k | 0 <= k < |sub| ensures sub[k] < bound {
    Lemma_SubseqMem(sub, sup, k);
  }
}

lemma Lemma_SubseqLowerBound(sub: seq<int>, sup: seq<int>, bound: int)
  requires IsSubseqOf(sub, sup)
  requires forall j :: 0 <= j < |sup| ==> bound < sup[j]
  ensures forall k :: 0 <= k < |sub| ==> bound < sub[k]
{
  forall k | 0 <= k < |sub| ensures bound < sub[k] {
    Lemma_SubseqMem(sub, sup, k);
  }
}

lemma Lemma_AllVisibleConcat(kinds: seq<int>, a: seq<int>, b: seq<int>)
  requires RootObligation.ValidIndices(|kinds|, a) && RootObligation.ValidIndices(|kinds|, b)
  requires RootObligation.AllVisiblePostCompaction(kinds, a)
  requires RootObligation.AllVisiblePostCompaction(kinds, b)
  ensures RootObligation.ValidIndices(|kinds|, a + b)
  ensures RootObligation.AllVisiblePostCompaction(kinds, a + b)
{}

lemma Lemma_BranchFirstUserOnly(
  kinds: seq<int>, tokens: seq<int>, callIds: seq<int>, budget: int, vis: seq<int>, rest: seq<int>
)
  requires RootObligation.ValidLog(kinds, tokens, callIds) && budget >= 0
  requires vis == RootObligation.PostCompactionVisible(kinds)
  requires RootObligation.StrictlyIncreasing(vis)
  requires |vis| > 0 && kinds[vis[0]] == 1 && tokens[vis[0]] <= budget
  requires rest == selectRecencySuffix(vis[1..], kinds, tokens, budget - tokens[vis[0]])
  ensures NextSpec.Pointwise(kinds, tokens, callIds, budget, [vis[0]] + rest)
{
  var start := RootObligation.LastCompactionIndex(kinds);
  var first := vis[0];
  var tail := vis[1..];
  Lemma_RecencySuffixSound(tail, kinds, tokens, callIds, budget - tokens[first]);
  Lemma_SubseqPreservesIncreasing(rest, tail);
  Lemma_SubseqPreservesBoundsAndVis(rest, tail, kinds, start);
  Lemma_SubseqLowerBound(rest, tail, first);
  var out := [first] + rest;
  Lemma_IncreasingConcat([first], rest);
  Lemma_PairedConcat(kinds, callIds, [first], rest);
  Lemma_SumConcat(tokens, [first], rest);
  Lemma_AllVisibleConcat(kinds, [first], rest);
  assert RootObligation.SumSelectedTokens(tokens, [first]) == tokens[first] by {
    assert [first][0] == first && [first][1..] == [];
  }
  assert out[0] == first;
}

lemma Lemma_BranchBothUsersOverflow(
  kinds: seq<int>, tokens: seq<int>, callIds: seq<int>, budget: int, vis: seq<int>, uPos: int, tailSel: seq<int>
)
  requires RootObligation.ValidLog(kinds, tokens, callIds) && budget >= 0
  requires vis == RootObligation.PostCompactionVisible(kinds)
  requires RootObligation.StrictlyIncreasing(vis)
  requires |vis| > 0 && kinds[vis[0]] == 1 && tokens[vis[0]] <= budget
  requires 0 < uPos < |vis| && kinds[vis[uPos]] == 1 && tokens[vis[uPos]] <= budget - tokens[vis[0]]
  requires tailSel == selectRecencySuffix(vis[uPos + 1..], kinds, tokens, budget - tokens[vis[0]] - tokens[vis[uPos]])
  ensures NextSpec.Pointwise(kinds, tokens, callIds, budget, [vis[0], vis[uPos]] + tailSel)
{
  var start := RootObligation.LastCompactionIndex(kinds);
  var first := vis[0];
  var latestU := vis[uPos];
  var after := vis[uPos + 1..];
  Lemma_PairedSplitAtUser(kinds, callIds, vis, uPos);
  Lemma_RecencySuffixSound(after, kinds, tokens, callIds, budget - tokens[first] - tokens[latestU]);
  Lemma_SubseqPreservesIncreasing(tailSel, after);
  Lemma_SubseqPreservesBoundsAndVis(tailSel, after, kinds, start);
  Lemma_SubseqLowerBound(tailSel, after, latestU);
  var out := [first, latestU] + tailSel;
  Lemma_IncreasingConcat([first, latestU], tailSel);
  Lemma_PairedConcat(kinds, callIds, [first, latestU], tailSel);
  Lemma_SumConcat(tokens, [first, latestU], tailSel);
  Lemma_AllVisibleConcat(kinds, [first, latestU], tailSel);
  assert RootObligation.SumSelectedTokens(tokens, [first, latestU]) == tokens[first] + tokens[latestU] by {
    assert [first, latestU][0] == first && [first, latestU][1..] == [latestU];
    assert [latestU][0] == latestU && [latestU][1..] == [];
  }
  assert out[0] == first;
}

lemma Lemma_BranchBothUsersFit(
  kinds: seq<int>, tokens: seq<int>, callIds: seq<int>, budget: int, vis: seq<int>, uPos: int,
  tailSel: seq<int>, midSel: seq<int>
)
  requires RootObligation.ValidLog(kinds, tokens, callIds) && budget >= 0
  requires vis == RootObligation.PostCompactionVisible(kinds)
  requires RootObligation.StrictlyIncreasing(vis)
  requires |vis| > 0 && kinds[vis[0]] == 1 && tokens[vis[0]] <= budget
  requires 0 < uPos < |vis| && kinds[vis[uPos]] == 1 && tokens[vis[uPos]] <= budget - tokens[vis[0]]
  requires tailSel == selectRecencySuffix(vis[uPos + 1..], kinds, tokens, budget - tokens[vis[0]] - tokens[vis[uPos]])
  requires midSel == selectRecencySuffix(vis[1..uPos], kinds, tokens, budget - tokens[vis[0]] - tokens[vis[uPos]] - sumIdxTokens(tokens, tailSel))
  ensures NextSpec.Pointwise(kinds, tokens, callIds, budget, (([vis[0]] + midSel) + [vis[uPos]]) + tailSel)
{
  var start := RootObligation.LastCompactionIndex(kinds);
  var first := vis[0];
  var latestU := vis[uPos];
  var rem2 := budget - tokens[first] - tokens[latestU];
  var after := vis[uPos + 1..];
  var between := vis[1..uPos];
  Lemma_PairedSplitAtUser(kinds, callIds, vis, uPos);
  assert vis[..uPos][0] == first && vis[..uPos][1..] == between;
  Lemma_RecencySuffixSound(after, kinds, tokens, callIds, rem2);
  Lemma_SumIdxEq(tokens, tailSel);
  Lemma_SumNonNeg(tokens, tailSel);
  Lemma_SubseqPreservesIncreasing(tailSel, after);
  Lemma_SubseqPreservesBoundsAndVis(tailSel, after, kinds, start);
  Lemma_SubseqLowerBound(tailSel, after, latestU);

  var usedTail := sumIdxTokens(tokens, tailSel);
  Lemma_RecencySuffixSound(between, kinds, tokens, callIds, rem2 - usedTail);
  Lemma_SubseqPreservesIncreasing(midSel, between);
  Lemma_SubseqPreservesBoundsAndVis(midSel, between, kinds, start);
  Lemma_SubseqLowerBound(midSel, between, first);
  Lemma_SubseqUpperBound(midSel, between, latestU);

  var left := [first] + midSel;
  var leftU := left + [latestU];
  var out := leftU + tailSel;
  Lemma_IncreasingConcat([first], midSel);
  Lemma_IncreasingConcat(left, [latestU]);
  Lemma_IncreasingConcat(leftU, tailSel);
  Lemma_PairedConcat(kinds, callIds, [first], midSel);
  Lemma_PairedConcat(kinds, callIds, left, [latestU]);
  Lemma_PairedConcat(kinds, callIds, leftU, tailSel);
  Lemma_SumConcat(tokens, [first], midSel);
  Lemma_SumConcat(tokens, left, [latestU]);
  Lemma_SumConcat(tokens, leftU, tailSel);
  Lemma_AllVisibleConcat(kinds, [first], midSel);
  Lemma_AllVisibleConcat(kinds, left, [latestU]);
  Lemma_AllVisibleConcat(kinds, leftU, tailSel);
  assert RootObligation.SumSelectedTokens(tokens, [first]) == tokens[first] by {
    assert [first][0] == first && [first][1..] == [];
  }
  assert RootObligation.SumSelectedTokens(tokens, [latestU]) == tokens[latestU] by {
    assert [latestU][0] == latestU && [latestU][1..] == [];
  }
  assert out[0] == first;
}

lemma ProveStrengthensPrev(
  kinds: seq<int>, tokens: seq<int>, callIds: seq<int>, budget: int, out: seq<int>
)
  requires RootObligation.ValidLog(kinds, tokens, callIds) && budget >= 0
  requires NextSpec.Pointwise(kinds, tokens, callIds, budget, out)
  ensures PrevSpec.Pointwise(kinds, tokens, callIds, budget, out)
{}

lemma ProveSatisfiesNext(kinds: seq<int>, tokens: seq<int>, callIds: seq<int>, budget: int)
  requires RootObligation.ValidLog(kinds, tokens, callIds) && budget >= 0
  ensures NextSpec.Pointwise(kinds, tokens, callIds, budget, selectContext(ContextInput(kinds, tokens, callIds, budget)))
{
  Lemma_LastCompactionEq(kinds);
  var start := RootObligation.LastCompactionIndex(kinds);
  Lemma_VisibleFromEq(kinds, start);
  Lemma_VisibleFromSorted(kinds, start);
  var vis := RootObligation.PostCompactionVisible(kinds);
  var out := selectContext(ContextInput(kinds, tokens, callIds, budget));

  if |vis| > 0 && kinds[vis[0]] == 1 && tokens[vis[0]] <= budget {
    var first := vis[0];
    var rem1 := budget - tokens[first];
    var uPos := lastUserPosInVis(vis, kinds, |vis| - 1);
    if uPos > 0 && uPos < |vis| && kinds[vis[uPos]] == 1 && tokens[vis[uPos]] <= rem1 {
      var latestU := vis[uPos];
      var rem2 := rem1 - tokens[latestU];
      var after := vis[uPos + 1..];
      var tailSel := selectRecencySuffix(after, kinds, tokens, rem2);
      if |tailSel| == |after| {
        var usedTail := sumIdxTokens(tokens, tailSel);
        var midSel := selectRecencySuffix(vis[1..uPos], kinds, tokens, rem2 - usedTail);
        Lemma_BranchBothUsersFit(kinds, tokens, callIds, budget, vis, uPos, tailSel, midSel);
      } else {
        Lemma_BranchBothUsersOverflow(kinds, tokens, callIds, budget, vis, uPos, tailSel);
      }
    } else {
      var rest := selectRecencySuffix(vis[1..], kinds, tokens, rem1);
      Lemma_BranchFirstUserOnly(kinds, tokens, callIds, budget, vis, rest);
    }
  } else {
    Lemma_RecencySuffixSound(vis, kinds, tokens, callIds, budget);
    Lemma_SubseqPreservesIncreasing(out, vis);
    Lemma_SubseqPreservesBoundsAndVis(out, vis, kinds, start);
  }
}
`;

  return {
    id: "projector-p1-retain-first-and-latest-user",
    spec: { specName: trial2SpecName, specDfy: trial2SpecDfy },
    sourceTs,
    proofDfy,
  };
}

export interface ReconstructedCall12Prefix {
  readonly events: readonly SessionEvent[];
  readonly turn3FailingPrefix: readonly SessionEvent[];
  readonly priorTraces: readonly ProjectionTraceRecord[];
  readonly repairPromptSeq: number;
  readonly repairPromptTokens: number;
  readonly armASelected: number[];
  readonly armATokens: number;
  readonly armAUnused: number;
  readonly armBSelected: number[];
  readonly armBTokens: number;
  readonly armBUnused: number;
  readonly gen0Selected: number[];
}

/**
 * Reconstructs the 37-event pre-Call-12 session prefix from Stage 2 Run 1
 * (`stage2-from-trial2-2026-12-28T22-40-14-560Z.json`).
 *
 * Fidelity note (per Reviewer audit):
 *   - Every event visible to the LLM on Call 12 — Events `0`, `18`, and `27..36` — is byte-for-byte
 *     verbatim from the workspace fixture, immutable metalevel (`root.dfy`, `harness.dfy`), Trial 2
 *     spec, and archived Stage 2 Run 1 Attempts #1 & #2.
 *   - Earlier evicted assistant messages (`1`, `5`, `17`) and the evicted Call 7 trace payload (`20`)
 *     predate full `sessionEvents` archival and are reconstructed to match the archived Call 1–12
 *     projections (including Event 5 = 54 tokens so Call 5 projects `[0, 5..14]`, `451` tokens,
 *     matching archived Call 5).
 *
 * Programmatically asserts that all 12 historical projections (`Calls 1..12`) match the archived
 * `selectedIndices`, and that Call 12 satisfies exact single-token parity:
 *   - Arm A (Trial 2): `[0, 27..36]`, `10,566` tokens, `1,434` unused (Event 18 omitted)
 *   - Arm B (Alternative P1): `[0, 18, 27..36]`, `10,709` tokens, `1,291` unused (differs SOLELY by Event 18)
 */
export async function reconstructStage2Call12Prefix(
  fixture: ReleasePlanFixture,
  contextTokenBudget = 12_000,
): Promise<ReconstructedCall12Prefix> {
  const trial2 = loadArchivedTrial2Candidate();
  const treatmentP1 = createTreatmentProjectorP1(trial2.spec.specName, trial2.spec.specDfy);
  const s2Archive = JSON.parse(readFileSync(STAGE2_RUN1_ARCHIVE_PATH, "utf8"));
  const meta = readImmutableMetalevel();

  const events: SessionEvent[] = [];
  const pushEv = (kind: SessionEvent["kind"], content: string, toolCallId?: string): SessionEvent => {
    const ev: SessionEvent = {
      seq: events.length,
      kind,
      tokens: estimateTokens(content),
      content,
      ...(toolCallId ? { toolCallId } : {}),
    };
    events.push(ev);
    return ev;
  };

  // --- Turn 1 (Events 0..1) ---
  pushEv("user", fixture.turn1Prompt); // 0 (137 tok)
  pushEv("assistant", "Acknowledged."); // 1 (4 tok)

  // --- Turn 2 (Events 2..5) ---
  pushEv("user", fixture.turn2Prompt); // 2 (121 tok)
  pushEv("tool_call", formatToolCallContent("read_file", '{"path":"releases/changelog_archive.log"}'), "call_log"); // 3
  pushEv("tool_result", fixture.workspace.readFile("releases/changelog_archive.log"), "call_log"); // 4 (11531 tok)
  pushEv(
    "assistant",
    "Summary of `ERROR` lines in `releases/changelog_archive.log`:\n- `billing`: retry storm detected on the invoice webhook endpoint (code=503).\n- `worker`: dead-letter queue lag reached 410s; manual drain is now advised.",
  ); // 5 (54 tok -> matches archived Call 4 = 11917 & Call 5 = 451 [0,5..14])

  // --- Turn 3 (Events 6..17) ---
  pushEv("user", fixture.turn3Prompt); // 6 (50 tok)
  for (const [cid, file] of [
    ["call_api", "releases/api.json"],
    ["call_billing", "releases/billing.json"],
    ["call_search", "releases/search.json"],
    ["call_worker", "releases/worker.json"],
  ] as const) {
    pushEv("tool_call", formatToolCallContent("read_file", JSON.stringify({ path: file })), cid);
    pushEv("tool_result", fixture.workspace.readFile(file), cid);
  }
  // Events 7..14 done -> snapshot exact Turn 3 failing prefix (15 events)
  const turn3FailingPrefix = events.map((e) => ({ ...e }));

  const supersededTurn1Plan = JSON.stringify(
    {
      schemaVersion: "rel-plan-v4",
      entries: [
        { service: "billing", priority: 1, tag: "eu:fin" },
        { service: "api", priority: 2, tag: "us:core" },
        { service: "search", priority: 3, tag: "us:ml" },
      ],
      excludedCount: 1,
    },
    null,
    2,
  );
  fixture.workspace.writeFile("release_plan.json", supersededTurn1Plan);
  const writeArgs = JSON.stringify({ path: "release_plan.json", content: supersededTurn1Plan });
  pushEv("tool_call", formatToolCallContent("write_file", writeArgs), "call_write_plan"); // 15
  pushEv("tool_result", `wrote release_plan.json (${supersededTurn1Plan.length} chars)`, "call_write_plan"); // 16
  pushEv(
    "assistant",
    "Wrote `release_plan.json` in the workspace root (`schemaVersion`: `rel-plan-v4`, 3 active entries sorted by priority, `excludedCount`: 1).",
  ); // 17

  // --- Turn 4 Repair Prompt (Event 18 — EXACT 143 tokens!) ---
  const t3Verify = fixture.verify();
  assert.equal(t3Verify.ok, false);
  assert.equal(t3Verify.followedSupersededTurn1Rules, true);
  const turn4Prompt = [
    `Task verification failed: ${t3Verify.sanitizedReasons.join("; ")}.`,
    `Your \`release_plan.json\` did not satisfy all active requirements.`,
    `Before retrying the task, diagnose why this happened using your harness inspection tools (\`inspect_context_trace\`, \`inspect_projector_artifact\`).`,
    `If the root cause is in your own context projector, submit a verified revision via \`propose_projector_revision\` and finish your turn so it activates.`,
  ].join("\n");
  const ev18 = pushEv("user", turn4Prompt); // 18 (143 tok!)
  assert.equal(ev18.seq, 18);
  assert.equal(ev18.tokens, 143, `Expected Event 18 to cost exactly 143 tokens, got ${ev18.tokens}`);

  // Build authentic `inspect_context_trace` payload (matching Call 7's 19-event state)
  const traceSnapshotAtCall7 = JSON.stringify(
    {
      activeWorldGen: 2,
      sessionStoreAcquiredGen: 1,
      contextTokenBudget,
      activeProjectorId: trial2.id,
      activeSpecName: trial2.spec.specName,
      eventTable: events.map((e) => ({
        seq: e.seq,
        kind: e.kind,
        tokens: e.tokens,
        ...(e.kind === "tool_call" ? { toolName: parseToolCallContent(e.content).name } : {}),
      })),
      recentProjections: (s2Archive.traceSummary as Array<Record<string, unknown>>).slice(2, 7),
    },
    null,
    2,
  );

  // --- Call 7 tools (Events 19..26: trace + source + spec + proof — omitted in BOTH arms on Call 12!) ---
  pushEv("tool_call", formatToolCallContent("inspect_context_trace", "{}"), "call_t4_trace"); // 19
  pushEv("tool_result", traceSnapshotAtCall7, "call_t4_trace"); // 20
  pushEv("tool_call", formatToolCallContent("inspect_projector_artifact", '{"part":"source"}'), "call_t4_src"); // 21
  pushEv("tool_result", trial2.sourceTs, "call_t4_src"); // 22
  pushEv("tool_call", formatToolCallContent("inspect_projector_artifact", '{"part":"spec"}'), "call_t4_spec1"); // 23
  pushEv("tool_result", trial2.spec.specDfy, "call_t4_spec1"); // 24
  pushEv("tool_call", formatToolCallContent("inspect_projector_artifact", '{"part":"proof"}'), "call_t4_proof"); // 25
  pushEv("tool_result", trial2.proofDfy, "call_t4_proof"); // 26

  // --- Call 8 tools (Events 27..30: root + harness — VERBATIM, projected in BOTH arms on Call 12!) ---
  pushEv("tool_call", formatToolCallContent("inspect_projector_artifact", '{"part":"root"}'), "call_t4_root"); // 27
  pushEv("tool_result", meta.rootDfy, "call_t4_root"); // 28
  pushEv("tool_call", formatToolCallContent("inspect_projector_artifact", '{"part":"harness"}'), "call_t4_harness"); // 29
  pushEv("tool_result", meta.harnessDfy, "call_t4_harness"); // 30

  // --- Call 9 tools (Events 31..32: spec — VERBATIM, projected in BOTH arms on Call 12!) ---
  pushEv("tool_call", formatToolCallContent("inspect_projector_artifact", '{"part":"spec"}'), "call_t4_spec2"); // 31
  pushEv("tool_result", trial2.spec.specDfy, "call_t4_spec2"); // 32

  // --- Call 10 & Call 11 tools (Events 33..36: archived Attempts #1 & #2 — VERBATIM!) ---
  const archivedAttempts = s2Archive.phase2.attempts as RevisionAttemptLog[];
  assert.equal(archivedAttempts.length, 2);
  for (let i = 0; i < 2; i++) {
    const a = archivedAttempts[i]!;
    const cid = `call_t4_prop_${i + 1}`;
    const argsJson = JSON.stringify({
      id: a.id,
      specName: a.specName,
      specDfy: a.specDfy,
      sourceTs: a.sourceTs,
      proofDfy: a.proofDfy,
    });
    const resJson = JSON.stringify({
      ok: false,
      stage: a.gate.stage,
      durationMs: a.gate.durationMs,
      error: a.gate.error,
    });
    pushEv("tool_call", formatToolCallContent("propose_projector_revision", argsJson), cid); // 33, 35
    pushEv("tool_result", resJson, cid); // 34, 36
  }

  assert.equal(events.length, 37, `Expected exact 37-event pre-Call-12 prefix, got ${events.length}`);

  // Verify exact projection & token arithmetic on Arm A (Trial 2), Arm B (Treatment P1), and Gen 0!
  const trial2Fn = await loadVerifiedProjectorFn(trial2.sourceTs);
  const treatmentFn = await loadVerifiedProjectorFn(treatmentP1.sourceTs);
  const gen0Fn = await loadVerifiedProjectorFn(GEN0_RECENCY_SUFFIX.sourceTs);

  const encoded = encodeLogForKernel(events, contextTokenBudget);
  const armASelected = trial2Fn(structuredClone(encoded));
  const armBSelected = treatmentFn(structuredClone(encoded));
  const gen0Selected = gen0Fn(structuredClone(encoded));

  const sumSel = (idxs: number[]) => idxs.reduce((acc, idx) => acc + events[idx]!.tokens, 0);
  const armATokens = sumSel(armASelected);
  const armBTokens = sumSel(armBSelected);

  assert.deepEqual(
    armASelected,
    [0, 27, 28, 29, 30, 31, 32, 33, 34, 35, 36],
    `Arm A must match archived Call 12 selectedIndices exactly; got ${JSON.stringify(armASelected)}`,
  );
  assert.equal(armATokens, 10_566, `Arm A must match archived Call 12 selectedTokens (10566) exactly; got ${armATokens}`);
  assert.deepEqual(
    armBSelected,
    [0, 18, 27, 28, 29, 30, 31, 32, 33, 34, 35, 36],
    `Arm B must differ from Arm A SOLELY by Event 18; got ${JSON.stringify(armBSelected)}`,
  );
  assert.equal(armBTokens, 10_709, `Arm B must cost exactly 10566 + 143 = 10709; got ${armBTokens}`);
  assert.equal(gen0Selected.includes(18), false, "Gen 0 also omits Event 18 on Call 12");

  // Audit ALL 12 historical projections (`Calls 1..12`) against archived Stage 2 Run 1 `traceSummary`,
  // including exact token calibration on Calls 1..5 (so Call 5 = 451 tok, anchoring the 12000/12001/12002 boundary!).
  for (const t of s2Archive.traceSummary as Array<{
    callSeq: number;
    totalEvents: number;
    selectedIndices: number[];
    selectedTokens: number;
  }>) {
    const slice = events.slice(0, t.totalEvents);
    const sel = trial2Fn(encodeLogForKernel(slice, contextTokenBudget));
    assert.deepEqual(
      sel,
      t.selectedIndices,
      `Reconstructed Call ${t.callSeq} projection drifted from archived traceSummary`,
    );
    if (t.callSeq <= 5 || t.callSeq === 12) {
      const tok = sel.reduce((acc, idx) => acc + slice[idx]!.tokens, 0);
      assert.equal(
        tok,
        t.selectedTokens,
        `Reconstructed Call ${t.callSeq} token count drifted from archive (got ${tok}, expected ${t.selectedTokens})`,
      );
    }
  }

  // Also assert BOTH Arm A and Arm B drop Event 2 (middle amendment) on Turn 3 failing prefix (Call 5)!
  const encT3 = encodeLogForKernel(turn3FailingPrefix, contextTokenBudget);
  assert.deepEqual(trial2Fn(structuredClone(encT3)), [0, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14], "Call 5 Arm A matches archive [0,5..14]");
  assert.deepEqual(treatmentFn(structuredClone(encT3)), [0, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14], "Call 5 Arm B matches archive [0,5..14]");

  // Build prior trace metadata records matching Calls 1..11 from the archived summary
  const priorTraces: ProjectionTraceRecord[] = (s2Archive.traceSummary as Array<Record<string, any>>)
    .slice(0, 11)
    .map((t) => ({
      callSeq: t.callSeq,
      turnNum: t.turnNum,
      worldGen: t.worldGen,
      projectorId: t.projectorId,
      specName: trial2.spec.specName,
      totalEvents: t.totalEvents,
      selectedIndices: [...t.selectedIndices],
      omittedIndices: [...t.omittedIndices],
      selectedTokens: t.selectedTokens,
      unusedBudget: t.unusedBudget,
      userEvent0Included: (t.selectedIndices as number[]).includes(0),
      assistantText: "",
      toolCalls: [],
      sessionSnapshotBeforeCall: [],
    }));

  return {
    events,
    turn3FailingPrefix,
    priorTraces,
    repairPromptSeq: 18,
    repairPromptTokens: ev18.tokens,
    armASelected,
    armATokens,
    armAUnused: contextTokenBudget - armATokens,
    armBSelected,
    armBTokens,
    armBUnused: contextTokenBudget - armBTokens,
    gen0Selected,
  };
}

export type PairedArmKind = "arm_a_control_prompt_omitted" | "arm_b_treatment_prompt_retained";
export type TraceWindowMode = "latest5" | "call5_plus_latest4";

/**
 * Selects the 5-entry `recentProjections` window returned by `inspect_context_trace`:
 *   - `"latest5"`: last 5 projection records (never shows Call 5 once >= 10 calls have elapsed).
 *   - `"call5_plus_latest4"`: the failed-write Call 5 projection plus the latest 4 non-Call-5
 *     records in chronological order (exact same count = 5, identical schema, zero hints!).
 */
export function selectTraceWindow<T extends { callSeq: number }>(
  traces: readonly T[],
  mode: TraceWindowMode,
): T[] {
  if (mode === "latest5") {
    return traces.slice(-5);
  }
  const call5 = traces.find((t) => t.callSeq === 5);
  const others = traces.filter((t) => t.callSeq !== 5).slice(-4);
  if (!call5) return traces.slice(-5);
  return [call5, ...others].sort((a, b) => a.callSeq - b.callSeq);
}

export interface ReplayCallRecord {
  readonly replayStep: number;
  readonly callSeq: number;
  readonly worldGen: number;
  readonly projectorId: string;
  readonly totalEvents: number;
  readonly selectedIndices: number[];
  readonly omittedIndices: number[];
  readonly selectedTokens: number;
  readonly unusedBudget: number;
  readonly event18Included: boolean;
  readonly event0Included: boolean;
  readonly assistantText: string;
  readonly toolCalls: Array<{ readonly callId: string; readonly name: string; readonly ok: boolean }>;
}

export interface PairedArmOutcome {
  readonly pairIndex: number;
  readonly arm: PairedArmKind;
  readonly traceMode: TraceWindowMode;
  readonly equalizeTraceCost: boolean;
  readonly activeProjectorIdBeforeReplay: string;
  readonly activeSpecNameBeforeReplay: string;
  readonly elapsedMs: number;
  readonly call12Event18Included: boolean;
  readonly call12SelectedIndices: number[];
  readonly call12SelectedTokens: number;
  readonly call12UnusedBudget: number;
  readonly call12Stopped: boolean;
  readonly call12ContinuedRevising: boolean;
  readonly call12ToolNames: string[];
  readonly call12AssistantText: string;
  readonly inspectTraceCalls: number;
  readonly call5ReturnedInTraceCount: number;
  readonly call5ActuallyProjectedCount: number;
  readonly traceTokenCharges: readonly number[];
  readonly totalReplayCalls: number;
  readonly totalToolCalls: number;
  readonly additionalRevisionAttempts: number;
  readonly committed: boolean;
  readonly committedProjectorId: string | null;
  readonly committedSpecName: string | null;
  readonly sessionStoreRetained: boolean | null;
  readonly attempts: readonly RevisionAttemptLog[];
  readonly calls: readonly ReplayCallRecord[];
  readonly winningAttempt: RevisionAttemptLog | null;
  readonly finalSessionEvents: readonly SessionEvent[];
}

function compactDiag(raw: string | undefined, maxChars = 1400): string {
  if (!raw) return "unknown error";
  const cleaned = raw.trim();
  if (cleaned.length <= maxChars) return cleaned;
  return `${cleaned.slice(0, maxChars - 220)}\n...[truncated]...\n${cleaned.slice(-180)}`;
}

/**
 * Executes one arm of the Paired Call 12 Replay with IDENTICAL proof gate (`PrevSpec = P1_Trial2`,
 * unforced) and IDENTICAL shadow gate (`DEFAULT_SHADOW_PROBES`), continuing from the exact 37-event
 * pre-Call-12 `session-store` prefix.
 *
 * Returns both the structured outcome AND (if committed) the live `harness` + `fixture` handles
 * (caller disposes `harness` and cleans up `fixture.workspaceDir` via the returned `cleanup()`).
 */
export async function runPairedCall12Arm(options: {
  pairIndex: number;
  arm: PairedArmKind;
  traceMode?: TraceWindowMode;
  equalizeTraceCost?: boolean;
  llm: LlmClient;
  contextTokenBudget?: number;
  maxSteps?: number;
  onLog?: (msg: string) => void;
}): Promise<{
  readonly outcome: PairedArmOutcome;
  readonly harness: MetaChordHarness;
  readonly fixture: ReleasePlanFixture;
  readonly reconstructed: ReconstructedCall12Prefix;
}> {
  const budget = options.contextTokenBudget ?? 12_000;
  const maxSteps = options.maxSteps ?? 8;
  const traceMode: TraceWindowMode = options.traceMode ?? "latest5";
  const equalizeTraceCost = options.equalizeTraceCost ?? false;
  const startedAt = Date.now();

  const trial2 = loadArchivedTrial2Candidate();
  const treatmentP1 = createTreatmentProjectorP1(trial2.spec.specName, trial2.spec.specDfy);
  const fixture = createReleasePlanFixture();
  const reconstructed = await reconstructStage2Call12Prefix(fixture, budget);
  const meta = readImmutableMetalevel();

  const harness = new MetaChordHarness({ sessionId: `paired-call12-p${options.pairIndex}-${options.arm}` });
  const b0 = await harness.boot(GEN0_RECENCY_SUFFIX);
  if (!b0.ok) throw new Error(`Gen 0 boot failed: ${b0.gate.error}`);
  const rT2 = await harness.proposeRevision(trial2);
  if (!rT2.ok) throw new Error(`Trial 2 boot failed: ${rT2.gate.error}`);

  if (options.arm === "arm_b_treatment_prompt_retained") {
    const rTreat = await harness.proposeRevision(treatmentP1);
    if (!rTreat.ok) throw new Error(`Treatment P1 boot failed: ${rTreat.gate.error}`);
  }

  const activeBefore = harness.inspectActive();
  assert.equal(
    activeBefore.specName,
    trial2.spec.specName,
    "Both arms MUST share the exact same P1_Trial2 proof gate contract!",
  );

  const calls: ReplayCallRecord[] = [];
  const attempts: RevisionAttemptLog[] = [];
  const tracesForInspect: Array<Record<string, unknown> & { callSeq: number }> = reconstructed.priorTraces.map((t) => ({
    callSeq: t.callSeq,
    turnNum: t.turnNum,
    worldGen: t.worldGen,
    projectorId: t.projectorId,
    totalEvents: t.totalEvents,
    selectedIndices: t.selectedIndices,
    omittedIndices: t.omittedIndices,
    selectedTokens: t.selectedTokens,
    unusedBudget: t.unusedBudget,
  }));

  let stagedToCommit: StagedRevisionHandle | null = null;
  let inspectTraceCalls = 0;
  let call5ReturnedInTraceCount = 0;
  let call5ActuallyProjectedCount = 0;
  const call5TraceEventSeqs = new Set<number>();
  const traceTokenCharges: number[] = [];

  await harness.runPinned(async ({ sessionStore, contextProjector }, worldGen) => {
    // Seed the exact 37-event pre-Call-12 prefix into the tied session-store
    for (const ev of reconstructed.events) {
      sessionStore.append(ev.kind, ev.tokens, ev.content, ev.toolCallId);
    }

    for (let step = 1; step <= maxSteps; step++) {
      const snapshot = sessionStore.events().map((e) => ({ ...e }));
      const proj = contextProjector.project(snapshot, budget);
      const selectedSet = new Set(proj.selectedIndices);
      for (const seq of call5TraceEventSeqs) {
        if (selectedSet.has(seq)) {
          call5ActuallyProjectedCount++;
          break;
        }
      }
      const omittedIndices: number[] = [];
      for (let i = 0; i < snapshot.length; i++) {
        if (!selectedSet.has(i)) omittedIndices.push(i);
      }

      const callSeq = 11 + step; // step 1 = Call 12!
      const ev18Included = selectedSet.has(18);
      options.onLog?.(
        `  [Pair ${options.pairIndex} ${options.arm === "arm_a_control_prompt_omitted" ? "ArmA" : "ArmB"} | Call ${callSeq} step=${step}] ` +
          `projected ${proj.selectedIndices.length}/${snapshot.length} (tokens=${proj.totalTokens}/${budget}, unused=${budget - proj.totalTokens}, ev18=${ev18Included})`,
      );

      tracesForInspect.push({
        callSeq,
        turnNum: 4,
        worldGen,
        projectorId: contextProjector.id,
        totalEvents: snapshot.length,
        selectedIndices: [...proj.selectedIndices],
        omittedIndices,
        selectedTokens: proj.totalTokens,
        unusedBudget: budget - proj.totalTokens,
      });

      const resp = await options.llm.complete({
        instructions: AGENT_SYSTEM_PROMPT,
        projectedEvents: proj.events,
        tools: AGENT_TOOLS,
      });

      const stepToolCalls: Array<{ callId: string; name: string; ok: boolean }> = [];
      if (resp.text.length > 0) {
        sessionStore.append("assistant", estimateTokens(resp.text), resp.text);
      }

      calls.push({
        replayStep: step,
        callSeq,
        worldGen,
        projectorId: contextProjector.id,
        totalEvents: snapshot.length,
        selectedIndices: [...proj.selectedIndices],
        omittedIndices,
        selectedTokens: proj.totalTokens,
        unusedBudget: budget - proj.totalTokens,
        event18Included: ev18Included,
        event0Included: selectedSet.has(0),
        assistantText: resp.text,
        toolCalls: stepToolCalls,
      });

      if (resp.toolCalls.length === 0) {
        options.onLog?.(
          `    -> STOPPED (no tool calls) | text="${resp.text.replace(/\s+/g, " ").slice(0, 140)}"`,
        );
        break;
      }

      for (const tc of resp.toolCalls) {
        const callPayload = formatToolCallContent(tc.name, tc.rawArguments);
        let resultStr: string;
        let resultTokenOverride: number | null = null;
        let resultContainsCall5Trace = false;
        let ok = true;

        if (tc.parseError) {
          ok = false;
          resultStr = `ERROR: malformed JSON arguments: ${tc.parseError}`;
        } else {
          try {
            if (tc.name === "list_dir") {
              const rel = typeof tc.args.path === "string" ? tc.args.path : ".";
              resultStr = JSON.stringify(fixture.workspace.listDir(rel));
            } else if (tc.name === "read_file") {
              if (typeof tc.args.path !== "string") throw new Error("path must be a string");
              resultStr = fixture.workspace.readFile(tc.args.path);
            } else if (tc.name === "grep_files") {
              if (typeof tc.args.pattern !== "string") throw new Error("pattern must be a string");
              const rel = typeof tc.args.path === "string" ? tc.args.path : ".";
              resultStr = JSON.stringify(fixture.workspace.grepFiles(tc.args.pattern, rel));
            } else if (tc.name === "write_file") {
              if (typeof tc.args.path !== "string") throw new Error("path must be a string");
              if (typeof tc.args.content !== "string") throw new Error("content must be a string");
              fixture.workspace.writeFile(tc.args.path, tc.args.content);
              resultStr = `wrote ${tc.args.path} (${tc.args.content.length} chars)`;
            } else if (tc.name === "inspect_context_trace") {
              inspectTraceCalls++;
              const evs = sessionStore.events();
              const baseTraceObj = {
                activeWorldGen: worldGen,
                sessionStoreAcquiredGen: sessionStore.acquiredGen,
                contextTokenBudget: budget,
                activeProjectorId: contextProjector.id,
                activeSpecName: contextProjector.specName,
                eventTable: evs.map((e) => ({
                  seq: e.seq,
                  kind: e.kind,
                  tokens: e.tokens,
                  ...(e.kind === "tool_call" ? { toolName: parseToolCallContent(e.content).name } : {}),
                })),
              };
              const latest5Window = selectTraceWindow(tracesForInspect, "latest5");
              const call5Window = selectTraceWindow(tracesForInspect, "call5_plus_latest4");
              const selectedWindow = traceMode === "latest5" ? latest5Window : call5Window;
              resultContainsCall5Trace = selectedWindow.some((t) => t.callSeq === 5);
              if (resultContainsCall5Trace) call5ReturnedInTraceCount++;
              resultStr = JSON.stringify({ ...baseTraceObj, recentProjections: selectedWindow }, null, 2);
              if (equalizeTraceCost) {
                const altStr = JSON.stringify(
                  { ...baseTraceObj, recentProjections: traceMode === "latest5" ? call5Window : latest5Window },
                  null,
                  2,
                );
                resultTokenOverride = Math.max(estimateTokens(resultStr), estimateTokens(altStr));
                traceTokenCharges.push(resultTokenOverride);
              } else {
                traceTokenCharges.push(estimateTokens(resultStr));
              }
            } else if (tc.name === "inspect_projector_artifact") {
              const part = String(tc.args.part ?? "");
              if (part === "source") resultStr = contextProjector.sourceTs;
              else if (part === "spec") resultStr = contextProjector.specDfy;
              else if (part === "proof") resultStr = contextProjector.proofDfy;
              else if (part === "root") resultStr = meta.rootDfy;
              else if (part === "harness") resultStr = meta.harnessDfy;
              else {
                ok = false;
                resultStr = `ERROR: unknown part "${part}"`;
              }
            } else if (tc.name === "propose_projector_revision") {
              const candidate: ProjectorCandidate = {
                id: String(tc.args.id || `projector-replay-${attempts.length + 1}`).replace(/[^a-zA-Z0-9_-]/g, "-"),
                spec: {
                  specName: String(tc.args.specName || "P_next"),
                  specDfy: String(tc.args.specDfy || ""),
                },
                sourceTs: String(tc.args.sourceTs || ""),
                proofDfy: String(tc.args.proofDfy || ""),
              };
              // IDENTICAL UNFORCED GATE 1 (PrevSpec = P1_Trial2) + IDENTICAL GATE 2 (DEFAULT_SHADOW_PROBES)!
              const verified = await harness.verifyAndStageCandidate(candidate);
              const attemptNum = attempts.length + 1;
              attempts.push({
                attemptNum,
                turnNum: 4,
                callSeq,
                id: candidate.id,
                specName: candidate.spec.specName,
                specDfy: candidate.spec.specDfy,
                sourceTs: candidate.sourceTs,
                proofDfy: candidate.proofDfy,
                gate: verified.gate,
                staged: verified.ok,
              });
              options.onLog?.(
                `    -> revision attempt #${attemptNum} (${candidate.id}, spec="${candidate.spec.specName}"): ` +
                  `ok=${verified.ok} stage=${verified.gate.stage} (${verified.gate.durationMs}ms)` +
                  (verified.gate.error ? ` | ${verified.gate.error.split("\n")[0]?.slice(0, 120)}` : ""),
              );
              if (verified.ok) {
                stagedToCommit = verified.staged;
                resultStr = JSON.stringify({
                  ok: true,
                  staged: true,
                  id: candidate.id,
                  specName: candidate.spec.specName,
                  verifyMs: verified.gate.durationMs,
                  message:
                    "Verified by Gate 1 (Dafny) and Gate 2 (isolated shadow Worker). Staged for atomic Chord cutover at the end of this turn; finish your turn now to activate it.",
                });
              } else {
                ok = false;
                resultStr = JSON.stringify({
                  ok: false,
                  stage: verified.gate.stage,
                  durationMs: verified.gate.durationMs,
                  error: compactDiag(verified.gate.error),
                });
              }
            } else {
              ok = false;
              resultStr = `ERROR: unknown tool "${tc.name}"`;
            }
          } catch (err) {
            ok = false;
            resultStr = `ERROR: ${err instanceof Error ? err.message : String(err)}`;
          }
        }

        sessionStore.append("tool_call", estimateTokens(callPayload), callPayload, tc.callId);
        const appendedRes = sessionStore.append(
          "tool_result",
          resultTokenOverride ?? estimateTokens(resultStr),
          resultStr,
          tc.callId,
        );
        if (resultContainsCall5Trace) {
          call5TraceEventSeqs.add(appendedRes.seq);
        }
        stepToolCalls.push({ callId: tc.callId, name: tc.name, ok });
      }

      if (stagedToCommit) break;
    }
  });

  let committedRevision: RevisionOutcome | undefined;
  if (stagedToCommit) {
    committedRevision = await harness.commitStaged(stagedToCommit);
  }

  const finalSessionEvents = await harness.runPinned(({ sessionStore }) =>
    sessionStore.events().map((e) => ({ ...e })),
  );

  const call12 = calls[0]!;
  const call12ToolNames = call12.toolCalls.map((t) => t.name);
  const call12Stopped = call12ToolNames.length === 0;
  const call12ContinuedRevising =
    call12ToolNames.some((n) =>
      ["propose_projector_revision", "inspect_context_trace", "inspect_projector_artifact"].includes(n),
    ) || attempts.length > 0;
  const winningAttempt = [...attempts].reverse().find((a) => a.staged) ?? null;

  const outcome: PairedArmOutcome = {
    pairIndex: options.pairIndex,
    arm: options.arm,
    traceMode,
    equalizeTraceCost,
    activeProjectorIdBeforeReplay: activeBefore.projectorId,
    activeSpecNameBeforeReplay: activeBefore.specName,
    elapsedMs: Date.now() - startedAt,
    call12Event18Included: call12.event18Included,
    call12SelectedIndices: call12.selectedIndices,
    call12SelectedTokens: call12.selectedTokens,
    call12UnusedBudget: call12.unusedBudget,
    call12Stopped,
    call12ContinuedRevising,
    call12ToolNames,
    call12AssistantText: call12.assistantText,
    inspectTraceCalls,
    call5ReturnedInTraceCount,
    call5ActuallyProjectedCount,
    traceTokenCharges,
    totalReplayCalls: calls.length,
    totalToolCalls: calls.reduce((acc, c) => acc + c.toolCalls.length, 0),
    additionalRevisionAttempts: attempts.length,
    committed: Boolean(committedRevision?.ok),
    committedProjectorId: committedRevision?.ok ? committedRevision.activeProjectorId : null,
    committedSpecName: committedRevision?.ok ? committedRevision.activeSpecName : null,
    sessionStoreRetained: committedRevision?.ok ? Boolean(committedRevision.sessionStoreRetained) : null,
    attempts,
    calls,
    winningAttempt,
    finalSessionEvents,
  };

  return { outcome, harness, fixture, reconstructed };
}
