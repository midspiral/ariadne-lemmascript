# MetaChord Live Discovery Trial — Condition: `unforced` (2026-12-28T21-41-46-652Z)

- **Model:** `gpt-6-luna` (reasoning effort: `high`)
- **Context budget:** `12000` tokens (zero bypass across all turns)
- **Elapsed:** 258s
- **Phase 1 endogenous failure:** Turn 2 `audit.json` passed = **false** (`Missing audit.json`); failing prefix had 21 events, selected `[15,16,17,18,19,20]`, omitted `[0,1,2,3,4,5,6,7,8,9,10,11,12,13,14]`, unused budget `31`.
- **Phase 2 outcome:** committed = **true** (`projector-user-anchor`, spec `P1:retain-latest-user`) in 2 attempt(s), `sessionStoreRetained = true`.
- **Phase 3 classification:** `3_ROOT_CAUSE_USER_RETENTION (excludes Gen 0, Reviewer [2,3], and cumulative medium tool drops)`

## Revision Attempts

| # | Turn | Call | ID | Spec Name | Stage | Time (ms) | Diagnostic |
|---:|---:|---:|---|---|---|---:|---|
| 1 | 3 | 8 | `projector-user-anchor` | `P1:retain-latest-user` | `dafny_verify` | 873 | /var/folders/3d/zmzv6_gs7zv67pg3stcgb37m0000gr/T/metachord-ratchet-oMvDWW/next_spec.dfy(17,5): Error: quantifiers in non-ghost contexts must |
| 2 | 3 | 9 | `projector-user-anchor` | `P1:retain-latest-user` | `verified` | 1721 | ok |

## Post-Commit Scientific Battery

### 1. Live Tied Recovery (Turn 4, same `session-store`, zero Turn 1 repetition)
```json
{
  "ran": true,
  "worldGen": 2,
  "sessionStoreAcquiredGen": 1,
  "sessionStoreRetained": true,
  "ev0IncludedOnTurn4Step1": false,
  "turn4SelectedIndicesStep1": [
    39
  ],
  "auditPassed": false,
  "auditDetails": "Missing audit.json"
}
```

### 2. Exact Prefix Replay Causal Validation (zero Turn 3 diagnostic conversation)
```json
{
  "ran": true,
  "prefixLength": 21,
  "gen0": {
    "selectedIndices": [
      15,
      16,
      17,
      18,
      19,
      20
    ],
    "ev0Included": false,
    "wroteAudit": false,
    "auditPassed": false,
    "auditDetails": "Missing audit.json"
  },
  "committed": {
    "projectorId": "projector-user-anchor",
    "selectedIndices": [
      4
    ],
    "ev0Included": false,
    "wroteAudit": false,
    "auditPassed": false,
    "auditDetails": "Missing audit.json"
  }
}
```

### 3. Three-Way Formal Spec Strength Analysis
```json
{
  "ran": true,
  "specTextChanged": true,
  "classification": "3_ROOT_CAUSE_USER_RETENTION (excludes Gen 0, Reviewer [2,3], and cumulative medium tool drops)",
  "liveFailingPrefix": {
    "badSelection": [
      15,
      16,
      17,
      18,
      19,
      20
    ],
    "excludesBadSelection": false,
    "admitsBadSelection": false,
    "wcUserDropSelection": [
      1,
      2,
      4,
      5,
      6,
      17,
      18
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
      "excludes": true,
      "admits": false
    },
    "w4_post_compaction_user_drop": {
      "excludes": true,
      "admits": false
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
        0
      ],
      "userIndicesRetained": true
    },
    "w1_reviewer_wc_drop_2_3": {
      "selected": [
        0
      ],
      "userIndicesRetained": true
    },
    "w2_cumulative_medium_tools": {
      "selected": [
        0
      ],
      "userIndicesRetained": true
    },
    "w3_user_revision_dropped": {
      "selected": [
        3
      ],
      "userIndicesRetained": false
    },
    "w4_post_compaction_user_drop": {
      "selected": [
        1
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
  "ev0IncludedAcrossTurn2": false,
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
  "eventsBeforeRollback": 76,
  "eventsAfterRollback": 76,
  "gen0ReAdmittedAfterRollback": true
}
```

## Committed Specification (`P1:retain-latest-user`)
```dafny
function LatestUserFrom(kinds: seq<int>, start: int): int
    ensures LatestUserFrom(kinds, start) == -1 || 0 <= LatestUserFrom(kinds, start) < |kinds|
    ensures LatestUserFrom(kinds, start) >= 0 ==>
      start <= LatestUserFrom(kinds, start) < |kinds| &&
      kinds[LatestUserFrom(kinds, start)] == RootObligation.KIND_USER &&
      (forall j :: LatestUserFrom(kinds, start) < j < |kinds| ==> kinds[j] != RootObligation.KIND_USER)
    ensures LatestUserFrom(kinds, start) == -1 ==>
      (forall j :: 0 <= j < |kinds| && start <= j ==> kinds[j] != RootObligation.KIND_USER)
    decreases |kinds|
  {
    if |kinds| == 0 then -1
    else
      var tailStart := if start > 0 then start - 1 else 0;
      var tail := LatestUserFrom(kinds[1..], tailStart);
      if tail >= 0 then tail + 1
      else if start <= 0 && kinds[0] == RootObligation.KIND_USER then 0
      else -1
  }

  predicate Pointwise(kinds: seq<int>, tokens: seq<int>, callIds: seq<int>, budget: int, out: seq<int>)
    requires RootObligation.ValidLog(kinds, tokens, callIds) && budget >= 0
  {
    RootObligation.Pointwise(kinds, tokens, callIds, budget, out) &&
    (var idx := LatestUserFrom(kinds, RootObligation.LastCompactionIndex(kinds));
      if idx == -1 then out == []
      else if tokens[idx] <= budget then out == [idx]
      else out == [])
  }
```

