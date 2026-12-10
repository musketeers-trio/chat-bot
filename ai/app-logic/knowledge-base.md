# Knowledge base (optional, F8)

Answers grounded in a tenant's own documents, with citations and strong isolation. **Whether this enters the scope is open (decision 1).** Recommendation: build it in Beta only if two or more design partners ask for it. Everything below is the intended behavior if it does. Status tags are defined in `conventions.md`.

## 1. What it is

A tenant uploads documents. They are split, embedded with the tenant's own provider key, and stored. At run time the bot can search them and answer with citations. Retrieval is exposed to the model as an **internal skill**, so it follows the same allowlist, guardrail and approval rules as any skill.

## 2. Ingestion (step by step)

1. The tenant system uploads a document (scope to be defined). Provenance is recorded: who, when, source, hash.
2. The content is **scanned**: ingested content is a poisoning surface (OWASP LLM08 and ASI06). Policy decides what is rejected.
3. The text is split into chunks. (chunking strategy open, not researched)
4. Each chunk is embedded using the **tenant's** credential, so the cost lands on the tenant. (open: whether BYOK for embeddings is allowed everywhere)
5. Each chunk is stored with `tenant_id`, the knowledge base id, the document id, its provenance and its citation data.
6. The knowledge base records `embedding_model` and the vector **dimension**. Changing provider means a re-embedding plan.
7. An audit row records the ingestion.

## 3. Storage rules

| Rule                                                                                                                                               | Status               |
| -------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------- |
| pgvector 1.0.0 on PostgreSQL 15 or later, HNSW indexes.                                                                                            | default              |
| `vector` indexes up to 2,000 dimensions; `halfvec` up to 4,000. Whether `halfvec` fits the usual providers' dimensions is an unverified inference. | default / unverified |
| `tenant_id` on every chunk with row-level security.                                                                                                | decided              |
| **Partition by tenant** (LIST) for large tenants: one shared ANN index lets one tenant affect another's recall and speed.                          | default              |
| Filter **inside** the vector query, never after it.                                                                                                | default              |
| Full-text configuration per language for hybrid search.                                                                                            | default              |

## 4. Retrieval (step by step)

1. The model calls the internal search skill with a query.
2. The platform embeds the query with the **same model** the knowledge base uses.
3. It runs a **hybrid search**: Postgres full-text plus vector similarity, combined with reciprocal rank fusion. (default) Reranking is not researched.
4. It returns the top chunks as **data** with their citation fields. They go in `tool_result`, are size-capped and screened, and cannot widen the tool set.
5. The model answers and cites. Citations are returned as typed parts of the answer.

## 5. Maintenance

- Deleting a document removes its chunks from the index.
- Reindexing happens per document.
- Changing embedding provider triggers re-embedding of the knowledge base, run by a CLI command (no maintenance over HTTP).
- A bot version stores a **reference to the knowledge index**, so a published version keeps answering from the index it was tested with. (decided)

## 6. Quality

An eval suite measures fidelity to sources. A test proves no chunk leaks across tenants. Deleting a document must remove it from answers.

## 7. Open items

| Item                                           | Status                |
| ---------------------------------------------- | --------------------- |
| Whether RAG is in scope (decision 1)           | open                  |
| Chunking strategy, rerankers, fidelity metrics | open (not researched) |
| BYOK for embeddings on every provider          | open                  |
| `halfvec` and provider dimensions              | unverified            |
| Upload endpoint scope and size limits          | open                  |
