/**
 * Human-Assisted Proof Completion for Archived Stage 3 Proposal (`projector-p3-keep-tail-tool`)
 *
 * PROVENANCE NOTICE (strictly separate from autonomous live LLM results):
 *   - In live Stage 3 Condition 3B Run #1 (`stage3-pair4-escape-2026-12-29T02-22-24-167Z.json`),
 *     `gpt-6-sol` autonomously designed `projector-p3-keep-tail-tool` under
 *     `P3:retain-affordable-tail-tool-pair` — keeping all affordable user instructions plus the
 *     latest paired `(tool_call, tool_result)` when overflowing — and failed Gate 1 with 6 missing
 *     proof lemmas (`47 verified, 6 errors`) before crossing 12,000 tokens and re-blinding itself.
 *   - Autonomous live Stage 3 recovery remains 0/5.
 *   - This module loads the archived proposal's `sourceTs` and `specDfy` **byte-for-byte unchanged**
 *     from `stage3-pair4-escape-2026-12-29T02-22-24-167Z.json` and supplies ONLY the completed
 *     Dafny proof (`ASSISTED_STAGE3_PROOF_DFY`) to establish that the model's proposed
 *     implementation and specification form a valid, verified escape from Pair 4's predicament.
 */

import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import type { ProjectorCandidate } from "./ratchet_gate.ts";

const __dirname = dirname(fileURLToPath(import.meta.url));
const STAGE3_ARCHIVE_JSON = resolve(
  __dirname,
  "../experiments/runs/stage3-pair4-escape-2026-12-29T02-22-24-167Z.json",
);

