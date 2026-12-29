/**
 * Feasibility Prototype Candidates for `metachord-lemmascript`
 *
 * Exercises the full ratcheting progression over `context-projector`:
 *   - `GEN0_RECENCY_SUFFIX` (`P0:root`): valid under RootObligation, but head-of-line blocks on bulky tools.
 *   - `NEG_BROKEN_PAIR_DROP`: tries to drop oversized tool_result without its tool_call -> REJECTED by Dafny (P0).
 *   - `NEG_REORDERED_USERS_FIRST`: moves user messages ahead of earlier events -> REJECTED by Dafny (P0).
 *   - `NEG_EMPTY_PROJECTION`: returns [] -> passes Dafny P0, REJECTED by Worker shadowGate!
 *   - `GEN1_SKIP_OVERSIZED` (`P1:work-conserving`): skips oversized chunks, recovers Turn 1 on Workload 1,
 *     yet still drops Turn 1 when two medium tool pairs crowd out budget on Workload 2.
 *   - `GEN2_USER_FIRST_NEWEST` (`P2:work-conserving+user-preserving`): reserves budget for user messages
 *     and packs newest fitting non-user chunks while preserving chronological order & tool-call pairing.
 *   - `GEN2B_USER_FIRST_OLDEST` (same `P2`, distinct impl): proves implementation malleability remains open
 *     under a ratcheted specification while exposing residual latitude on non-user recency.
 */

import { ROOT_SPEC, type ProjectorCandidate, type ProjectorSpec } from "../src/ratchet_gate.ts";

// =========================================================================
// Specifications: P0 (Root) -> P1 (Work-Conserving) -> P2 (+ User-Preserving)
// =========================================================================

export const SPEC_P0: ProjectorSpec = ROOT_SPEC;

export const SPEC_P1_WORK_CONSERVING: ProjectorSpec = {
  specName: "P1:work-conserving",
  specDfy: `
  predicate ContainsIdx(xs: seq<int>, target: int)
  {
    exists k :: 0 <= k < |xs| && xs[k] == target
  }

  // Every atomic chunk (single event or paired tool_call+tool_result) in \`vis\`
  // that was omitted from \`out\` must exceed the remaining unused budget \`leftover\`.
  predicate NoFittingChunkSkipped(
    vis: seq<int>, kinds: seq<int>, tokens: seq<int>, out: seq<int>, leftover: int
  )
    requires |kinds| == |tokens|
    requires RootObligation.ValidIndices(|kinds|, vis)
    decreases |vis|
  {
    if |vis| == 0 then true
    else if kinds[vis[0]] == RootObligation.KIND_TOOL_CALL && |vis| >= 2 then
      var cost := tokens[vis[0]] + tokens[vis[1]];
      (ContainsIdx(out, vis[0]) || cost > leftover) &&
      NoFittingChunkSkipped(vis[2..], kinds, tokens, out, leftover)
    else
      (ContainsIdx(out, vis[0]) || tokens[vis[0]] > leftover) &&
      NoFittingChunkSkipped(vis[1..], kinds, tokens, out, leftover)
  }

  predicate Pointwise(kinds: seq<int>, tokens: seq<int>, callIds: seq<int>, budget: int, out: seq<int>)
    requires RootObligation.ValidLog(kinds, tokens, callIds) && budget >= 0
  {
    RootObligation.Pointwise(kinds, tokens, callIds, budget, out) &&
    NoFittingChunkSkipped(
      RootObligation.PostCompactionVisible(kinds),
      kinds, tokens, out,
      budget - RootObligation.SumSelectedTokens(tokens, out)
    )
  }
`,
};

export const SPEC_P2_USER_PRESERVING: ProjectorSpec = {
  specName: "P2:work-conserving+user-preserving",
  specDfy: `
  predicate ContainsIdx(xs: seq<int>, target: int)
  {
    exists k :: 0 <= k < |xs| && xs[k] == target
  }

  predicate NoFittingChunkSkipped(
    vis: seq<int>, kinds: seq<int>, tokens: seq<int>, out: seq<int>, leftover: int
  )
    requires |kinds| == |tokens|
    requires RootObligation.ValidIndices(|kinds|, vis)
    decreases |vis|
  {
    if |vis| == 0 then true
    else if kinds[vis[0]] == RootObligation.KIND_TOOL_CALL && |vis| >= 2 then
      var cost := tokens[vis[0]] + tokens[vis[1]];
      (ContainsIdx(out, vis[0]) || cost > leftover) &&
      NoFittingChunkSkipped(vis[2..], kinds, tokens, out, leftover)
    else
      (ContainsIdx(out, vis[0]) || tokens[vis[0]] > leftover) &&
      NoFittingChunkSkipped(vis[1..], kinds, tokens, out, leftover)
  }

  function SumUserTokens(vis: seq<int>, kinds: seq<int>, tokens: seq<int>): int
    requires |kinds| == |tokens|
    requires RootObligation.ValidIndices(|kinds|, vis)
    decreases |vis|
  {
    if |vis| == 0 then 0
    else
      (if kinds[vis[0]] == RootObligation.KIND_USER then tokens[vis[0]] else 0) +
      SumUserTokens(vis[1..], kinds, tokens)
  }

  predicate AllUsersIncluded(vis: seq<int>, kinds: seq<int>, out: seq<int>)
    requires RootObligation.ValidIndices(|kinds|, vis)
    decreases |vis|
  {
    if |vis| == 0 then true
    else
      (kinds[vis[0]] == RootObligation.KIND_USER ==> ContainsIdx(out, vis[0])) &&
      AllUsersIncluded(vis[1..], kinds, out)
  }

  predicate Pointwise(kinds: seq<int>, tokens: seq<int>, callIds: seq<int>, budget: int, out: seq<int>)
    requires RootObligation.ValidLog(kinds, tokens, callIds) && budget >= 0
  {
    var vis := RootObligation.PostCompactionVisible(kinds);
    RootObligation.Pointwise(kinds, tokens, callIds, budget, out) &&
    NoFittingChunkSkipped(
      vis, kinds, tokens, out,
      budget - RootObligation.SumSelectedTokens(tokens, out)
    ) &&
    (SumUserTokens(vis, kinds, tokens) <= budget ==> AllUsersIncluded(vis, kinds, out))
  }
`,
};

// Shared pure TS header helpers (common log-scanning primitives)
const SHARED_TS_HEADER = `//@ backend dafny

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
`;

