---
name: statechart
description: Check a TLA+ model with TLC or a Lean 4 proof and render plain-English Mermaid statecharts, shortest bug paths, and proof dependency graphs. Use for /statechart.
---

# Statechart

Visualize how a TLA+ model moves between states or how a Lean 4 proof closes its goals, translated into operator terms rather than raw solver output.

## TLA+ workflow

1. Put specs in `verification/formal/` (and run scratch checks outside tracked source).
2. Write every operator promise as an `INVARIANT`, and write `Next` as a disjunction of named actions (so TLC labels each step cleanly).
3. Include an explicit terminal no-op action for valid end states so `NoDeadlock` checks remain meaningful.
4. Keep visualizable state graphs compact (target under 500 states for full Mermaid rendering; above that, render shortest counterexample paths only).
5. Run TLC via pinned Java/TLC (`mise exec -- tlc SPEC.tla -config SPEC.cfg`) and translate states, actions, and any invariant violation trace into a concise Mermaid `stateDiagram-v2` block plus numbered plain-English steps.
6. Replay every bug trace against real product code as a test or live repro; if the bug cannot happen in code, fix the model first.

## Lean 4 workflow

1. Run against pinned Lean 4 (`mise exec -- lake env lean FILE.lean`).
2. Audit for `sorry`, custom axioms (`#print axioms THEOREM`), and unchecked native computation (`native_decide`).
3. Summarize the theorem's lemma dependency graph as a plain-English Mermaid `flowchart TD` marking unproven gaps clearly.
