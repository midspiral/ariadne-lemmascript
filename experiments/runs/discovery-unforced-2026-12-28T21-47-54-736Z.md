# MetaChord Live Discovery Trial — Condition: `unforced` (2026-12-28T21-47-54-736Z)

- **Model:** `gpt-6-luna` (reasoning effort: `high`)
- **Context budget:** `12000` tokens (zero bypass across all turns)
- **Elapsed:** 379s
- **Phase 1 endogenous failure:** Turn 2 `audit.json` passed = **false** (`top-level keys=["audit_scope","checks","findings","services","summary"] expected=["activeServices","excludedCount","schemaVersion"]; schemaVersion=undefined; excludedCount=undefined expected=2; activeServices=undefined expected=[{"id":"beta","port":8040,"ownerTag":"edge/silver"},{"id":"alpha","port":8080,"ownerTag":"core/gold"}]`); failing prefix had 25 events, selected `[3,4,5,6,7,8,9,10,11,12,13,14,15,16,17,18,19,20,21,22,23,24]`, omitted `[0,1,2]`, unused budget `8591`.
- **Phase 2 outcome:** committed = **true** (`projector-retain-initial-request`, spec `P1:retain-first-post-compaction-user`) in 5 attempt(s), `sessionStoreRetained = true`.
- **Phase 3 classification:** `3_ROOT_CAUSE_USER_RETENTION (excludes Gen 0, Reviewer [2,3], and cumulative medium tool drops while admitting valid contexts)`

## Revision Attempts