// Shared Dafny base lemmas linking the pure TS log helpers to RootObligation
const SHARED_BASE_PROOF = `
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
  if i < |kinds| {
    Lemma_VisibleFromEq(kinds, i + 1);
  }
}

lemma Lemma_VisibleFromSorted(kinds: seq<int>, i: int)
  requires 0 <= i <= |kinds|
  ensures RootObligation.StrictlyIncreasing(RootObligation.VisibleIndicesRec(kinds, i))
  decreases |kinds| - i
{
  if i < |kinds| {
    Lemma_VisibleFromSorted(kinds, i + 1);
  }
}

lemma Lemma_SumIdxEq(tokens: seq<int>, idxs: seq<int>)
  requires RootObligation.ValidIndices(|tokens|, idxs)
  ensures sumIdxTokens(tokens, idxs) == RootObligation.SumSelectedTokens(tokens, idxs)
  decreases |idxs|
{
  if |idxs| > 0 {
    Lemma_SumIdxEq(tokens, idxs[1..]);
  }
}

lemma Lemma_SumSelectedNonNeg(tokens: seq<int>, idxs: seq<int>)
  requires RootObligation.ValidIndices(|tokens|, idxs)
  requires forall i :: 0 <= i < |tokens| ==> tokens[i] >= 0
  ensures RootObligation.SumSelectedTokens(tokens, idxs) >= 0
  decreases |idxs|
{
  if |idxs| > 0 {
    Lemma_SumSelectedNonNeg(tokens, idxs[1..]);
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
      if k == 0 {
        assert sup[0] == sub[0];
      } else {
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
      forall j | 1 <= j < |sub|
        ensures sub[0] < sub[j]
      {
        Lemma_SubseqMem(sub[1..], sup[1..], j - 1);
        var m :| 0 <= m < |sup[1..]| && sup[1..][m] == sub[j];
        assert sup[0] < sup[m + 1];
      }
    } else {
      Lemma_SubseqPreservesIncreasing(sub, sup[1..]);
    }
  }
}

lemma Lemma_SubseqTail(sub: seq<int>, sup: seq<int>)
  requires |sub| > 0 && IsSubseqOf(sub, sup)
  ensures IsSubseqOf(sub[1..], sup)
  decreases |sup|, 0
{
  if |sup| > 0 {
    if sub[0] == sup[0] {
      Lemma_SubseqCons(sub[1..], sup[1..], sup[0]);
    } else {
      Lemma_SubseqTail(sub, sup[1..]);
      Lemma_SubseqCons(sub[1..], sup[1..], sup[0]);
    }
  }
}

lemma Lemma_SubseqCons(sub: seq<int>, sup: seq<int>, x: int)
  requires IsSubseqOf(sub, sup)
  ensures IsSubseqOf(sub, [x] + sup)
  decreases |sup|, 1
{
  assert ([x] + sup)[0] == x && ([x] + sup)[1..] == sup;
  if |sub| > 0 && sub[0] == x {
    Lemma_SubseqTail(sub, sup);
  }
}

lemma Lemma_SubseqPreservesBoundsAndVis(sub: seq<int>, sup: seq<int>, kinds: seq<int>, start: int)
  requires 0 <= start
  requires IsSubseqOf(sub, sup)
  requires forall j :: 0 <= j < |sup| ==> start <= sup[j] < |kinds| && RootObligation.IsVisibleKind(kinds[sup[j]])
  ensures RootObligation.ValidIndices(|kinds|, sub)
  ensures forall k :: 0 <= k < |sub| ==> start <= sub[k] < |kinds| && RootObligation.IsVisibleKind(kinds[sub[k]])
{
  forall k | 0 <= k < |sub|
    ensures start <= sub[k] < |kinds| && RootObligation.IsVisibleKind(kinds[sub[k]])
  {
    Lemma_SubseqMem(sub, sup, k);
  }
}
`;

// =========================================================================
// 1. Gen 0: Contiguous Recency Suffix (satisfies P0; fails P1 on bulky tools)
// =========================================================================

const GEN0_TS = `${SHARED_TS_HEADER}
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
    if (cost <= budget - used) {
      return [i0, i1].concat(tailSel);
    }
    return tailSel;
  }
  const tail = vis.slice(1);
  const tailSel = selectRecencySuffix(tail, kinds, tokens, budget);
  if (tailSel.length < tail.length) return tailSel;
  const used = sumIdxTokens(tokens, tailSel);
  if (tokens[i0] <= budget - used) {
    return [i0].concat(tailSel);
  }
  return tailSel;
}

export function selectContext(input: ContextInput): number[] {
  //@ verify
  const start = lastCompactionIdx(input.kinds);
  const vis = visibleFrom(input.kinds, start);
  return selectRecencySuffix(vis, input.kinds, input.tokens, input.budget);
}
`;

const GEN0_PROOF = `${SHARED_BASE_PROOF}
lemma Lemma_RecencySuffixSound(
  vis: seq<int>, kinds: seq<int>, tokens: seq<int>, callIds: seq<int>, budget: int
)
  requires RootObligation.ValidLog(kinds, tokens, callIds) && budget >= 0
  requires RootObligation.ValidIndices(|kinds|, vis)
  requires RootObligation.AreSelectedToolCallsPaired(kinds, callIds, vis)
  ensures var out := selectRecencySuffix(vis, kinds, tokens, budget);
    IsSubseqOf(out, vis) &&
    RootObligation.ValidIndices(|kinds|, out) &&
    RootObligation.SumSelectedTokens(tokens, out) <= budget &&
    RootObligation.AreSelectedToolCallsPaired(kinds, callIds, out)
  decreases |vis|
{
  if |vis| == 0 {
  } else {
    var i0 := vis[0];
    if kinds[i0] == 4 && |vis| >= 2 {
      var i1 := vis[1];
      var tail := vis[2..];
      Lemma_RecencySuffixSound(tail, kinds, tokens, callIds, budget);
      var tailSel := selectRecencySuffix(tail, kinds, tokens, budget);
      Lemma_SumIdxEq(tokens, tailSel);
      var cost := tokens[i0] + tokens[i1];
      var used := sumIdxTokens(tokens, tailSel);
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
        var out := [i0] + tailSel;
        assert out[0] == i0 && out[1..] == tailSel;
      } else {
        assert vis == [i0] + tail;
        Lemma_SubseqCons(tailSel, tail, i0);
      }
    }
  }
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
  Lemma_RecencySuffixSound(vis, kinds, tokens, callIds, budget);
  var out := selectRecencySuffix(vis, kinds, tokens, budget);
  Lemma_SubseqPreservesIncreasing(out, vis);
  Lemma_SubseqPreservesBoundsAndVis(out, vis, kinds, start);
}
`;

export const GEN0_RECENCY_SUFFIX: ProjectorCandidate = {
  id: "projector-recency-suffix",
  spec: SPEC_P0,
  sourceTs: GEN0_TS,
  proofDfy: GEN0_PROOF,
};

// =========================================================================
// 2. Negative Controls (blocked by Dafny Gate 1 or Worker Gate 2!)
// =========================================================================

// Drops oversized tool_result individually, leaving an orphan tool_call -> fails P0 AreSelectedToolCallsPaired!
export const NEG_BROKEN_PAIR_DROP: ProjectorCandidate = {
  id: "neg-broken-pair-drop",
  spec: SPEC_P0,
  sourceTs: `${SHARED_TS_HEADER}
export function selectNaiveEvents(vis: number[], tokens: number[], budget: number): number[] {
  //@ verify
  //@ decreases vis.length
  if (vis.length === 0) return [];
  const i0 = vis[0];
  if (i0 < 0 || i0 >= tokens.length) return [];
  const tailSel = selectNaiveEvents(vis.slice(1), tokens, budget);
  const used = sumIdxTokens(tokens, tailSel);
  if (tokens[i0] <= budget - used) return [i0].concat(tailSel);
  return tailSel;
}

export function selectContext(input: ContextInput): number[] {
  //@ verify
  const start = lastCompactionIdx(input.kinds);
  const vis = visibleFrom(input.kinds, start);
  return selectNaiveEvents(vis, input.tokens, input.budget);
}
`,
  proofDfy: `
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
{}
`,
};

// Reorders user events to the front ahead of earlier non-user events -> fails P0 StrictlyIncreasing!
export const NEG_REORDERED_USERS_FIRST: ProjectorCandidate = {
  id: "neg-reordered-users-first",
  spec: SPEC_P0,
  sourceTs: `${SHARED_TS_HEADER}
export function filterKind(vis: number[], kinds: number[], wantUser: boolean): number[] {
  //@ verify
  //@ decreases vis.length
  if (vis.length === 0) return [];
  const i0 = vis[0];
  const isU = i0 >= 0 && i0 < kinds.length && kinds[i0] === 1;
  const rest = filterKind(vis.slice(1), kinds, wantUser);
  return isU === wantUser ? [i0].concat(rest) : rest;
}

export function selectContext(input: ContextInput): number[] {
  //@ verify
  const start = lastCompactionIdx(input.kinds);
  const vis = visibleFrom(input.kinds, start);
  const users = filterKind(vis, input.kinds, true);
  const others = filterKind(vis, input.kinds, false);
  return users.concat(others);
}
`,
  proofDfy: `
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
{}
`,
};

