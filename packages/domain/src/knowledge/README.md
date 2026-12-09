# packages/domain/src/knowledge

> **Built in:** F8 (optional)

Knowledge-base model, if RAG enters scope (decision 1).

## What to build

- `KnowledgeBase`, `Document`, `ChunkRef` with provenance.
- `embeddingModel` and dimension stored per knowledge base, so re-embedding can be planned.

## Rules

- Ingested content is untrusted data (OWASP LLM08, ASI06).

Package guide: [../../README.md](../../README.md)
