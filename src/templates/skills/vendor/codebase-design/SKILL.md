---
name: codebase-design
description: Shared vocabulary for designing deep modules (small interface, deep implementation, clean seams, and leverage for callers and tests). Use when designing or restructuring module interfaces.
---

# Codebase Design

Design **deep modules**: rich behavior behind a small, stable interface at a clean seam, tested through that interface.

## Vocabulary

- **Module:** Anything with an interface and an implementation (function, class, package, or slice).
- **Interface:** Everything a caller must know (types, invariants, ordering, error modes, performance).
- **Implementation:** The hidden body behind the interface.
- **Depth:** Leverage at the interface (behavior delivered per unit of interface a caller or test must learn).
- **Seam:** The location where an interface allows swapping behavior without editing the caller.
- **Adapter:** A concrete implementation filling a seam.

## Principles

- Apply the **deletion test**: if deleting a module makes complexity vanish, it was a shallow pass-through.
- **The interface is the test surface**: test through public interfaces rather than reaching past them.
- **Two adapters make a real seam**: avoid speculative seams when only one adapter exists.
- Prefer accepting dependencies over constructing them internally, and returning pure results over mutating inputs.