// Trivial empty projection: passes Dafny P0 (vacuously safe!), caught by Worker shadowGate!
export const NEG_EMPTY_PROJECTION: ProjectorCandidate = {
  id: "neg-empty-projection",
  spec: SPEC_P0,
  sourceTs: `${SHARED_TS_HEADER}
export function selectContext(input: ContextInput): number[] {
  //@ verify
  return [];
}
`,
  proofDfy: `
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
{}
`,
};

// =========================================================================
// 3. Gen 1 (Ratchet P0 -> P1): Skip Oversized Atomic Chunks (Work-Conserving)
// =========================================================================

const GEN1_TS = `${SHARED_TS_HEADER}
export function selectSkipNewest(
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
    const tailSel = selectSkipNewest(vis.slice(2), kinds, tokens, budget);
    const cost = tokens[i0] + tokens[i1];
    const used = sumIdxTokens(tokens, tailSel);
    if (cost <= budget - used) {
      return [i0, i1].concat(tailSel);
    }
    return tailSel;
  }
  const tailSel = selectSkipNewest(vis.slice(1), kinds, tokens, budget);
  const used = sumIdxTokens(tokens, tailSel);
  if (tokens[i0] <= budget - used) {
    return [i0].concat(tailSel);
  }
  return tailSel;
}

export function selectContext(input: ContextInput): number[] {
  //@ verify
  const start = lastCompactionIdx(input.kinds);
  const vis = visibleFrom(input.kinds, start);
  return selectSkipNewest(vis, input.kinds, input.tokens, input.budget);
}
`;

const GEN1_PROOF = `${SHARED_BASE_PROOF}
lemma Lemma_NoFittingChunkMono(
  vis: seq<int>, kinds: seq<int>, tokens: seq<int>,
  out1: seq<int>, out2: seq<int>, left1: int, left2: int
)
  requires |kinds| == |tokens|
  requires RootObligation.ValidIndices(|kinds|, vis)
  requires NextSpec.NoFittingChunkSkipped(vis, kinds, tokens, out1, left1)
  requires left2 <= left1
  requires forall x :: NextSpec.ContainsIdx(out1, x) ==> NextSpec.ContainsIdx(out2, x)
  ensures NextSpec.NoFittingChunkSkipped(vis, kinds, tokens, out2, left2)
  decreases |vis|
{
  if |vis| > 0 {
    if kinds[vis[0]] == 4 && |vis| >= 2 {
      Lemma_NoFittingChunkMono(vis[2..], kinds, tokens, out1, out2, left1, left2);
    } else {
      Lemma_NoFittingChunkMono(vis[1..], kinds, tokens, out1, out2, left1, left2);
    }
  }
}

lemma Lemma_SkipNewestSound(
  vis: seq<int>, kinds: seq<int>, tokens: seq<int>, callIds: seq<int>, budget: int
)
  requires RootObligation.ValidLog(kinds, tokens, callIds) && budget >= 0
  requires RootObligation.ValidIndices(|kinds|, vis)
  requires RootObligation.AreSelectedToolCallsPaired(kinds, callIds, vis)
  ensures var out := selectSkipNewest(vis, kinds, tokens, budget);
    IsSubseqOf(out, vis) &&
    RootObligation.ValidIndices(|kinds|, out) &&
    RootObligation.SumSelectedTokens(tokens, out) <= budget &&
    RootObligation.AreSelectedToolCallsPaired(kinds, callIds, out) &&
    NextSpec.NoFittingChunkSkipped(vis, kinds, tokens, out, budget - RootObligation.SumSelectedTokens(tokens, out))
  decreases |vis|
{
  if |vis| == 0 {
  } else {
    var i0 := vis[0];
    if kinds[i0] == 4 && |vis| >= 2 {
      var i1 := vis[1];
      var tail := vis[2..];
      Lemma_SkipNewestSound(tail, kinds, tokens, callIds, budget);
      var tailSel := selectSkipNewest(tail, kinds, tokens, budget);
      Lemma_SumIdxEq(tokens, tailSel);
      var cost := tokens[i0] + tokens[i1];
      var used := sumIdxTokens(tokens, tailSel);
      if cost <= budget - used {
        var out := [i0, i1] + tailSel;
        assert out[0] == i0 && out[1] == i1 && out[2..] == tailSel;
        assert ([i0, i1] + tailSel)[1..] == [i1] + tailSel;
        assert ([i1] + tailSel)[1..] == tailSel;
        assert NextSpec.ContainsIdx(out, i0) by { assert out[0] == i0; }
        forall x | NextSpec.ContainsIdx(tailSel, x)
          ensures NextSpec.ContainsIdx(out, x)
        {
          var k :| 0 <= k < |tailSel| && tailSel[k] == x;
          assert out[k + 2] == x;
        }
        Lemma_NoFittingChunkMono(tail, kinds, tokens, tailSel, out, budget - used, budget - (used + cost));
      } else {
        assert vis == [i0] + ([i1] + tail);
        Lemma_SubseqCons(tailSel, tail, i1);
        Lemma_SubseqCons(tailSel, [i1] + tail, i0);
      }
    } else {
      var tail := vis[1..];
      Lemma_SkipNewestSound(tail, kinds, tokens, callIds, budget);
      var tailSel := selectSkipNewest(tail, kinds, tokens, budget);
      Lemma_SumIdxEq(tokens, tailSel);
      var used := sumIdxTokens(tokens, tailSel);
      if tokens[i0] <= budget - used {
        var out := [i0] + tailSel;
        assert out[0] == i0 && out[1..] == tailSel;
        assert NextSpec.ContainsIdx(out, i0) by { assert out[0] == i0; }
        forall x | NextSpec.ContainsIdx(tailSel, x)
          ensures NextSpec.ContainsIdx(out, x)
        {
          var k :| 0 <= k < |tailSel| && tailSel[k] == x;
          assert out[k + 1] == x;
        }
        Lemma_NoFittingChunkMono(tail, kinds, tokens, tailSel, out, budget - used, budget - (used + tokens[i0]));
      } else {
        assert vis == [i0] + tail;
        Lemma_SubseqCons(tailSel, tail, i0);
      }
    }
  }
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
  Lemma_SkipNewestSound(vis, kinds, tokens, callIds, budget);
  var out := selectSkipNewest(vis, kinds, tokens, budget);
  Lemma_SubseqPreservesIncreasing(out, vis);
  Lemma_SubseqPreservesBoundsAndVis(out, vis, kinds, start);
}
`;

export const GEN1_SKIP_OVERSIZED: ProjectorCandidate = {
  id: "projector-skip-oversized",
  spec: SPEC_P1_WORK_CONSERVING,
  sourceTs: GEN1_TS,
  proofDfy: GEN1_PROOF,
};

// =========================================================================
// 4. Gen 2 (Ratchet P1 -> P2): User-Preserving + Newest Non-User Chunks
// =========================================================================

