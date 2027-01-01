# sentinel-memory-bank (`sentinel-memoryd`)

Standalone Living Memory Bank library and sidecar daemon for Sentinel (`mfmiller-supply-co/sentinel`).

## Architecture Overview

`sentinel-memory-bank` implements a dual-store, human-inspectable memory system that combines an **Obsidian/Git-friendly Markdown vault** (canonical source of truth) with a **derived SQLite WAL knowledge graph & vector/FTS5 index** (`MemoryStore`).

```text
<vault_dir>/
  _index.md                          # Auto-generated summary (counts, salient notes, pointers, latest sleep run)
  facts/<slug>.md                    # Durable factual assertions
  entities/<slug>.md                 # Named devices, rooms, subsystems, or assets
  procedures/<slug>.md               # Runbook procedures and fix playbooks
  episodes/<slug>.md                 # Time-bound observations and incident episodes
  pointers/<slug>.md                 # Smart pointers (pointer://runbook/..., pointer://house/asset/..., pointer://telemetry/...)
  archive/YYYY-MM/<slug>.md          # Safely archived notes (never deleted)
  maintenance/YYYY-MM-DD-sleep-cycle.md
  .sentinel-memory/index.sqlite      # Derived SQLite WAL index + FTS5 + recall logs + maintenance runs
```

### Key Properties
- **Zero-Deletion Policy:** Sleep-cycle maintenance never deletes Markdown notes; eligible low-salience, superseded, stale episode, or low-signal unverified notes are atomically moved to `archive/YYYY-MM/` with an explicit `archive_reason` and can be restored in one step (`POST /v1/memories/{id}/restore`).
- **YAML Frontmatter Roundtrip Preservation:** Uses `serde_yaml_ng` with `#[serde(flatten)] pub extra` so custom Obsidian or user-authored frontmatter properties are preserved verbatim across updates.
- **Bi-Directional Sync (`/v1/reindex`):** Startup and `POST /v1/reindex` reconcile external edits, file moves (including manual moves into or out of `archive/`), and deletions between the Markdown vault and SQLite (`memory_nodes`, `memory_edges`, `memory_fts`).
- **Offline-First Hybrid Embeddings & Distillation:** Computes a deterministic 256-dimensional local n-gram + token hybrid vector (`local_embedding_blob`) for every note. When `SENTINEL_MEMORY_EMBED_URL` or `SENTINEL_MEMORY_LLM_URL` is configured, remote OpenAI-compatible or Ollama endpoints are used with a 4-second timeout and seamless local fallback whenever unconfigured or offline.

## Canonical YAML Frontmatter Schema

```yaml
---
id: "fact:furnace-air-filter"
title: "Main Furnace Air Filter Spec"
kind: "fact"                   # fact | entity | procedure | episode | pointer
status: "active"               # active | pinned | archived | superseded
trust_tier: "verified"         # authoritative | verified | observed | agent_draft | unverified
salience: 0.85                 # [0.0, 1.0]
confidence: 0.90               # [0.0, 1.0]
access_count: 4
pinned: false
authoritative: false
scope: "household"             # household | actor:<uuid>
tags: ["hvac", "maintenance"]
entities: ["asset:hvac-panel", "room:utility"]
routes: ["/house/assets/hvac-panel"]
pointer_uri: null
superseded_by: null
archive_reason: null
archived_at: null
last_accessed_at: "2027-01-01T12:00:00Z"
last_decayed_at: null
created_at: "2027-01-01T10:00:00Z"
updated_at: "2027-01-01T12:00:00Z"
links:
  - target: "entity:hvac-panel"
    rel: "belongs_to"          # mentions | belongs_to | prefers | points_to | co_recalled_with | supersedes | fixed_by
    weight: 1.0
---
```

## Ribosome / Librarian Assembly (`POST /v1/assemble`)

1. **Active-Only Filter:** Strictly queries `WHERE status IN ('active', 'pinned')` and filters by `scope` (`household` plus matching `actor:<id>` when scoped).
2. **Hybrid Scoring:** Combines cosine vector similarity (`0.50`, falling back to 256d `local_embedding_blob` whenever embedders differ), FTS5 BM25 rank (`0.30`), and spatial UI route/entity boost (`0.20`), weighted by `salience_factor * recency_factor * trust_weight`.
3. **1–2 Hop Graph & Smart Pointer Expansion:** Traverses up to `max_hops` (`1..=2`) from the top 5 seed nodes (skipping `supersedes` edges and inactive nodes), and resolves up to 4 `pointer://...` URIs via `PointerResolver`.
4. **Deduplication & Budget Folding:** Collapses near-duplicate notes (`>= 0.90` similarity) and folds items into a `<memory_bank>` XML dossier strictly within `token_budget` (`200..=6000`).
5. **Recall Telemetry & Reinforcement:** Records `memory_recall_log` and increments `access_count` + salience (`+0.04`, capped `1.0`) under `vault_lock`.

## Auto-Memory Ingestion (`POST /v1/ingest`)