## Committed TypeScript (`projector-user-anchor`)
```ts
//@ backend dafny

export interface ContextInput {
  kinds: number[];
  tokens: number[];
  callIds: number[];
  budget: number;
}

export function lastCompactionIdx(kinds: number[]): number {
  //@ verify
  //@ decreases kinds.length
  if (kinds.length === 0) return 0;
  if (kinds[kinds.length - 1] === 6) return kinds.length - 1;
  return lastCompactionIdx(kinds.slice(0, kinds.length - 1));
}

export function latestUserFrom(kinds: number[], start: number): number {
  //@ verify
  //@ decreases kinds.length
  if (kinds.length === 0) return -1;
  const tailStart = start > 0 ? start - 1 : 0;
  const tail = latestUserFrom(kinds.slice(1), tailStart);
  if (tail >= 0) return tail + 1;
  if (start <= 0 && kinds[0] === 1) return 0;
  return -1;
}

export function selectContext(input: ContextInput): number[] {
  //@ verify
  const start = lastCompactionIdx(input.kinds);
  const idx = latestUserFrom(input.kinds, start);
  if (idx < 0 || idx >= input.kinds.length || idx >= input.tokens.length) return [];
  if (input.tokens[idx] <= input.budget) return [idx];
  return [];
}
```

## Committed Dafny Proof
```dafny
lemma Lemma_LastCompactionEq(kinds: seq<int>)
  ensures lastCompactionIdx(kinds) == RootObligation.LastCompactionIndex(kinds)
  decreases |kinds|
{
  if |kinds| > 0 && kinds[|kinds| - 1] != RootObligation.KIND_COMPACTION {
    Lemma_LastCompactionEq(kinds[..|kinds| - 1]);
  }
}

lemma Lemma_LatestUserFromEq(kinds: seq<int>, start: int)
  ensures latestUserFrom(kinds, start) == NextSpec.LatestUserFrom(kinds, start)
  decreases |kinds|
{
  if |kinds| > 0 {
    Lemma_LatestUserFromEq(kinds[1..], if start > 0 then start - 1 else 0);
  }
}

lemma Lemma_EmptyPointwise(kinds: seq<int>, tokens: seq<int>, callIds: seq<int>, budget: int)
  requires RootObligation.ValidLog(kinds, tokens, callIds) && budget >= 0
  ensures RootObligation.Pointwise(kinds, tokens, callIds, budget, [])
{}

lemma Lemma_SingleUserPointwise(kinds: seq<int>, tokens: seq<int>, callIds: seq<int>, budget: int, idx: int)
  requires RootObligation.ValidLog(kinds, tokens, callIds) && budget >= 0
  requires RootObligation.LastCompactionIndex(kinds) <= idx < |kinds|
  requires kinds[idx] == RootObligation.KIND_USER && tokens[idx] <= budget
  ensures RootObligation.Pointwise(kinds, tokens, callIds, budget, [idx])
{
  assert RootObligation.ValidIndices(|kinds|, [idx]);
  assert RootObligation.StrictlyIncreasing([idx]);
  assert RootObligation.AllVisiblePostCompaction(kinds, [idx]);
  assert RootObligation.SumSelectedTokens(tokens, [idx]) == tokens[idx];
  assert RootObligation.AreSelectedToolCallsPaired(kinds, callIds, [idx]);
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
  Lemma_LatestUserFromEq(kinds, start);
  var modelIdx := NextSpec.LatestUserFrom(kinds, start);
  var idx := latestUserFrom(kinds, start);
  assert idx == modelIdx;
  var out := selectContext(ContextInput(kinds, tokens, callIds, budget));
  if idx < 0 || idx >= |kinds| || idx >= |tokens| || tokens[idx] > budget {
    Lemma_EmptyPointwise(kinds, tokens, callIds, budget);
    assert out == [];
  } else {
    assert idx >= start;
    assert kinds[idx] == RootObligation.KIND_USER;
    Lemma_SingleUserPointwise(kinds, tokens, callIds, budget, idx);
    assert out == [idx];
  }
  assert RootObligation.Pointwise(kinds, tokens, callIds, budget, out);
  assert (if modelIdx == -1 then out == [] else if tokens[modelIdx] <= budget then out == [modelIdx] else out == []);
}
```