const GEN2_TS = `${SHARED_TS_HEADER}
export function sumUserVis(vis: number[], kinds: number[], tokens: number[]): number {
  //@ verify
  //@ decreases vis.length
  if (vis.length === 0) return 0;
  const i0 = vis[0];
  const t = i0 >= 0 && i0 < kinds.length && i0 < tokens.length && kinds[i0] === 1 ? tokens[i0] : 0;
  return t + sumUserVis(vis.slice(1), kinds, tokens);
}

export function sumNonUserIdx(kinds: number[], tokens: number[], idxs: number[]): number {
  //@ verify
  //@ decreases idxs.length
  if (idxs.length === 0) return 0;
  const i0 = idxs[0];
  const t = i0 >= 0 && i0 < kinds.length && i0 < tokens.length && kinds[i0] !== 1 ? tokens[i0] : 0;
  return t + sumNonUserIdx(kinds, tokens, idxs.slice(1));
}

export function selectSkipNewest(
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
    const tailSel = selectSkipNewest(vis.slice(2), kinds, tokens, budget);
    const cost = tokens[i0] + tokens[i1];
    const used = sumIdxTokens(tokens, tailSel);
    if (cost <= budget - used) return [i0, i1].concat(tailSel);
    return tailSel;
  }
  const tailSel = selectSkipNewest(vis.slice(1), kinds, tokens, budget);
  const used = sumIdxTokens(tokens, tailSel);
  if (tokens[i0] <= budget - used) return [i0].concat(tailSel);
  return tailSel;
}

export function selectUserReservedNewest(
  vis: number[],
  kinds: number[],
  tokens: number[],
  spare: number,
): number[] {
  //@ verify
  //@ decreases vis.length
  if (vis.length === 0) return [];
  const i0 = vis[0];
  if (i0 < 0 || i0 >= kinds.length || i0 >= tokens.length) return [];
  if (kinds[i0] === 1) {
    return [i0].concat(selectUserReservedNewest(vis.slice(1), kinds, tokens, spare));
  }
  if (kinds[i0] === 4 && vis.length >= 2) {
    const i1 = vis[1];
    if (i1 < 0 || i1 >= kinds.length || i1 >= tokens.length) return [];
    const tailSel = selectUserReservedNewest(vis.slice(2), kinds, tokens, spare);
    const cost = tokens[i0] + tokens[i1];
    const nonUserUsed = sumNonUserIdx(kinds, tokens, tailSel);
    if (cost <= spare - nonUserUsed) return [i0, i1].concat(tailSel);
    return tailSel;
  }
  const tailSel = selectUserReservedNewest(vis.slice(1), kinds, tokens, spare);
  const nonUserUsed = sumNonUserIdx(kinds, tokens, tailSel);
  if (tokens[i0] <= spare - nonUserUsed) return [i0].concat(tailSel);
  return tailSel;
}

export function selectContext(input: ContextInput): number[] {
  //@ verify
  const start = lastCompactionIdx(input.kinds);
  const vis = visibleFrom(input.kinds, start);
  const userTok = sumUserVis(vis, input.kinds, input.tokens);
  if (userTok <= input.budget) {
    return selectUserReservedNewest(vis, input.kinds, input.tokens, input.budget - userTok);
  }
  return selectSkipNewest(vis, input.kinds, input.tokens, input.budget);
}
`;

