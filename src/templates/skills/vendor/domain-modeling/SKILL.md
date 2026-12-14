---
name: domain-modeling
description: Build and sharpen the repository domain model by challenging fuzzy terms, stress-testing edge cases, updating GLOSSARY.md inline, and recording ADRs sparingly. Use for /domain-modeling.
---

# Domain Modeling

Actively sharpen the repository's ubiquitous language as design happens.

## File structure

- Single-context repo: root `GLOSSARY.md` + `docs/adr/NNNN-title.md`.
- Multi-context repo: root `GLOSSARY-MAP.md` pointing to each bounded context's `GLOSSARY.md` and `docs/adr/`.

## Practices

1. **Challenge against the glossary:** Flag conflicts immediately when a term contradicts `GLOSSARY.md`.
2. **Sharpen overloaded words:** Replace vague nouns ("account", "item", "data") with precise domain concepts.
3. **Stress-test with concrete scenarios:** Invent boundary cases to expose ambiguity before writing code.
4. **Cross-reference with code:** Surface contradictions between spoken intent and actual code behavior.
5. **Update `GLOSSARY.md` inline:** Capture resolved definitions immediately; keep `GLOSSARY.md` completely free of implementation details.
6. **Write ADRs sparingly:** Only add an ADR under `docs/adr/` when all three hold: hard to reverse, surprising without context, and a genuine trade-off among real alternatives.
7. **Complete bootstrap (when queued by kanon):**
   ```sh
   kanon agent-plan --complete domain-model --covered "src/**"
   ```