- Distills durable facts, procedures, preferences, and spatial entity links (via configured LLM endpoint or deterministic local cue extraction), or ingests `explicit_items` directly.
- **Merge instead of Duplicate:** Notes matching by `id` or semantic similarity (`>= 0.84` on the same `kind`) merge new evidence and bump confidence/salience.
- **Contradiction Handling:** Conflicting values on the same subject mark the prior note `status = "superseded"` with `superseded_by` and a `supersedes` edge. Notes marked `pinned` or `authoritative` are never auto-superseded; conflicting inputs are stored as `agent_draft` with a `mentions` edge for human review.

## Nightly Sleep Cycle & Safe Archiving (`03:15` + `POST /v1/maintenance/sleep-cycle`)

- **Recall & Co-Occurrence Reinforcement:** Hot nodes (`>= 2` recalls) gain `+0.05` salience; top-5 co-recalled pairs reinforce `co_recalled_with` edges.
- **Idempotent Adaptive Decay:** `pinned` and `authoritative` notes are immune. `episode` decays `-0.08/day` (after 2d grace), `fact` `-0.025/day` (after 7d grace), and `procedure`/`entity`/`pointer` `-0.008/day` (after 14d grace). Tracked via `last_decayed_at` so repeated runs on the same day are idempotent.
- **Dry-Run Support:** `{"dry_run": true}` computes projected counts and digest Markdown in memory with zero database or filesystem writes.
- **Safe Archiving:** Moves `superseded`, decayed (`salience < 0.20`), stale `episode` (`>30d`, `access_count == 0`, `salience < 0.35`), or low-signal unverified fragments to `archive/YYYY-MM/<slug>.md`, clears them from `memory_fts`, and writes `maintenance/YYYY-MM-DD-sleep-cycle.md`.

## Configuration & NAS Fallback

| Variable | Default | Description |
| --- | --- | --- |
| `SENTINEL_MEMORY_BIND` | `127.0.0.1:8787` | Sidecar HTTP/MCP listen address |
| `SENTINEL_MEMORY_TOKEN` | _(unset)_ | Optional Bearer token required for all endpoints except `/v1/health` |
| `SENTINEL_MEMORY_BANK_DIR` | `$XDG_DATA_HOME/sentinel-memory-bank` | Primary Markdown vault directory (e.g., `/mnt/nas/sentinel-memory`) |
| `SENTINEL_MEMORY_FALLBACK_DIR` | `$XDG_DATA_HOME/sentinel-memory-bank` | Local fallback used automatically if primary vault is unavailable/unwritable |
| `SENTINEL_MEMORY_DB_PATH` | `<vault>/.sentinel-memory/index.sqlite` | Override SQLite WAL index path |
| `SENTINEL_MEMORY_SLEEP_TIME` | `03:15` | Local 24-hour `HH:MM` trigger for nightly sleep cycle |
| `SENTINEL_MEMORY_EMBED_URL` | _(unset)_ | Optional OpenAI `/embeddings` or Ollama `/api/embeddings` URL |
| `SENTINEL_MEMORY_EMBED_MODEL` | `text-embedding-3-small` | Remote embedding model identifier |
| `SENTINEL_MEMORY_EMBED_API_KEY` | _(unset)_ | Bearer key for remote embedding endpoint |
| `SENTINEL_MEMORY_LLM_URL` | _(unset)_ | Optional OpenAI-compatible `/chat/completions` URL for distillation |
| `SENTINEL_MEMORY_LLM_MODEL` | `gpt-4o-mini` | Remote LLM model identifier |
| `SENTINEL_MEMORY_LLM_API_KEY` | _(unset)_ | Bearer key for remote LLM endpoint |

## REST & Streamable HTTP MCP Interfaces

### REST Endpoints
- `GET /v1/health` (unauthenticated health & vault status)
- `POST /v1/assemble`
- `POST /v1/ingest`
- `GET /v1/memories` (`status`, `kind`, `q`, `scope`, `limit`)
- `GET /v1/memories/{id}` (`scope`)
- `POST /v1/memories/{id}/pin` (`{ pinned, caller_scope }`)
- `POST /v1/memories/{id}/restore` (`{ pin, caller_scope }`)
- `GET /v1/archive` (`scope`)
- `GET /v1/graph` (`include_archived`, `scope`, `limit`)
- `GET /v1/graph/neighborhood/{id}` (`hops`, `scope`)
- `POST /v1/maintenance/sleep-cycle` (`{ dry_run }`)
- `GET /v1/maintenance/runs` (`limit`)
- `POST /v1/reindex` (`{ force }`)

### Streamable HTTP MCP (`/mcp`)
Exposes persistent Streamable HTTP MCP sessions (`initialize`, `tools/list`, `tools/call`) with 6 scope-aware tools:
- `memory_assemble`
- `memory_remember`
- `memory_search`
- `memory_resolve_pointer`
- `memory_review_archive`
- `memory_restore`

## Running Standalone

```bash
# Start sidecar daemon
SENTINEL_MEMORY_BIND=127.0.0.1:8787 \
SENTINEL_MEMORY_BANK_DIR=./data/memory-bank \
cargo run -p sentinel-memory-bank --bin sentinel-memoryd -- serve

# Run manual reindex or dry-run sleep cycle
sentinel-memoryd reindex --force
sentinel-memoryd sleep-cycle --dry-run
```