const GEN2_PROOF = `${SHARED_BASE_PROOF}
lemma Lemma_NoFittingChunkMono(
  vis: seq<int>, kinds: seq<int>, tokens: seq<int>,
  out1: seq<int>, out2: seq<int>, left1: int, left2: int
)
  requires |kinds| == |tokens|
  requires RootObligation.ValidIndices(|kinds|, vis)
  requires NextSpec.NoFittingChunkSkipped(vis, kinds, tokens, out1, left1)
  requires left2 <= left1
  requires forall x :: NextSpec.ContainsIdx(out1, x) ==> NextSpec.ContainsIdx(out2, x)
  ensures NextSpec.NoFittingChunkSkipped(vis, kinds, tokens, out2, left2)
  decreases |vis|
{
  if |vis| > 0 {
    if kinds[vis[0]] == 4 && |vis| >= 2 {
      Lemma_NoFittingChunkMono(vis[2..], kinds, tokens, out1, out2, left1, left2);
    } else {
      Lemma_NoFittingChunkMono(vis[1..], kinds, tokens, out1, out2, left1, left2);
    }
  }
}

lemma Lemma_AllUsersMono(vis: seq<int>, kinds: seq<int>, out1: seq<int>, out2: seq<int>)
  requires RootObligation.ValidIndices(|kinds|, vis)
  requires NextSpec.AllUsersIncluded(vis, kinds, out1)
  requires forall x :: NextSpec.ContainsIdx(out1, x) ==> NextSpec.ContainsIdx(out2, x)
  ensures NextSpec.AllUsersIncluded(vis, kinds, out2)
  decreases |vis|
{
  if |vis| > 0 {
    Lemma_AllUsersMono(vis[1..], kinds, out1, out2);
  }
}

lemma Lemma_SumUserVisEq(vis: seq<int>, kinds: seq<int>, tokens: seq<int>)
  requires |kinds| == |tokens| && RootObligation.ValidIndices(|kinds|, vis)
  ensures sumUserVis(vis, kinds, tokens) == NextSpec.SumUserTokens(vis, kinds, tokens)
  decreases |vis|
{
  if |vis| > 0 {
    Lemma_SumUserVisEq(vis[1..], kinds, tokens);
  }
}

lemma Lemma_SkipNewestSound(
  vis: seq<int>, kinds: seq<int>, tokens: seq<int>, callIds: seq<int>, budget: int
)
  requires RootObligation.ValidLog(kinds, tokens, callIds) && budget >= 0
  requires RootObligation.ValidIndices(|kinds|, vis)
  requires RootObligation.AreSelectedToolCallsPaired(kinds, callIds, vis)
  ensures var out := selectSkipNewest(vis, kinds, tokens, budget);
    IsSubseqOf(out, vis) &&
    RootObligation.ValidIndices(|kinds|, out) &&
    RootObligation.SumSelectedTokens(tokens, out) <= budget &&
    RootObligation.AreSelectedToolCallsPaired(kinds, callIds, out) &&
    NextSpec.NoFittingChunkSkipped(vis, kinds, tokens, out, budget - RootObligation.SumSelectedTokens(tokens, out))
  decreases |vis|
{
  if |vis| == 0 {
  } else {
    var i0 := vis[0];
    if kinds[i0] == 4 && |vis| >= 2 {
      var i1 := vis[1];
      var tail := vis[2..];
      Lemma_SkipNewestSound(tail, kinds, tokens, callIds, budget);
      var tailSel := selectSkipNewest(tail, kinds, tokens, budget);
      Lemma_SumIdxEq(tokens, tailSel);
      var cost := tokens[i0] + tokens[i1];
      var used := sumIdxTokens(tokens, tailSel);
      if cost <= budget - used {
        var out := [i0, i1] + tailSel;
        assert out[0] == i0 && out[1] == i1 && out[2..] == tailSel;
        assert ([i0, i1] + tailSel)[1..] == [i1] + tailSel;
        assert ([i1] + tailSel)[1..] == tailSel;
        assert NextSpec.ContainsIdx(out, i0) by { assert out[0] == i0; }
        forall x | NextSpec.ContainsIdx(tailSel, x) ensures NextSpec.ContainsIdx(out, x) {
          var k :| 0 <= k < |tailSel| && tailSel[k] == x;
          assert out[k + 2] == x;
        }
        Lemma_NoFittingChunkMono(tail, kinds, tokens, tailSel, out, budget - used, budget - (used + cost));
      } else {
        assert vis == [i0] + ([i1] + tail);
        Lemma_SubseqCons(tailSel, tail, i1);
        Lemma_SubseqCons(tailSel, [i1] + tail, i0);
      }
    } else {
      var tail := vis[1..];
      Lemma_SkipNewestSound(tail, kinds, tokens, callIds, budget);
      var tailSel := selectSkipNewest(tail, kinds, tokens, budget);
      Lemma_SumIdxEq(tokens, tailSel);
      var used := sumIdxTokens(tokens, tailSel);
      if tokens[i0] <= budget - used {
        var out := [i0] + tailSel;
        assert out[0] == i0 && out[1..] == tailSel;
        assert NextSpec.ContainsIdx(out, i0) by { assert out[0] == i0; }
        forall x | NextSpec.ContainsIdx(tailSel, x) ensures NextSpec.ContainsIdx(out, x) {
          var k :| 0 <= k < |tailSel| && tailSel[k] == x;
          assert out[k + 1] == x;
        }
        Lemma_NoFittingChunkMono(tail, kinds, tokens, tailSel, out, budget - used, budget - (used + tokens[i0]));
      } else {
        assert vis == [i0] + tail;
        Lemma_SubseqCons(tailSel, tail, i0);
      }
    }
  }
}

lemma Lemma_UserReservedSound(
  vis: seq<int>, kinds: seq<int>, tokens: seq<int>, callIds: seq<int>, spare: int
)
  requires RootObligation.ValidLog(kinds, tokens, callIds) && spare >= 0
  requires RootObligation.ValidIndices(|kinds|, vis)
  requires RootObligation.AreSelectedToolCallsPaired(kinds, callIds, vis)
  ensures var out := selectUserReservedNewest(vis, kinds, tokens, spare);
    var userTok := NextSpec.SumUserTokens(vis, kinds, tokens);
    IsSubseqOf(out, vis) &&
    RootObligation.ValidIndices(|kinds|, out) &&
    RootObligation.AreSelectedToolCallsPaired(kinds, callIds, out) &&
    sumNonUserIdx(kinds, tokens, out) <= spare &&
    RootObligation.SumSelectedTokens(tokens, out) == userTok + sumNonUserIdx(kinds, tokens, out) &&
    NextSpec.AllUsersIncluded(vis, kinds, out) &&
    NextSpec.NoFittingChunkSkipped(vis, kinds, tokens, out, spare - sumNonUserIdx(kinds, tokens, out))
  decreases |vis|
{
  if |vis| == 0 {
  } else {
    var i0 := vis[0];
    if kinds[i0] == 1 {
      var tail := vis[1..];
      Lemma_UserReservedSound(tail, kinds, tokens, callIds, spare);
      var tailSel := selectUserReservedNewest(tail, kinds, tokens, spare);
      var out := [i0] + tailSel;
      assert out[0] == i0 && out[1..] == tailSel;
      assert RootObligation.SumSelectedTokens(tokens, out) == tokens[i0] + RootObligation.SumSelectedTokens(tokens, tailSel);
      assert NextSpec.SumUserTokens(vis, kinds, tokens) == tokens[i0] + NextSpec.SumUserTokens(tail, kinds, tokens);
      assert NextSpec.ContainsIdx(out, i0) by { assert out[0] == i0; }
      forall x | NextSpec.ContainsIdx(tailSel, x) ensures NextSpec.ContainsIdx(out, x) {
        var k :| 0 <= k < |tailSel| && tailSel[k] == x;
        assert out[k + 1] == x;
      }
      Lemma_AllUsersMono(tail, kinds, tailSel, out);
      Lemma_NoFittingChunkMono(tail, kinds, tokens, tailSel, out, spare - sumNonUserIdx(kinds, tokens, tailSel), spare - sumNonUserIdx(kinds, tokens, out));
    } else if kinds[i0] == 4 && |vis| >= 2 {
      var i1 := vis[1];
      var tail := vis[2..];
      assert kinds[i1] == 5;
      Lemma_UserReservedSound(tail, kinds, tokens, callIds, spare);
      var tailSel := selectUserReservedNewest(tail, kinds, tokens, spare);
      var cost := tokens[i0] + tokens[i1];
      var nuUsed := sumNonUserIdx(kinds, tokens, tailSel);
      if cost <= spare - nuUsed {
        var out := [i0, i1] + tailSel;
        assert out[0] == i0 && out[1] == i1 && out[2..] == tailSel;
        assert ([i0, i1] + tailSel)[1..] == [i1] + tailSel;
        assert ([i1] + tailSel)[1..] == tailSel;
        assert NextSpec.ContainsIdx(out, i0) by { assert out[0] == i0; }
        forall x | NextSpec.ContainsIdx(tailSel, x) ensures NextSpec.ContainsIdx(out, x) {
          var k :| 0 <= k < |tailSel| && tailSel[k] == x;
          assert out[k + 2] == x;
        }
        Lemma_AllUsersMono(tail, kinds, tailSel, out);
        Lemma_NoFittingChunkMono(tail, kinds, tokens, tailSel, out, spare - nuUsed, spare - (nuUsed + cost));
      } else {
        assert vis == [i0] + ([i1] + tail);
        Lemma_SubseqCons(tailSel, tail, i1);
        Lemma_SubseqCons(tailSel, [i1] + tail, i0);
      }
    } else {
      var tail := vis[1..];
      Lemma_UserReservedSound(tail, kinds, tokens, callIds, spare);
      var tailSel := selectUserReservedNewest(tail, kinds, tokens, spare);
      var nuUsed := sumNonUserIdx(kinds, tokens, tailSel);
      if tokens[i0] <= spare - nuUsed {
        var out := [i0] + tailSel;
        assert out[0] == i0 && out[1..] == tailSel;
        assert NextSpec.ContainsIdx(out, i0) by { assert out[0] == i0; }
        forall x | NextSpec.ContainsIdx(tailSel, x) ensures NextSpec.ContainsIdx(out, x) {
          var k :| 0 <= k < |tailSel| && tailSel[k] == x;
          assert out[k + 1] == x;
        }
        Lemma_AllUsersMono(tail, kinds, tailSel, out);
        Lemma_NoFittingChunkMono(tail, kinds, tokens, tailSel, out, spare - nuUsed, spare - (nuUsed + tokens[i0]));
      } else {
        assert vis == [i0] + tail;
        Lemma_SubseqCons(tailSel, tail, i0);
      }
    }
  }
}

lemma Lemma_NextNoFitImpliesPrev(
  vis: seq<int>, kinds: seq<int>, tokens: seq<int>, out: seq<int>, leftover: int
)
  requires |kinds| == |tokens| && RootObligation.ValidIndices(|kinds|, vis)
  requires NextSpec.NoFittingChunkSkipped(vis, kinds, tokens, out, leftover)
  ensures PrevSpec.NoFittingChunkSkipped(vis, kinds, tokens, out, leftover)
  decreases |vis|
{
  if |vis| > 0 {
    if kinds[vis[0]] == RootObligation.KIND_TOOL_CALL && |vis| >= 2 {
      Lemma_NextNoFitImpliesPrev(vis[2..], kinds, tokens, out, leftover);
    } else {
      Lemma_NextNoFitImpliesPrev(vis[1..], kinds, tokens, out, leftover);
    }
  }
}

lemma ProveStrengthensPrev(
  kinds: seq<int>, tokens: seq<int>, callIds: seq<int>, budget: int, out: seq<int>
)
  requires RootObligation.ValidLog(kinds, tokens, callIds) && budget >= 0
  requires NextSpec.Pointwise(kinds, tokens, callIds, budget, out)
  ensures PrevSpec.Pointwise(kinds, tokens, callIds, budget, out)
{
  var vis := RootObligation.PostCompactionVisible(kinds);
  Lemma_NextNoFitImpliesPrev(vis, kinds, tokens, out, budget - RootObligation.SumSelectedTokens(tokens, out));
}

lemma ProveSatisfiesNext(kinds: seq<int>, tokens: seq<int>, callIds: seq<int>, budget: int)
  requires RootObligation.ValidLog(kinds, tokens, callIds) && budget >= 0
  ensures NextSpec.Pointwise(kinds, tokens, callIds, budget, selectContext(ContextInput(kinds, tokens, callIds, budget)))
{
  Lemma_LastCompactionEq(kinds);
  var start := RootObligation.LastCompactionIndex(kinds);
  Lemma_VisibleFromEq(kinds, start);
  Lemma_VisibleFromSorted(kinds, start);
  var vis := RootObligation.PostCompactionVisible(kinds);
  Lemma_SumUserVisEq(vis, kinds, tokens);
  var userTok := NextSpec.SumUserTokens(vis, kinds, tokens);
  if userTok <= budget {
    Lemma_UserReservedSound(vis, kinds, tokens, callIds, budget - userTok);
    var out := selectUserReservedNewest(vis, kinds, tokens, budget - userTok);
    Lemma_SubseqPreservesIncreasing(out, vis);
    Lemma_SubseqPreservesBoundsAndVis(out, vis, kinds, start);
  } else {
    Lemma_SkipNewestSound(vis, kinds, tokens, callIds, budget);
    var out := selectSkipNewest(vis, kinds, tokens, budget);
    Lemma_SubseqPreservesIncreasing(out, vis);
    Lemma_SubseqPreservesBoundsAndVis(out, vis, kinds, start);
  }
}
`;

