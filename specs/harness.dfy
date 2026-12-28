include "root.dfy"
include "prev_spec.dfy"
include "next_spec.dfy"
include "candidate.dfy"

// =========================================================================
// Immutable Host Ratchet Harness for `context-projector`
//
// Verified by `dafny verify --verify-included-files` BEFORE any candidate
// code is executed in shadow or committed to Chord:
//   1. Monotone Strengthening:
//        NextSpec ==> PrevSpec        (cannot weaken active generation's spec)
//        NextSpec ==> RootObligation  (explicitly anchored to immutable P0)
//   2. Constructive Realizability:
//        `selectContext` satisfies NextSpec on ALL valid logs and budgets >= 0
//        (rules out vacuous / unsatisfiable specs such as `false`).
// =========================================================================

lemma HostCheck_StrengthensPrev(
  kinds: seq<int>, tokens: seq<int>, callIds: seq<int>, budget: int, out: seq<int>
)
  requires RootObligation.ValidLog(kinds, tokens, callIds) && budget >= 0
  requires NextSpec.Pointwise(kinds, tokens, callIds, budget, out)
  ensures PrevSpec.Pointwise(kinds, tokens, callIds, budget, out)
{
  ProveStrengthensPrev(kinds, tokens, callIds, budget, out);
}

lemma HostCheck_StrengthensRoot(
  kinds: seq<int>, tokens: seq<int>, callIds: seq<int>, budget: int, out: seq<int>
)
  requires RootObligation.ValidLog(kinds, tokens, callIds) && budget >= 0
  requires NextSpec.Pointwise(kinds, tokens, callIds, budget, out)
  ensures RootObligation.Pointwise(kinds, tokens, callIds, budget, out)
{}

lemma HostCheck_ImplSatisfiesNext(
  kinds: seq<int>, tokens: seq<int>, callIds: seq<int>, budget: int
)
  requires RootObligation.ValidLog(kinds, tokens, callIds) && budget >= 0
  ensures NextSpec.Pointwise(
    kinds, tokens, callIds, budget,
    selectContext(ContextInput(kinds, tokens, callIds, budget))
  )
{
  ProveSatisfiesNext(kinds, tokens, callIds, budget);
}