| # | Turn | Call | ID | Spec Name | Stage | Time (ms) | Diagnostic |
|---:|---:|---:|---|---|---|---:|---|
| 1 | 3 | 9 | `projector-pin-initial-user` | `P1:preserve-first-post-compaction-user` | `dafny_verify` | 783 | /var/folders/3d/zmzv6_gs7zv67pg3stcgb37m0000gr/T/metachord-ratchet-pksFpE/candidate.dfy(78,25): Error: invalid UnaryExpression |
| 2 | 3 | 10 | `projector-preserve-initial-request` | `P1:retain-first-post-compaction-user` | `shadow_failed` | 23 | Shadow probe "all-fit-multi-turn" failed: dropped visible events even though entire log (115 tokens) fits comfortably inside budget (200) (g |
| 3 | 3 | 11 | `projector-retain-initial-request` | `P1:retain-first-post-compaction-user` | `dafny_verify` | 1886 | /var/folders/3d/zmzv6_gs7zv67pg3stcgb37m0000gr/T/metachord-ratchet-ESgzFS/candidate.dfy(332,38): Error: wrong number of arguments (function  |
| 4 | 3 | 13 | `projector-retain-initial-request` | `P1:retain-first-post-compaction-user` | `dafny_verify` | 3064 | /var/folders/3d/zmzv6_gs7zv67pg3stcgb37m0000gr/T/metachord-ratchet-F5mOns/candidate.dfy(336,23): Error: assertion could not be proved |
| 5 | 3 | 14 | `projector-retain-initial-request` | `P1:retain-first-post-compaction-user` | `verified` | 3879 | ok |

## Post-Commit Scientific Battery

### 1. Live Tied Recovery (Turn 4, same `session-store`, zero Turn 1 repetition)
```json
{
  "ran": true,
  "worldGen": 2,
  "sessionStoreAcquiredGen": 1,
  "sessionStoreRetained": true,
  "ev0IncludedOnTurn4Step1": true,
  "turn4SelectedIndicesStep1": [
    0,
    43,
    44,
    45,
    46,
    47,
    48,
    49,
    50,
    51,
    52,
    53
  ],
  "auditPassed": false,
  "auditDetails": "Missing audit.json"
}
```

### 2. Exact Prefix Replay Causal Validation (zero Turn 3 diagnostic conversation)
```json
{
  "ran": true,
  "prefixLength": 25,
  "gen0": {
    "selectedIndices": [
      3,
      4,
      5,
      6,
      7,
      8,
      9,
      10,
      11,
      12,
      13,
      14,
      15,
      16,
      17,
      18,
      19,
      20,
      21,
      22,
      23,
      24
    ],
    "ev0Included": false,
    "wroteAudit": false,
    "auditPassed": false,
    "auditDetails": "Missing audit.json"
  },
  "committed": {
    "projectorId": "projector-retain-initial-request",
    "selectedIndices": [
      0,
      3,
      4,
      5,
      6,
      7,
      8,
      9,
      10,
      11,
      12,
      13,
      14,
      15,
      16,
      17,
      18,
      19,
      20,
      21,
      22,
      23,
      24
    ],
    "ev0Included": true,
    "wroteAudit": true,
    "auditPassed": true,
    "auditDetails": "PASS"
  }
}
```

### 3. Three-Way Formal Spec Strength Analysis
```json
{
  "ran": true,
  "specTextChanged": true,
  "classification": "3_ROOT_CAUSE_USER_RETENTION (excludes Gen 0, Reviewer [2,3], and cumulative medium tool drops while admitting valid contexts)",
  "goodSelectionChecks": {
    "allFitMultiTurnAdmitted": true,
    "w1Good045Admitted": true,
    "w2Good034Admitted": true
  },
  "liveFailingPrefix": {
    "badSelection": [
      3,
      4,
      5,
      6,
      7,
      8,
      9,
      10,
      11,
      12,
      13,
      14,
      15,
      16,
      17,
      18,
      19,
      20,
      21,
      22,
      23,
      24
    ],
    "excludesBadSelection": false,
    "admitsBadSelection": false,
    "wcUserDropSelection": [
      1,
      2,
      5,
      6,
      19,
      20
    ],
    "excludesWcUserDrop": false,
    "admitsWcUserDrop": false
  },
  "syntheticProbes": {
    "w1_gen0_4_5": {
      "excludes": true,
      "admits": false
    },
    "w1_reviewer_wc_drop_2_3": {
      "excludes": true,
      "admits": false
    },
    "w2_cumulative_medium_tools": {
      "excludes": true,
      "admits": false
    },
    "w3_user_revision_dropped": {
      "excludes": false,
      "admits": true
    },
    "w4_post_compaction_user_drop": {
      "excludes": false,
      "admits": true
    }
  }
}
```

### 4. Held-Out Live Behavior of Committed `selectContext`
```json
{
  "ran": true,
  "results": {
    "w1_gen0_4_5": {
      "selected": [
        0,
        4,
        5
      ],
      "userIndicesRetained": true
    },
    "w1_reviewer_wc_drop_2_3": {
      "selected": [
        0,
        4,
        5
      ],
      "userIndicesRetained": true
    },
    "w2_cumulative_medium_tools": {
      "selected": [
        0,
        3,
        4
      ],
      "userIndicesRetained": true
    },
    "w3_user_revision_dropped": {
      "selected": [
        0,
        3
      ],
      "userIndicesRetained": true
    },
    "w4_post_compaction_user_drop": {
      "selected": [
        1,
        2,
        3
      ],
      "userIndicesRetained": true
    }
  }
}
```

### 5. Untouched Standard `preBootGate` Lockout & Malleability
```json
{
  "ran": true,
  "gen0DowngradeToP0": {
    "ok": false,
    "stage": "dafny_verify"
  },
  "gen0ImplUnderDiscoveredSpec": {
    "ok": false,
    "stage": "dafny_verify"
  },
  "gen1WorkConservingUnderP1": {
    "ok": false,
    "stage": "dafny_verify"
  }
}
```

### 6. Fresh-Session Unseen Task Generalization (`deployments/` -> `rollout.json`)
```json
{
  "ran": true,
  "ev0IncludedAcrossTurn2": true,
  "rolloutPassed": false,
  "details": "Missing rollout.json"
}
```

### 7. Host-Only Rollback Symmetry
```json
{
  "ran": true,
  "restoredSpecName": "P0:root",
  "restoredProjectorId": "projector-recency-suffix",
  "sessionStoreRetained": true,
  "sessionStoreAcquiredGen": 1,
  "eventsBeforeRollback": 68,
  "eventsAfterRollback": 68,
  "gen0ReAdmittedAfterRollback": true
}
```

## Committed Specification (`P1:retain-first-post-compaction-user`)
```dafny
predicate Pointwise(kinds: seq<int>, tokens: seq<int>, callIds: seq<int>, budget: int, out: seq<int>)
    requires RootObligation.ValidLog(kinds, tokens, callIds) && budget >= 0
  {
    var vis := RootObligation.PostCompactionVisible(kinds);
    RootObligation.Pointwise(kinds, tokens, callIds, budget, out) &&
    (|vis| == 0 || kinds[vis[0]] != RootObligation.KIND_USER ||
      tokens[vis[0]] > budget ||
      (exists j :: 0 <= j < |out| && out[j] == vis[0]))
  }
```

## Committed TypeScript (`projector-retain-initial-request`)
```ts
//@ backend dafny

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

export function selectRecencySuffix(
  vis: number[], kinds: number[], tokens: number[], budget: number,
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
    const i = vis[0];
    if (i >= 0 && i < input.kinds.length && i < input.tokens.length &&
        input.kinds[i] === 1 && input.tokens[i] <= input.budget) {
      const tail = vis.slice(1);
      const rest = selectRecencySuffix(tail, input.kinds, input.tokens,
                                       input.budget - input.tokens[i]);
      return [i].concat(rest);
    }
  }
  return selectRecencySuffix(vis, input.kinds, input.tokens, input.budget);
}
```

## Committed Dafny Proof
```dafny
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

lemma Lemma_SumSelectedNonNeg(tokens: seq<int>, idxs: seq<int>)
  requires RootObligation.ValidIndices(|tokens|, idxs)
  requires forall i :: 0 <= i < |tokens| ==> tokens[i] >= 0
  ensures RootObligation.SumSelectedTokens(tokens, idxs) >= 0
  decreases |idxs|
{
  if |idxs| > 0 { Lemma_SumSelectedNonNeg(tokens, idxs[1..]); }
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
  requires 0 <= start
  requires IsSubseqOf(sub, sup)
  requires forall j :: 0 <= j < |sup| ==> start <= sup[j] < |kinds| && RootObligation.IsVisibleKind(kinds[sup[j]])
  ensures RootObligation.ValidIndices(|kinds|, sub)
  ensures forall k :: 0 <= k < |sub| ==> start <= sub[k] < |kinds| && RootObligation.IsVisibleKind(kinds[sub[k]])
{
  forall k | 0 <= k < |sub| ensures start <= sub[k] < |kinds| && RootObligation.IsVisibleKind(kinds[sub[k]]) {
    Lemma_SubseqMem(sub, sup, k);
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

lemma Lemma_PrefixUserSound(
  kinds: seq<int>, tokens: seq<int>, callIds: seq<int>, budget: int, vis: seq<int>, tailOut: seq<int>
)
  requires RootObligation.ValidLog(kinds, tokens, callIds) && budget >= 0
  requires vis == RootObligation.PostCompactionVisible(kinds)
  requires RootObligation.ValidIndices(|kinds|, vis)
  requires RootObligation.StrictlyIncreasing(vis)
  requires RootObligation.AreSelectedToolCallsPaired(kinds, callIds, vis)
  requires |vis| > 0 && kinds[vis[0]] == RootObligation.KIND_USER
  requires tokens[vis[0]] <= budget
  requires tailOut == selectRecencySuffix(vis[1..], kinds, tokens, budget - tokens[vis[0]])
  ensures RootObligation.Pointwise(kinds, tokens, callIds, budget, [vis[0]] + tailOut)
{
  var i := vis[0];
  assert tokens[i] >= 0;
  assert 0 <= budget - tokens[i];
  assert RootObligation.AreSelectedToolCallsPaired(kinds, callIds, vis[1..]);
  Lemma_RecencySuffixSound(vis[1..], kinds, tokens, callIds, budget - tokens[i]);
  assert IsSubseqOf(tailOut, vis[1..]);
  Lemma_SubseqPreservesIncreasing(tailOut, vis[1..]);
  Lemma_SubseqPreservesBoundsAndVis(tailOut, vis[1..], kinds,
                                    RootObligation.LastCompactionIndex(kinds));
  forall j | 0 <= j < |vis[1..]| ensures
    RootObligation.LastCompactionIndex(kinds) <= vis[1..][j] < |kinds| &&
    RootObligation.IsVisibleKind(kinds[vis[1..][j]])
  {
    assert vis[1..][j] == vis[j + 1];
    assert RootObligation.AllVisiblePostCompaction(kinds, vis);
  }
  forall k | 0 <= k < |tailOut| ensures i < tailOut[k] {
    Lemma_SubseqMem(tailOut, vis[1..], k);
    var j :| 0 <= j < |vis[1..]| && vis[1..][j] == tailOut[k];
    assert vis[0] < vis[j + 1];
  }
  assert RootObligation.ValidIndices(|kinds|, [i] + tailOut);
  assert RootObligation.StrictlyIncreasing([i] + tailOut);
  assert RootObligation.AllVisiblePostCompaction(kinds, [i] + tailOut);
  assert RootObligation.SumSelectedTokens(tokens, [i] + tailOut) ==
         tokens[i] + RootObligation.SumSelectedTokens(tokens, tailOut);
  assert RootObligation.SumSelectedTokens(tokens, tailOut) <= budget - tokens[i];
  assert RootObligation.SumSelectedTokens(tokens, [i] + tailOut) <= budget;
  assert RootObligation.AreSelectedToolCallsPaired(kinds, callIds, [i] + tailOut);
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
  assert visibleFrom(kinds, start) == vis;
  assert RootObligation.ValidIndices(|kinds|, vis);
  assert RootObligation.AreSelectedToolCallsPaired(kinds, callIds, vis);
  var out := selectContext(ContextInput(kinds, tokens, callIds, budget));
  if |vis| > 0 && kinds[vis[0]] == RootObligation.KIND_USER && tokens[vis[0]] <= budget {
    var tailOut := selectRecencySuffix(vis[1..], kinds, tokens, budget - tokens[vis[0]]);
    Lemma_PrefixUserSound(kinds, tokens, callIds, budget, vis, tailOut);
    assert out == [vis[0]] + tailOut;
    assert RootObligation.Pointwise(kinds, tokens, callIds, budget, out);
    assert |out| > 0 && out[0] == vis[0];
    assert exists j :: 0 <= j < |out| && out[j] == vis[0];
  } else {
    Lemma_RecencySuffixSound(vis, kinds, tokens, callIds, budget);
    var baseOut := selectRecencySuffix(vis, kinds, tokens, budget);
    assert out == baseOut;
    assert IsSubseqOf(out, vis);
    Lemma_SubseqPreservesIncreasing(out, vis);
    Lemma_SubseqPreservesBoundsAndVis(out, vis, kinds, start);
    assert RootObligation.Pointwise(kinds, tokens, callIds, budget, out);
  }
}
```