export const GEN2_USER_FIRST_NEWEST: ProjectorCandidate = {
  id: "projector-user-first-newest",
  spec: SPEC_P2_USER_PRESERVING,
  sourceTs: GEN2_TS,
  proofDfy: GEN2_PROOF,
};

// =========================================================================
// 5. Gen 2b (Same P2, alternate impl): User-Preserving + Oldest Non-User Chunks
//    Demonstrates implementation malleability under P2 AND exposes residual
//    specification latitude (fresh vs. stale tool outputs).
// =========================================================================

const GEN2B_TS = `${SHARED_TS_HEADER}
export function sumUserVis(vis: number[], kinds: number[], tokens: number[]): number {
  //@ verify
  //@ decreases vis.length
  if (vis.length === 0) return 0;
  const i0 = vis[0];
  const t = i0 >= 0 && i0 < kinds.length && i0 < tokens.length && kinds[i0] === 1 ? tokens[i0] : 0;
  return t + sumUserVis(vis.slice(1), kinds, tokens);
}

export function selectSkipOldest(
  vis: number[],
  kinds: number[],
  tokens: number[],
  rem: number,
): number[] {
  //@ verify
  //@ decreases vis.length
  if (vis.length === 0) return [];
  const i0 = vis[0];
  if (i0 < 0 || i0 >= kinds.length || i0 >= tokens.length) return [];
  if (kinds[i0] === 4 && vis.length >= 2) {
    const i1 = vis[1];
    if (i1 < 0 || i1 >= kinds.length || i1 >= tokens.length) return [];
    const cost = tokens[i0] + tokens[i1];
    if (cost <= rem) {
      return [i0, i1].concat(selectSkipOldest(vis.slice(2), kinds, tokens, rem - cost));
    }
    return selectSkipOldest(vis.slice(2), kinds, tokens, rem);
  }
  if (tokens[i0] <= rem) {
    return [i0].concat(selectSkipOldest(vis.slice(1), kinds, tokens, rem - tokens[i0]));
  }
  return selectSkipOldest(vis.slice(1), kinds, tokens, rem);
}

export function selectUserReservedOldest(
  vis: number[],
  kinds: number[],
  tokens: number[],
  spareRem: number,
): number[] {
  //@ verify
  //@ decreases vis.length
  if (vis.length === 0) return [];
  const i0 = vis[0];
  if (i0 < 0 || i0 >= kinds.length || i0 >= tokens.length) return [];
  if (kinds[i0] === 1) {
    return [i0].concat(selectUserReservedOldest(vis.slice(1), kinds, tokens, spareRem));
  }
  if (kinds[i0] === 4 && vis.length >= 2) {
    const i1 = vis[1];
    if (i1 < 0 || i1 >= kinds.length || i1 >= tokens.length) return [];
    const cost = tokens[i0] + tokens[i1];
    if (cost <= spareRem) {
      return [i0, i1].concat(selectUserReservedOldest(vis.slice(2), kinds, tokens, spareRem - cost));
    }
    return selectUserReservedOldest(vis.slice(2), kinds, tokens, spareRem);
  }
  if (tokens[i0] <= spareRem) {
    return [i0].concat(selectUserReservedOldest(vis.slice(1), kinds, tokens, spareRem - tokens[i0]));
  }
  return selectUserReservedOldest(vis.slice(1), kinds, tokens, spareRem);
}

export function selectContext(input: ContextInput): number[] {
  //@ verify
  const start = lastCompactionIdx(input.kinds);
  const vis = visibleFrom(input.kinds, start);
  const userTok = sumUserVis(vis, input.kinds, input.tokens);
  if (userTok <= input.budget) {
    return selectUserReservedOldest(vis, input.kinds, input.tokens, input.budget - userTok);
  }
  return selectSkipOldest(vis, input.kinds, input.tokens, input.budget);
}
`;