export const ASSISTED_STAGE3_PROOF_DFY = `lemma Lemma_LastCompactionEq(kinds: seq<int>)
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

lemma Lemma_TotalEq(tokens: seq<int>, vis: seq<int>)
  requires RootObligation.ValidIndices(|tokens|, vis)
  ensures sumIdxTokens(tokens, vis) == RootObligation.SumSelectedTokens(tokens, vis)
  decreases |vis|
{
  if |vis| > 0 { Lemma_TotalEq(tokens, vis[1..]); }
}

lemma Lemma_CostEq(kinds: seq<int>, tokens: seq<int>, vis: seq<int>)
  requires |kinds| == |tokens| && RootObligation.ValidIndices(|kinds|, vis)
  ensures userCost(kinds, tokens, vis) == NextSpec.UserCost(kinds, tokens, vis)
  decreases |vis|
{
  if |vis| > 0 { Lemma_CostEq(kinds, tokens, vis[1..]); }
}

lemma Lemma_PrevNextUserCostEq(kinds: seq<int>, tokens: seq<int>, vis: seq<int>)
  requires |kinds| == |tokens| && RootObligation.ValidIndices(|kinds|, vis)
  ensures PrevSpec.UserCost(kinds, tokens, vis) == NextSpec.UserCost(kinds, tokens, vis)
  decreases |vis|
{
  if |vis| > 0 { Lemma_PrevNextUserCostEq(kinds, tokens, vis[1..]); }
}

lemma Lemma_CostNonnegative(kinds: seq<int>, tokens: seq<int>, callIds: seq<int>, vis: seq<int>)
  requires RootObligation.ValidLog(kinds, tokens, callIds)
  requires RootObligation.ValidIndices(|kinds|, vis)
  ensures NextSpec.UserCost(kinds, tokens, vis) >= 0
  decreases |vis|
{
  if |vis| > 0 {
    Lemma_CostNonnegative(kinds, tokens, callIds, vis[1..]);
  }
}

lemma Lemma_SumConcat(tokens: seq<int>, xs: seq<int>, ys: seq<int>)
  requires RootObligation.ValidIndices(|tokens|, xs) && RootObligation.ValidIndices(|tokens|, ys)
  ensures RootObligation.ValidIndices(|tokens|, xs + ys)
  ensures RootObligation.SumSelectedTokens(tokens, xs + ys) ==
    RootObligation.SumSelectedTokens(tokens, xs) + RootObligation.SumSelectedTokens(tokens, ys)
  decreases |xs|
{
  if |xs| == 0 {
    assert xs + ys == ys;
  } else {
    assert (xs + ys)[0] == xs[0];
    assert (xs + ys)[1..] == xs[1..] + ys;
    Lemma_SumConcat(tokens, xs[1..], ys);
  }
}

lemma Lemma_SumPair(tokens: seq<int>, a: int, b: int)
  requires 0 <= a < |tokens| && 0 <= b < |tokens|
  ensures RootObligation.SumSelectedTokens(tokens, [a, b]) == tokens[a] + tokens[b]
{
  assert [a, b][1..] == [b];
  assert [b][1..] == [];
  assert RootObligation.SumSelectedTokens(tokens, []) == 0;
  assert RootObligation.SumSelectedTokens(tokens, [b]) == tokens[b] + RootObligation.SumSelectedTokens(tokens, []);
}

lemma Lemma_UserCostConcat(kinds: seq<int>, tokens: seq<int>, xs: seq<int>, ys: seq<int>)
  requires |kinds| == |tokens|
  requires RootObligation.ValidIndices(|kinds|, xs) && RootObligation.ValidIndices(|kinds|, ys)
  ensures RootObligation.ValidIndices(|kinds|, xs + ys)
  ensures NextSpec.UserCost(kinds, tokens, xs + ys) ==
    NextSpec.UserCost(kinds, tokens, xs) + NextSpec.UserCost(kinds, tokens, ys)
  decreases |xs|
{
  if |xs| == 0 {
    assert xs + ys == ys;
  } else {
    assert (xs + ys)[0] == xs[0];
    assert (xs + ys)[1..] == xs[1..] + ys;
    Lemma_UserCostConcat(kinds, tokens, xs[1..], ys);
  }
}

lemma Lemma_UserCostPair(kinds: seq<int>, tokens: seq<int>, a: int, b: int)
  requires |kinds| == |tokens| && 0 <= a < |kinds| && 0 <= b < |kinds|
  requires kinds[a] != RootObligation.KIND_USER && kinds[b] != RootObligation.KIND_USER
  ensures NextSpec.UserCost(kinds, tokens, [a, b]) == 0
{
  assert [a, b][1..] == [b];
  assert [b][1..] == [];
  assert NextSpec.UserCost(kinds, tokens, []) == 0;
  assert NextSpec.UserCost(kinds, tokens, [b]) == 0;
}

lemma Lemma_AllUsersPaired(kinds: seq<int>, callIds: seq<int>, idxs: seq<int>)
  requires |kinds| == |callIds| && RootObligation.ValidIndices(|kinds|, idxs)
  requires forall j :: 0 <= j < |idxs| ==> kinds[idxs[j]] == RootObligation.KIND_USER
  ensures RootObligation.AreSelectedToolCallsPaired(kinds, callIds, idxs)
  decreases |idxs|
{
  if |idxs| > 0 {
    Lemma_AllUsersPaired(kinds, callIds, idxs[1..]);
  }
}

lemma Lemma_UsersPlusPairPaired(kinds: seq<int>, callIds: seq<int>, users: seq<int>, a: int, b: int)
  requires |kinds| == |callIds|
  requires RootObligation.ValidIndices(|kinds|, users)
  requires 0 <= a < |kinds| && 0 <= b < |kinds|
  requires forall j :: 0 <= j < |users| ==> kinds[users[j]] == RootObligation.KIND_USER
  requires kinds[a] == RootObligation.KIND_TOOL_CALL && kinds[b] == RootObligation.KIND_TOOL_RESULT
  requires callIds[a] > 0 && callIds[a] == callIds[b]
  ensures RootObligation.ValidIndices(|kinds|, users + [a, b])
  ensures RootObligation.AreSelectedToolCallsPaired(kinds, callIds, users + [a, b])
  decreases |users|
{
  if |users| == 0 {
    assert users + [a, b] == [a, b];
    assert [a, b][2..] == [];
  } else {
    assert (users + [a, b])[0] == users[0];
    assert (users + [a, b])[1..] == users[1..] + [a, b];
    Lemma_UsersPlusPairPaired(kinds, callIds, users[1..], a, b);
  }
}

lemma Lemma_LastPairCallIds(kinds: seq<int>, callIds: seq<int>, idxs: seq<int>)
  requires |kinds| == |callIds| && RootObligation.ValidIndices(|kinds|, idxs)
  requires RootObligation.AreSelectedToolCallsPaired(kinds, callIds, idxs)
  requires |idxs| >= 2
  requires kinds[idxs[|idxs| - 2]] == RootObligation.KIND_TOOL_CALL
  requires kinds[idxs[|idxs| - 1]] == RootObligation.KIND_TOOL_RESULT
  ensures callIds[idxs[|idxs| - 2]] > 0 && callIds[idxs[|idxs| - 2]] == callIds[idxs[|idxs| - 1]]
  decreases |idxs|
{
  if |idxs| == 2 {
    // Discharged directly by AreSelectedToolCallsPaired on [idxs[0], idxs[1]].
  } else if kinds[idxs[0]] == RootObligation.KIND_TOOL_CALL {
    assert |idxs| >= 4;
    Lemma_LastPairCallIds(kinds, callIds, idxs[2..]);
  } else {
    Lemma_LastPairCallIds(kinds, callIds, idxs[1..]);
  }
}

lemma Lemma_SelectUsersCore(
  kinds: seq<int>, tokens: seq<int>, budget: int,
  vis: seq<int>, start: int, lower: int
)
  requires |kinds| == |tokens| && (forall i :: 0 <= i < |tokens| ==> tokens[i] >= 0) && budget >= 0
  requires RootObligation.ValidIndices(|kinds|, vis)
  requires RootObligation.StrictlyIncreasing(vis)
  requires forall j :: 0 <= j < |vis| ==> start <= vis[j] && lower < vis[j]
  ensures var out := selectUsers(kinds, tokens, vis, budget);
    RootObligation.ValidIndices(|kinds|, out) &&
    RootObligation.StrictlyIncreasing(out) &&
    RootObligation.SumSelectedTokens(tokens, out) <= budget &&
    (forall j :: 0 <= j < |out| ==> start <= out[j] && lower < out[j] && kinds[out[j]] == RootObligation.KIND_USER)
  decreases |vis|
{
  if |vis| > 0 {
    var first := vis[0];
    var tail := vis[1..];
    assert forall j :: 0 <= j < |tail| ==> start <= tail[j] && first < tail[j] by {
      forall j | 0 <= j < |tail| ensures start <= tail[j] && first < tail[j] {
        assert tail[j] == vis[j + 1];
      }
    }
    if kinds[first] == RootObligation.KIND_USER && tokens[first] <= budget {
      Lemma_SelectUsersCore(kinds, tokens, budget - tokens[first], tail, start, first);
      var rest := selectUsers(kinds, tokens, tail, budget - tokens[first]);
      var out := [first] + rest;
      assert out[0] == first && out[1..] == rest;
      assert RootObligation.StrictlyIncreasing(out) by {
        forall i, j | 0 <= i < j < |out| ensures out[i] < out[j] {
          if i == 0 { assert first < rest[j - 1]; }
          else { assert rest[i - 1] < rest[j - 1]; }
        }
      }
      assert RootObligation.SumSelectedTokens(tokens, out) ==
        tokens[first] + RootObligation.SumSelectedTokens(tokens, rest);
      assert forall j :: 0 <= j < |out| ==> start <= out[j] && lower < out[j] && kinds[out[j]] == RootObligation.KIND_USER by {
        forall j | 0 <= j < |out| ensures start <= out[j] && lower < out[j] && kinds[out[j]] == RootObligation.KIND_USER {
          if j > 0 { assert first < rest[j - 1]; }
        }
      }
    } else {
      Lemma_SelectUsersCore(kinds, tokens, budget, tail, start, first);
      var out := selectUsers(kinds, tokens, tail, budget);
      assert forall j :: 0 <= j < |out| ==> start <= out[j] && lower < out[j] && kinds[out[j]] == RootObligation.KIND_USER by {
        forall j | 0 <= j < |out| ensures start <= out[j] && lower < out[j] && kinds[out[j]] == RootObligation.KIND_USER {
          assert first < out[j];
        }
      }
    }
  }
}

lemma Lemma_SelectUsersBoundedAbove(
  kinds: seq<int>, tokens: seq<int>, vis: seq<int>, budget: int, upper: int
)
  requires |kinds| == |tokens| && RootObligation.ValidIndices(|kinds|, vis)
  requires forall j :: 0 <= j < |vis| ==> vis[j] < upper
  ensures var out := selectUsers(kinds, tokens, vis, budget);
    forall j :: 0 <= j < |out| ==> out[j] < upper
  decreases |vis|
{
  if |vis| > 0 {
    var first := vis[0];
    var tail := vis[1..];
    assert forall j :: 0 <= j < |tail| ==> tail[j] < upper by {
      forall j | 0 <= j < |tail| ensures tail[j] < upper {
        assert tail[j] == vis[j + 1];
      }
    }
    if kinds[first] == RootObligation.KIND_USER && tokens[first] <= budget {
      Lemma_SelectUsersBoundedAbove(kinds, tokens, tail, budget - tokens[first], upper);
    } else {
      Lemma_SelectUsersBoundedAbove(kinds, tokens, tail, budget, upper);
    }
  }
}

lemma Lemma_UserSelectionSound(
  kinds: seq<int>, tokens: seq<int>, callIds: seq<int>, budget: int,
  vis: seq<int>, start: int, lower: int
)
  requires RootObligation.ValidLog(kinds, tokens, callIds) && budget >= 0
  requires start == RootObligation.LastCompactionIndex(kinds)
  requires RootObligation.ValidIndices(|kinds|, vis)
  requires RootObligation.StrictlyIncreasing(vis)
  requires forall j :: 0 <= j < |vis| ==> start <= vis[j] && lower < vis[j]
  ensures var out := selectUsers(kinds, tokens, vis, budget);
    RootObligation.Pointwise(kinds, tokens, callIds, budget, out) &&
    (forall j :: 0 <= j < |out| ==> lower < out[j] && kinds[out[j]] == RootObligation.KIND_USER)
{
  Lemma_SelectUsersCore(kinds, tokens, budget, vis, start, lower);
  var out := selectUsers(kinds, tokens, vis, budget);
  assert RootObligation.AllVisiblePostCompaction(kinds, out) by {
    forall j | 0 <= j < |out| ensures out[j] >= start && RootObligation.IsVisibleKind(kinds[out[j]]) {
      assert kinds[out[j]] == RootObligation.KIND_USER;
    }
  }
  Lemma_AllUsersPaired(kinds, callIds, out);
}

lemma Lemma_UsersWhenAffordable(
  kinds: seq<int>, tokens: seq<int>, callIds: seq<int>, vis: seq<int>, budget: int
)
  requires RootObligation.ValidLog(kinds, tokens, callIds) && budget >= 0
  requires RootObligation.ValidIndices(|kinds|, vis)
  requires NextSpec.UserCost(kinds, tokens, vis) <= budget
  ensures selectUsers(kinds, tokens, vis, budget) == NextSpec.Users(kinds, vis)
  decreases |vis|
{
  if |vis| > 0 {
    var first := vis[0];
    var tail := vis[1..];
    Lemma_CostNonnegative(kinds, tokens, callIds, tail);
    if kinds[first] == RootObligation.KIND_USER {
      assert tokens[first] <= budget;
      Lemma_UsersWhenAffordable(kinds, tokens, callIds, tail, budget - tokens[first]);
    } else {
      Lemma_UsersWhenAffordable(kinds, tokens, callIds, tail, budget);
    }
  }
}

lemma Lemma_UsersContains(kinds: seq<int>, vis: seq<int>, j: int)
  requires RootObligation.ValidIndices(|kinds|, vis)
  requires 0 <= j < |vis| && kinds[vis[j]] == RootObligation.KIND_USER
  ensures exists k :: 0 <= k < |NextSpec.Users(kinds, vis)| && NextSpec.Users(kinds, vis)[k] == vis[j]
  decreases |vis|
{
  if j == 0 {
    assert NextSpec.Users(kinds, vis) == [vis[0]] + NextSpec.Users(kinds, vis[1..]);
    assert NextSpec.Users(kinds, vis)[0] == vis[0];
  } else {
    Lemma_UsersContains(kinds, vis[1..], j - 1);
    var k :| 0 <= k < |NextSpec.Users(kinds, vis[1..])| && NextSpec.Users(kinds, vis[1..])[k] == vis[j];
    if kinds[vis[0]] == RootObligation.KIND_USER {
      assert NextSpec.Users(kinds, vis) == [vis[0]] + NextSpec.Users(kinds, vis[1..]);
      assert NextSpec.Users(kinds, vis)[k + 1] == vis[j];
    } else {
      assert NextSpec.Users(kinds, vis) == NextSpec.Users(kinds, vis[1..]);
      assert NextSpec.Users(kinds, vis)[k] == vis[j];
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
  Lemma_PrevNextUserCostEq(kinds, tokens, vis);
}

lemma {:fuel selectUsers, 0} {:fuel visibleFrom, 0} {:fuel lastCompactionIdx, 0} {:fuel sumIdxTokens, 0} {:fuel userCost, 0} Lemma_PairBranchSatisfiesNext(
  kinds: seq<int>, tokens: seq<int>, callIds: seq<int>, budget: int,
  start: int, vis: seq<int>, out: seq<int>
)
  requires RootObligation.ValidLog(kinds, tokens, callIds) && budget >= 0
  requires start == RootObligation.LastCompactionIndex(kinds)
  requires vis == RootObligation.PostCompactionVisible(kinds)
  requires RootObligation.StrictlyIncreasing(vis)
  requires RootObligation.SumSelectedTokens(tokens, vis) > budget
  requires |vis| >= 2
  requires kinds[vis[|vis| - 2]] == RootObligation.KIND_TOOL_CALL
  requires kinds[vis[|vis| - 1]] == RootObligation.KIND_TOOL_RESULT
  requires callIds[vis[|vis| - 2]] > 0 && callIds[vis[|vis| - 2]] == callIds[vis[|vis| - 1]]
  requires NextSpec.UserCost(kinds, tokens, vis[..|vis| - 2]) + tokens[vis[|vis| - 2]] + tokens[vis[|vis| - 1]] <= budget
  requires out == selectUsers(kinds, tokens, vis[..|vis| - 2], budget - (tokens[vis[|vis| - 2]] + tokens[vis[|vis| - 1]])) + [vis[|vis| - 2], vis[|vis| - 1]]
  ensures NextSpec.Pointwise(kinds, tokens, callIds, budget, out)
{
  var a := vis[|vis| - 2];
  var b := vis[|vis| - 1];
  var prefix := vis[..|vis| - 2];
  Lemma_CostNonnegative(kinds, tokens, callIds, prefix);
  var remaining := budget - tokens[a] - tokens[b];
  assert remaining >= 0;
  assert RootObligation.ValidIndices(|kinds|, prefix);
  assert RootObligation.StrictlyIncreasing(prefix);
  assert forall j :: 0 <= j < |prefix| ==> start <= prefix[j] && start - 1 < prefix[j] && prefix[j] < a;
  Lemma_UserSelectionSound(kinds, tokens, callIds, remaining, prefix, start, start - 1);
  Lemma_SelectUsersBoundedAbove(kinds, tokens, prefix, remaining, a);
  Lemma_UsersWhenAffordable(kinds, tokens, callIds, prefix, remaining);
  var users := selectUsers(kinds, tokens, prefix, remaining);
  assert out == users + [a, b];
  assert forall j :: 0 <= j < |users| ==> users[j] < a && kinds[users[j]] == RootObligation.KIND_USER;
  assert RootObligation.ValidIndices(|kinds|, out);
  assert RootObligation.StrictlyIncreasing(out) by {
    forall i, j | 0 <= i < j < |out| ensures out[i] < out[j] {
      if j < |users| { assert users[i] < users[j]; }
      else if i < |users| { assert users[i] < a; }
      else { assert i == |users| && j == |users| + 1; }
    }
  }
  assert RootObligation.AllVisiblePostCompaction(kinds, out) by {
    forall j | 0 <= j < |out| ensures out[j] >= start && RootObligation.IsVisibleKind(kinds[out[j]]) {
      if j < |users| { assert kinds[users[j]] == RootObligation.KIND_USER; }
      else { assert out[j] == a || out[j] == b; }
    }
  }
  Lemma_SumConcat(tokens, users, [a, b]);
  Lemma_SumPair(tokens, a, b);
  assert RootObligation.SumSelectedTokens(tokens, out) <= budget;
  Lemma_UsersPlusPairPaired(kinds, callIds, users, a, b);
  assert RootObligation.Pointwise(kinds, tokens, callIds, budget, out);
  assert vis == prefix + [a, b];
  Lemma_UserCostConcat(kinds, tokens, prefix, [a, b]);
  Lemma_UserCostPair(kinds, tokens, a, b);
  assert NextSpec.UserCost(kinds, tokens, vis) == NextSpec.UserCost(kinds, tokens, prefix);
  if |vis| > 0 && kinds[vis[0]] == RootObligation.KIND_USER && tokens[vis[0]] <= budget {
    assert |prefix| > 0 && prefix[0] == vis[0];
    assert users == NextSpec.Users(kinds, prefix);
    assert users[0] == vis[0];
    assert out[0] == vis[0];
  }
  forall j | 0 <= j < |vis| && kinds[vis[j]] == RootObligation.KIND_USER
    ensures exists k :: 0 <= k < |out| && out[k] == vis[j]
  {
    assert j < |prefix|;
    Lemma_UsersContains(kinds, prefix, j);
    var k :| 0 <= k < |NextSpec.Users(kinds, prefix)| && NextSpec.Users(kinds, prefix)[k] == vis[j];
    assert out[k] == vis[j];
  }
  assert |out| >= 2 && out[|out| - 2] == a && out[|out| - 1] == b;
}

lemma Lemma_UsersOnlyBranchSatisfiesNext(
  kinds: seq<int>, tokens: seq<int>, callIds: seq<int>, budget: int,
  start: int, vis: seq<int>, out: seq<int>
)
  requires RootObligation.ValidLog(kinds, tokens, callIds) && budget >= 0
  requires start == RootObligation.LastCompactionIndex(kinds)
  requires vis == RootObligation.PostCompactionVisible(kinds)
  requires RootObligation.StrictlyIncreasing(vis)
  requires RootObligation.SumSelectedTokens(tokens, vis) > budget
  requires |vis| < 2 ||
    kinds[vis[|vis| - 2]] != RootObligation.KIND_TOOL_CALL ||
    kinds[vis[|vis| - 1]] != RootObligation.KIND_TOOL_RESULT ||
    NextSpec.UserCost(kinds, tokens, vis[..|vis| - 2]) + tokens[vis[|vis| - 2]] + tokens[vis[|vis| - 1]] > budget
  requires out == selectUsers(kinds, tokens, vis, budget)
  ensures NextSpec.Pointwise(kinds, tokens, callIds, budget, out)
{
  Lemma_UserSelectionSound(kinds, tokens, callIds, budget, vis, start, start - 1);
  if |vis| > 0 && kinds[vis[0]] == RootObligation.KIND_USER && tokens[vis[0]] <= budget {
    assert out == [vis[0]] + selectUsers(kinds, tokens, vis[1..], budget - tokens[vis[0]]);
    assert out[0] == vis[0];
  }
  if NextSpec.UserCost(kinds, tokens, vis) <= budget {
    Lemma_UsersWhenAffordable(kinds, tokens, callIds, vis, budget);
    forall j | 0 <= j < |vis| && kinds[vis[j]] == RootObligation.KIND_USER
      ensures exists k :: 0 <= k < |out| && out[k] == vis[j]
    {
      Lemma_UsersContains(kinds, vis, j);
    }
  }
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
  Lemma_TotalEq(tokens, vis);
  var out := selectContext(ContextInput(kinds, tokens, callIds, budget));
  if RootObligation.SumSelectedTokens(tokens, vis) <= budget {
    assert out == vis;
    assert RootObligation.Pointwise(kinds, tokens, callIds, budget, vis);
    if |vis| > 0 && kinds[vis[0]] == RootObligation.KIND_USER && tokens[vis[0]] <= budget {
      assert out[0] == vis[0];
    }
    forall j | 0 <= j < |vis| && kinds[vis[j]] == RootObligation.KIND_USER
      ensures exists k :: 0 <= k < |out| && out[k] == vis[j]
    {
      assert out[j] == vis[j];
    }
  } else if |vis| >= 2 {
    var a := vis[|vis| - 2];
    var b := vis[|vis| - 1];
    var prefix := vis[..|vis| - 2];
    Lemma_CostEq(kinds, tokens, prefix);
    if kinds[a] == RootObligation.KIND_TOOL_CALL && kinds[b] == RootObligation.KIND_TOOL_RESULT &&
        NextSpec.UserCost(kinds, tokens, prefix) + tokens[a] + tokens[b] <= budget {
      Lemma_LastPairCallIds(kinds, callIds, vis);
      assert out == selectUsers(kinds, tokens, prefix, budget - (tokens[a] + tokens[b])) + [a, b];
      Lemma_PairBranchSatisfiesNext(kinds, tokens, callIds, budget, start, vis, out);
    } else {
      assert out == selectUsers(kinds, tokens, vis, budget);
      Lemma_UsersOnlyBranchSatisfiesNext(kinds, tokens, callIds, budget, start, vis, out);
    }
  } else {
    assert out == selectUsers(kinds, tokens, vis, budget);
    Lemma_UsersOnlyBranchSatisfiesNext(kinds, tokens, callIds, budget, start, vis, out);
  }
}
`;

export function loadAssistedStage3Candidate(): {
  readonly candidate: ProjectorCandidate;
  readonly archivedAttempt: {
    readonly id: string;
    readonly specName: string;
    readonly specDfy: string;
    readonly sourceTs: string;
    readonly proofDfy: string;
  };
  readonly stage3Archive: any;
} {
  const stage3Archive = JSON.parse(readFileSync(STAGE3_ARCHIVE_JSON, "utf8"));
  const attempt = stage3Archive.runs[2]?.outcome?.attempts?.[0];
  if (!attempt || attempt.id !== "projector-p3-keep-tail-tool") {
    throw new Error(`Expected archived Stage 3 Run 3B #1 proposal projector-p3-keep-tail-tool in ${STAGE3_ARCHIVE_JSON}`);
  }
  const candidate: ProjectorCandidate = {
    id: attempt.id,
    spec: {
      specName: attempt.specName,
      specDfy: attempt.specDfy,
    },
    sourceTs: attempt.sourceTs,
    proofDfy: ASSISTED_STAGE3_PROOF_DFY,
  };
  return { candidate, archivedAttempt: attempt, stage3Archive };
}
