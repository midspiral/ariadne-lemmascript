// =========================================================================
// Immutable Root Obligations (P0) for `context-projector`
//
// Every generation — including Gen 0 and any generation after host rollback
// — MUST satisfy `RootObligation`. Forward reflection may ratchet the active
// specification strictly stronger (`P0 -> P1 -> P2 -> ...`), but can NEVER
// weaken `RootObligation` or the currently active generation's specification.
//
// Note: RootObligation defines ONLY the baseline P0 soundness concepts
// (visibility, compaction barrier, chronological subsequence, budget cap,
// and atomic tool-call pairing) — zero hint helpers for stronger specs.
// =========================================================================

module RootObligation {
  const KIND_USER: int := 1
  const KIND_ASSISTANT: int := 2
  const KIND_ATTEMPT: int := 3
  const KIND_TOOL_CALL: int := 4
  const KIND_TOOL_RESULT: int := 5
  const KIND_COMPACTION: int := 6

  predicate IsVisibleKind(k: int)
  {
    k == KIND_USER || k == KIND_ASSISTANT || k == KIND_TOOL_CALL ||
    k == KIND_TOOL_RESULT || k == KIND_COMPACTION
  }

  function LastCompactionIndex(kinds: seq<int>): int
    ensures 0 <= LastCompactionIndex(kinds) <= |kinds|
    decreases |kinds|
  {
    if |kinds| == 0 then 0
    else if kinds[|kinds| - 1] == KIND_COMPACTION then |kinds| - 1
    else LastCompactionIndex(kinds[..|kinds| - 1])
  }

  function VisibleIndicesRec(kinds: seq<int>, i: int): seq<int>
    requires 0 <= i <= |kinds|
    ensures forall k :: 0 <= k < |VisibleIndicesRec(kinds, i)| ==>
      i <= VisibleIndicesRec(kinds, i)[k] < |kinds| &&
      IsVisibleKind(kinds[VisibleIndicesRec(kinds, i)[k]])
    decreases |kinds| - i
  {
    if i == |kinds| then []
    else if IsVisibleKind(kinds[i]) then [i] + VisibleIndicesRec(kinds, i + 1)
    else VisibleIndicesRec(kinds, i + 1)
  }

  function PostCompactionVisible(kinds: seq<int>): seq<int>
  {
    VisibleIndicesRec(kinds, LastCompactionIndex(kinds))
  }

  predicate ValidIndices(n: int, idxs: seq<int>)
  {
    forall k :: 0 <= k < |idxs| ==> 0 <= idxs[k] < n
  }

  predicate StrictlyIncreasing(idxs: seq<int>)
  {
    forall i, j :: 0 <= i < j < |idxs| ==> idxs[i] < idxs[j]
  }

  predicate AllVisiblePostCompaction(kinds: seq<int>, idxs: seq<int>)
    requires ValidIndices(|kinds|, idxs)
  {
    var start := LastCompactionIndex(kinds);
    forall k :: 0 <= k < |idxs| ==> idxs[k] >= start && IsVisibleKind(kinds[idxs[k]])
  }

  function SumSelectedTokens(tokens: seq<int>, idxs: seq<int>): int
    requires ValidIndices(|tokens|, idxs)
    decreases |idxs|
  {
    if |idxs| == 0 then 0
    else tokens[idxs[0]] + SumSelectedTokens(tokens, idxs[1..])
  }

  predicate AreSelectedToolCallsPaired(kinds: seq<int>, callIds: seq<int>, idxs: seq<int>)
    requires |kinds| == |callIds| && ValidIndices(|kinds|, idxs)
    decreases |idxs|
  {
    if |idxs| == 0 then true
    else
      var i0 := idxs[0];
      if kinds[i0] == KIND_TOOL_RESULT then false
      else if kinds[i0] == KIND_TOOL_CALL then
        |idxs| >= 2 &&
        kinds[idxs[1]] == KIND_TOOL_RESULT &&
        callIds[i0] > 0 &&
        callIds[idxs[1]] == callIds[i0] &&
        AreSelectedToolCallsPaired(kinds, callIds, idxs[2..])
      else
        AreSelectedToolCallsPaired(kinds, callIds, idxs[1..])
  }

  predicate ValidLog(kinds: seq<int>, tokens: seq<int>, callIds: seq<int>)
  {
    |kinds| == |tokens| &&
    |kinds| == |callIds| &&
    (forall i :: 0 <= i < |tokens| ==> tokens[i] >= 0) &&
    (forall i :: 0 <= i < |kinds| ==> 1 <= kinds[i] <= 6) &&
    AreSelectedToolCallsPaired(kinds, callIds, PostCompactionVisible(kinds))
  }

  // Immutable Root Obligation (P0):
  //   1. Valid indices into the log
  //   2. Strictly chronological subsequence (no reordering, no duplicates)
  //   3. Model-visible events only, at or after latest compaction (no attempt leaks)
  //   4. Sum of selected tokens <= budget
  //   5. Every selected tool_call is immediately paired with its matching tool_result
  predicate Pointwise(kinds: seq<int>, tokens: seq<int>, callIds: seq<int>, budget: int, out: seq<int>)
    requires ValidLog(kinds, tokens, callIds) && budget >= 0
  {
    ValidIndices(|kinds|, out) &&
    StrictlyIncreasing(out) &&
    AllVisiblePostCompaction(kinds, out) &&
    SumSelectedTokens(tokens, out) <= budget &&
    AreSelectedToolCallsPaired(kinds, callIds, out)
  }
}