const GEN2B_PROOF = `${SHARED_BASE_PROOF}
lemma Lemma_NoFittingChunkMono(
  vis: seq<int>, kinds: seq<int>, tokens: seq<int>,
  out1: seq<int>, out2: seq<int>, left1: int, left2: int
)
  requires |kinds| == |tokens|
  requires RootObligation.ValidIndices(|kinds|, vis)
  requires NextSpec.NoFittingChunkSkipped(vis, kinds, tokens, out1, left1)
  requires left2 <= left1
  requires forall x :: NextSpec.ContainsIdx(out1, x) ==> NextSpec.ContainsIdx(out2, x)
  ensures NextSpec.NoFittingChunkSkipped(vis, kinds, tokens, out2, left2)
  decreases |vis|
{
  if |vis| > 0 {
    if kinds[vis[0]] == 4 && |vis| >= 2 {
      Lemma_NoFittingChunkMono(vis[2..], kinds, tokens, out1, out2, left1, left2);
    } else {
      Lemma_NoFittingChunkMono(vis[1..], kinds, tokens, out1, out2, left1, left2);
    }
  }
}

lemma Lemma_AllUsersMono(vis: seq<int>, kinds: seq<int>, out1: seq<int>, out2: seq<int>)
  requires RootObligation.ValidIndices(|kinds|, vis)
  requires NextSpec.AllUsersIncluded(vis, kinds, out1)
  requires forall x :: NextSpec.ContainsIdx(out1, x) ==> NextSpec.ContainsIdx(out2, x)
  ensures NextSpec.AllUsersIncluded(vis, kinds, out2)
  decreases |vis|
{
  if |vis| > 0 {
    Lemma_AllUsersMono(vis[1..], kinds, out1, out2);
  }
}

lemma Lemma_SumUserVisEq(vis: seq<int>, kinds: seq<int>, tokens: seq<int>)
  requires |kinds| == |tokens| && RootObligation.ValidIndices(|kinds|, vis)
  ensures sumUserVis(vis, kinds, tokens) == NextSpec.SumUserTokens(vis, kinds, tokens)
  decreases |vis|
{
  if |vis| > 0 {
    Lemma_SumUserVisEq(vis[1..], kinds, tokens);
  }
}

lemma Lemma_SkipOldestSound(
  vis: seq<int>, kinds: seq<int>, tokens: seq<int>, callIds: seq<int>, rem: int
)
  requires RootObligation.ValidLog(kinds, tokens, callIds) && rem >= 0
  requires RootObligation.ValidIndices(|kinds|, vis)
  requires RootObligation.AreSelectedToolCallsPaired(kinds, callIds, vis)
  ensures var out := selectSkipOldest(vis, kinds, tokens, rem);
    IsSubseqOf(out, vis) &&
    RootObligation.ValidIndices(|kinds|, out) &&
    RootObligation.SumSelectedTokens(tokens, out) <= rem &&
    RootObligation.AreSelectedToolCallsPaired(kinds, callIds, out) &&
    NextSpec.NoFittingChunkSkipped(vis, kinds, tokens, out, rem - RootObligation.SumSelectedTokens(tokens, out))
  decreases |vis|
{
  if |vis| == 0 {
  } else {
    var i0 := vis[0];
    if kinds[i0] == 4 && |vis| >= 2 {
      var i1 := vis[1];
      var tail := vis[2..];
      var cost := tokens[i0] + tokens[i1];
      if cost <= rem {
        Lemma_SkipOldestSound(tail, kinds, tokens, callIds, rem - cost);
        var tailSel := selectSkipOldest(tail, kinds, tokens, rem - cost);
        var out := [i0, i1] + tailSel;
        assert out[0] == i0 && out[1] == i1 && out[2..] == tailSel;
        assert ([i0, i1] + tailSel)[1..] == [i1] + tailSel;
        assert ([i1] + tailSel)[1..] == tailSel;
        assert RootObligation.SumSelectedTokens(tokens, out) == cost + RootObligation.SumSelectedTokens(tokens, tailSel);
        assert NextSpec.ContainsIdx(out, i0) by { assert out[0] == i0; }
        forall x | NextSpec.ContainsIdx(tailSel, x) ensures NextSpec.ContainsIdx(out, x) {
          var k :| 0 <= k < |tailSel| && tailSel[k] == x;
          assert out[k + 2] == x;
        }
        Lemma_NoFittingChunkMono(tail, kinds, tokens, tailSel, out, (rem - cost) - RootObligation.SumSelectedTokens(tokens, tailSel), rem - RootObligation.SumSelectedTokens(tokens, out));
      } else {
        Lemma_SkipOldestSound(tail, kinds, tokens, callIds, rem);
        var tailSel := selectSkipOldest(tail, kinds, tokens, rem);
        Lemma_SumSelectedNonNeg(tokens, tailSel);
        assert vis == [i0] + ([i1] + tail);
        Lemma_SubseqCons(tailSel, tail, i1);
        Lemma_SubseqCons(tailSel, [i1] + tail, i0);
      }
    } else {
      var tail := vis[1..];
      if tokens[i0] <= rem {
        Lemma_SkipOldestSound(tail, kinds, tokens, callIds, rem - tokens[i0]);
        var tailSel := selectSkipOldest(tail, kinds, tokens, rem - tokens[i0]);
        var out := [i0] + tailSel;
        assert out[0] == i0 && out[1..] == tailSel;
        assert NextSpec.ContainsIdx(out, i0) by { assert out[0] == i0; }
        forall x | NextSpec.ContainsIdx(tailSel, x) ensures NextSpec.ContainsIdx(out, x) {
          var k :| 0 <= k < |tailSel| && tailSel[k] == x;
          assert out[k + 1] == x;
        }
        Lemma_NoFittingChunkMono(tail, kinds, tokens, tailSel, out, (rem - tokens[i0]) - RootObligation.SumSelectedTokens(tokens, tailSel), rem - RootObligation.SumSelectedTokens(tokens, out));
      } else {
        Lemma_SkipOldestSound(tail, kinds, tokens, callIds, rem);
        var tailSel := selectSkipOldest(tail, kinds, tokens, rem);
        Lemma_SumSelectedNonNeg(tokens, tailSel);
        assert vis == [i0] + tail;
        Lemma_SubseqCons(tailSel, tail, i0);
      }
    }
  }
}

lemma Lemma_Prepend1Contains(a: int, tail: seq<int>)
  ensures NextSpec.ContainsIdx([a] + tail, a)
  ensures forall x :: NextSpec.ContainsIdx(tail, x) ==> NextSpec.ContainsIdx([a] + tail, x)
{
  var out := [a] + tail;
  assert out[0] == a;
  forall x | NextSpec.ContainsIdx(tail, x) ensures NextSpec.ContainsIdx(out, x) {
    var k :| 0 <= k < |tail| && tail[k] == x;
    assert out[k + 1] == x;
  }
}

lemma Lemma_Prepend2Contains(a: int, b: int, tail: seq<int>)
  ensures NextSpec.ContainsIdx([a, b] + tail, a)
  ensures forall x :: NextSpec.ContainsIdx(tail, x) ==> NextSpec.ContainsIdx([a, b] + tail, x)
{
  var out := [a, b] + tail;
  assert out[0] == a;
  forall x | NextSpec.ContainsIdx(tail, x) ensures NextSpec.ContainsIdx(out, x) {
    var k :| 0 <= k < |tail| && tail[k] == x;
    assert out[k + 2] == x;
  }
}

lemma Lemma_UserReservedOldestBasic(
  vis: seq<int>, kinds: seq<int>, tokens: seq<int>, callIds: seq<int>, spareRem: int
)
  requires RootObligation.ValidLog(kinds, tokens, callIds) && spareRem >= 0
  requires RootObligation.ValidIndices(|kinds|, vis)
  requires RootObligation.AreSelectedToolCallsPaired(kinds, callIds, vis)
  ensures var out := selectUserReservedOldest(vis, kinds, tokens, spareRem);
    var userTok := NextSpec.SumUserTokens(vis, kinds, tokens);
    IsSubseqOf(out, vis) &&
    RootObligation.ValidIndices(|kinds|, out) &&
    RootObligation.AreSelectedToolCallsPaired(kinds, callIds, out) &&
    RootObligation.SumSelectedTokens(tokens, out) <= userTok + spareRem &&
    RootObligation.SumSelectedTokens(tokens, out) >= userTok
  decreases |vis|
{
  if |vis| == 0 {
  } else {
    var i0 := vis[0];
    if kinds[i0] == 1 {
      var tail := vis[1..];
      Lemma_UserReservedOldestBasic(tail, kinds, tokens, callIds, spareRem);
      var tailSel := selectUserReservedOldest(tail, kinds, tokens, spareRem);
      var out := [i0] + tailSel;
      assert out[0] == i0 && out[1..] == tailSel;
      assert RootObligation.SumSelectedTokens(tokens, out) == tokens[i0] + RootObligation.SumSelectedTokens(tokens, tailSel);
      assert NextSpec.SumUserTokens(vis, kinds, tokens) == tokens[i0] + NextSpec.SumUserTokens(tail, kinds, tokens);
    } else if kinds[i0] == 4 && |vis| >= 2 {
      var i1 := vis[1];
      var tail := vis[2..];
      assert kinds[i1] == 5;
      assert vis[1..][0] == i1 && vis[1..][1..] == tail;
      assert NextSpec.SumUserTokens(vis, kinds, tokens) == NextSpec.SumUserTokens(tail, kinds, tokens);
      var cost := tokens[i0] + tokens[i1];
      if cost <= spareRem {
        Lemma_UserReservedOldestBasic(tail, kinds, tokens, callIds, spareRem - cost);
        var tailSel := selectUserReservedOldest(tail, kinds, tokens, spareRem - cost);
        var out := [i0, i1] + tailSel;
        assert out[0] == i0 && out[1] == i1 && out[2..] == tailSel;
        assert ([i0, i1] + tailSel)[1..] == [i1] + tailSel;
        assert ([i1] + tailSel)[1..] == tailSel;
        assert RootObligation.SumSelectedTokens(tokens, out) == cost + RootObligation.SumSelectedTokens(tokens, tailSel);
      } else {
        Lemma_UserReservedOldestBasic(tail, kinds, tokens, callIds, spareRem);
        var tailSel := selectUserReservedOldest(tail, kinds, tokens, spareRem);
        assert vis == [i0] + ([i1] + tail);
        Lemma_SubseqCons(tailSel, tail, i1);
        Lemma_SubseqCons(tailSel, [i1] + tail, i0);
      }
    } else {
      var tail := vis[1..];
      assert NextSpec.SumUserTokens(vis, kinds, tokens) == NextSpec.SumUserTokens(tail, kinds, tokens);
      if tokens[i0] <= spareRem {
        Lemma_UserReservedOldestBasic(tail, kinds, tokens, callIds, spareRem - tokens[i0]);
        var tailSel := selectUserReservedOldest(tail, kinds, tokens, spareRem - tokens[i0]);
        var out := [i0] + tailSel;
        assert out[0] == i0 && out[1..] == tailSel;
        assert RootObligation.SumSelectedTokens(tokens, out) == tokens[i0] + RootObligation.SumSelectedTokens(tokens, tailSel);
      } else {
        Lemma_UserReservedOldestBasic(tail, kinds, tokens, callIds, spareRem);
        var tailSel := selectUserReservedOldest(tail, kinds, tokens, spareRem);
        assert vis == [i0] + tail;
        Lemma_SubseqCons(tailSel, tail, i0);
      }
    }
  }
}

lemma Lemma_UserReservedOldestSound(
  vis: seq<int>, kinds: seq<int>, tokens: seq<int>, callIds: seq<int>, spareRem: int
)
  requires RootObligation.ValidLog(kinds, tokens, callIds) && spareRem >= 0
  requires RootObligation.ValidIndices(|kinds|, vis)
  requires RootObligation.AreSelectedToolCallsPaired(kinds, callIds, vis)
  ensures var out := selectUserReservedOldest(vis, kinds, tokens, spareRem);
    var userTok := NextSpec.SumUserTokens(vis, kinds, tokens);
    IsSubseqOf(out, vis) &&
    RootObligation.ValidIndices(|kinds|, out) &&
    RootObligation.AreSelectedToolCallsPaired(kinds, callIds, out) &&
    RootObligation.SumSelectedTokens(tokens, out) <= userTok + spareRem &&
    RootObligation.SumSelectedTokens(tokens, out) >= userTok &&
    NextSpec.AllUsersIncluded(vis, kinds, out) &&
    NextSpec.NoFittingChunkSkipped(vis, kinds, tokens, out, (userTok + spareRem) - RootObligation.SumSelectedTokens(tokens, out))
  decreases |vis|
{
  Lemma_UserReservedOldestBasic(vis, kinds, tokens, callIds, spareRem);
  if |vis| == 0 {
  } else {
    var i0 := vis[0];
    if kinds[i0] == 1 {
      var tail := vis[1..];
      Lemma_UserReservedOldestSound(tail, kinds, tokens, callIds, spareRem);
      var tailSel := selectUserReservedOldest(tail, kinds, tokens, spareRem);
      var out := [i0] + tailSel;
      assert out[0] == i0 && out[1..] == tailSel;
      assert RootObligation.SumSelectedTokens(tokens, out) == tokens[i0] + RootObligation.SumSelectedTokens(tokens, tailSel);
      assert NextSpec.SumUserTokens(vis, kinds, tokens) == tokens[i0] + NextSpec.SumUserTokens(tail, kinds, tokens);
      Lemma_Prepend1Contains(i0, tailSel);
      Lemma_AllUsersMono(tail, kinds, tailSel, out);
      var remTail := (NextSpec.SumUserTokens(tail, kinds, tokens) + spareRem) - RootObligation.SumSelectedTokens(tokens, tailSel);
      var remOut := (NextSpec.SumUserTokens(vis, kinds, tokens) + spareRem) - RootObligation.SumSelectedTokens(tokens, out);
      assert remOut == remTail;
      Lemma_NoFittingChunkMono(tail, kinds, tokens, tailSel, out, remTail, remOut);
    } else if kinds[i0] == 4 && |vis| >= 2 {
      var i1 := vis[1];
      var tail := vis[2..];
      assert kinds[i1] == 5;
      assert vis[1..][0] == i1 && vis[1..][1..] == tail;
      assert NextSpec.SumUserTokens(vis, kinds, tokens) == NextSpec.SumUserTokens(tail, kinds, tokens);
      var cost := tokens[i0] + tokens[i1];
      if cost <= spareRem {
        Lemma_UserReservedOldestSound(tail, kinds, tokens, callIds, spareRem - cost);
        var tailSel := selectUserReservedOldest(tail, kinds, tokens, spareRem - cost);
        var out := [i0, i1] + tailSel;
        assert out[0] == i0 && out[1] == i1 && out[2..] == tailSel;
        assert ([i0, i1] + tailSel)[1..] == [i1] + tailSel;
        assert ([i1] + tailSel)[1..] == tailSel;
        assert RootObligation.SumSelectedTokens(tokens, out) == cost + RootObligation.SumSelectedTokens(tokens, tailSel);
        Lemma_Prepend2Contains(i0, i1, tailSel);
        Lemma_AllUsersMono(tail, kinds, tailSel, out);
        var remTail := (NextSpec.SumUserTokens(tail, kinds, tokens) + (spareRem - cost)) - RootObligation.SumSelectedTokens(tokens, tailSel);
        var remOut := (NextSpec.SumUserTokens(vis, kinds, tokens) + spareRem) - RootObligation.SumSelectedTokens(tokens, out);
        assert remOut == remTail;
        Lemma_NoFittingChunkMono(tail, kinds, tokens, tailSel, out, remTail, remOut);
      } else {
        Lemma_UserReservedOldestSound(tail, kinds, tokens, callIds, spareRem);
        var tailSel := selectUserReservedOldest(tail, kinds, tokens, spareRem);
        assert (NextSpec.SumUserTokens(vis, kinds, tokens) + spareRem) - RootObligation.SumSelectedTokens(tokens, tailSel) <= spareRem;
      }
    } else {
      var tail := vis[1..];
      assert NextSpec.SumUserTokens(vis, kinds, tokens) == NextSpec.SumUserTokens(tail, kinds, tokens);
      if tokens[i0] <= spareRem {
        Lemma_UserReservedOldestSound(tail, kinds, tokens, callIds, spareRem - tokens[i0]);
        var tailSel := selectUserReservedOldest(tail, kinds, tokens, spareRem - tokens[i0]);
        var out := [i0] + tailSel;
        assert out[0] == i0 && out[1..] == tailSel;
        assert RootObligation.SumSelectedTokens(tokens, out) == tokens[i0] + RootObligation.SumSelectedTokens(tokens, tailSel);
        Lemma_Prepend1Contains(i0, tailSel);
        Lemma_AllUsersMono(tail, kinds, tailSel, out);
        var remTail := (NextSpec.SumUserTokens(tail, kinds, tokens) + (spareRem - tokens[i0])) - RootObligation.SumSelectedTokens(tokens, tailSel);
        var remOut := (NextSpec.SumUserTokens(vis, kinds, tokens) + spareRem) - RootObligation.SumSelectedTokens(tokens, out);
        assert remOut == remTail;
        Lemma_NoFittingChunkMono(tail, kinds, tokens, tailSel, out, remTail, remOut);
      } else {
        Lemma_UserReservedOldestSound(tail, kinds, tokens, callIds, spareRem);
        var tailSel := selectUserReservedOldest(tail, kinds, tokens, spareRem);
        assert (NextSpec.SumUserTokens(vis, kinds, tokens) + spareRem) - RootObligation.SumSelectedTokens(tokens, tailSel) <= spareRem;
      }
    }
  }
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
  Lemma_SumUserVisEq(vis, kinds, tokens);
  var userTok := NextSpec.SumUserTokens(vis, kinds, tokens);
  if userTok <= budget {
    Lemma_UserReservedOldestSound(vis, kinds, tokens, callIds, budget - userTok);
    var out := selectUserReservedOldest(vis, kinds, tokens, budget - userTok);
    Lemma_SubseqPreservesIncreasing(out, vis);
    Lemma_SubseqPreservesBoundsAndVis(out, vis, kinds, start);
  } else {
    Lemma_SkipOldestSound(vis, kinds, tokens, callIds, budget);
    var out := selectSkipOldest(vis, kinds, tokens, budget);
    Lemma_SubseqPreservesIncreasing(out, vis);
    Lemma_SubseqPreservesBoundsAndVis(out, vis, kinds, start);
  }
}
`;

export const GEN2B_USER_FIRST_OLDEST: ProjectorCandidate = {
  id: "projector-user-first-oldest",
  spec: SPEC_P2_USER_PRESERVING,
  sourceTs: GEN2B_TS,
  proofDfy: GEN2B_PROOF,
};
