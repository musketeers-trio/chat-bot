# 0001. Record architecture decisions

- **Status:** Accepted
- **Date:** 2026-12-09

## Context

Several decisions in this project are expensive to change after `/api/v1` is published: tenancy model, run lifecycle, message log format, API versioning. We want the reasoning written down while it is fresh, and we want a visible list of what is still undecided.

## Decision

Each significant decision is one short file in `docs/adr/`, numbered, in this shape: Context, Decision, Consequences. Status is one of `Proposed`, `Accepted`, `Superseded by NNNN`.

An ADR marked `Proposed` carries a recommendation, not a commitment. Phase 0 is only done when every ADR below is `Accepted`.

## Consequences

- A decision that changes gets a new ADR that supersedes the old one. The old one stays.
- Open questions are listed in each ADR and in `docs/README.md`.
