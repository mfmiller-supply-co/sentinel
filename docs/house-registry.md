# Sentinel House — Equipment Registry, Electrical Directory & Manuals

Sentinel House extends Sentinel into an operational, evidence-backed reference for your actual home across five systems: **Electrical, HVAC, Water, Septic, and Network**.

## Architecture & Epistemic Rules

- **Relational SQLite storage**: 17 normalized Diesel tables (`house_systems`, `house_locations`, `house_storage_roots`, `house_import_runs`, `house_assets`, `house_asset_specifications`, `house_circuits`, `house_relationships`, `house_attachments`, `house_asset_attachments`, `house_documents`, `house_asset_documents`, `house_document_pages`, `house_maintenance_entries`, `house_maintenance_tasks`, `house_verification_questions`, `house_observations`) live in Sentinel's persistent local SQLite database.
- **Separate statuses**: Equipment documentation status (`documented`, `needs_verification`), identification evidence (`observed`, `label_reported`, `tentative`, `unknown`), telemetry connectivity (`not_connected`, `connected`), and file/NAS availability (`available`, `fallback_available`, `ambiguous`, `root_unconfigured`, `root_unavailable`) are tracked and displayed independently.
- **No fabricated certainty**: Unknown installation or service dates stay `null` (manufacture dates never populate `install_date`); likely or tentative system relationships are never silently upgraded to `verified`; breaker ratings are separated from measured current and calculated nameplate demand; family manuals remain clearly labeled as family-level references rather than exact-model matches.
- **Control boundary**: House telemetry observations are strictly read-only. Autonomous house equipment (thermostats, zoning dampers, well pumps, septic alarms) remains autonomous and no unsupported write/switching commands are exposed.

## Storage Roots & NAS Configuration

Sentinel stores **logical storage-root IDs** and **root-relative paths** in SQLite so mount locations can move without rewriting equipment records:

| Storage Root ID | Mode | Purpose |
| :--- | :--- | :--- |
| `nas_photos` | Read-only | Explicitly configured folder containing original equipment photos on your NAS. Sentinel never modifies, renames, or deletes originals, and never guesses share paths or mounts shares automatically. |
| `sentinel_managed` | Writable | Sentinel-managed directory (`<data_dir>/house-files`) for newly uploaded photos, receipts, and PDFs. |
| `bundle_archive` | Managed | Extracted baseline bundle manuals and fallback photo copies (`<data_dir>/house-files/bundles/<record_id>`). |

Derived thumbnails live in `<data_dir>/house-cache/thumbs/`.

### Configuring the Read-Only NAS Photo Folder

Once your NAS equipment photo share is mounted on the Sentinel host (read-only mount recommended), add a `[house]` section to Sentinel's `config.toml` (for example `/etc/sentinel/config.toml`):

```toml
[house]
# Explicitly configured read-only directory where your original house equipment photos live.
nas_photo_root = "/mnt/nas/house-photos"

# Optional overrides (defaults shown):
# managed_files_dir = "/var/lib/sentinel/house-files"
# cache_dir = "/var/lib/sentinel/house-cache"
# max_upload_bytes = 157286400
# max_zip_entries = 512
# max_zip_uncompressed_bytes = 268435456
```

You can also pass the path via the `SENTINEL_HOUSE_NAS_PHOTO_ROOT` environment variable. After restarting Sentinel, click **Re-scan NAS** in the House Overview (or run `sentinel house rescan-nas`).

### Photo Hash & Ambiguity Handling

- Inventory SHA-256 hashes may come from resized chat uploads, while NAS files may be full-resolution originals. Sentinel preserves **both** `source_sha256` and `discovered_sha256` and flags differences (`candidate_hash_differs`) rather than discarding provenance.
- If multiple files inside `nas_photo_root` share the same filename, Sentinel marks the attachment `ambiguous`, records all candidates, and requires explicit selection in the UI — it never silently picks one.
- All file serving routes (`/api/v1/house/attachments/{id}/content`, `/download`, `/thumbnail`) require Sentinel authentication, use opaque attachment IDs, support HTTP `Range` streaming (`206 Partial Content`) for large PDFs, and enforce root containment against `..` traversal and symlink escapes.
- When `nas_photos` is unconfigured or unavailable, all equipment records, specs, manuals, maintenance logs, and bundle fallbacks continue working normally.

## Repeatable Lossless Import & Reimport

Import either from the House UI (**Import Baseline**) or via CLI:

```bash
# Import a complete ZIP bundle (inventory JSON + manuals/ + photos/)
sentinel --config ~/.config/sentinel/config.toml house import --path /path/to/sentinel-home-baseline-2026-11-29.zip

# Stage a JSON inventory for review without committing
sentinel --config ~/.config/sentinel/config.toml house import --path /path/to/sentinel-home-inventory.json --stage-only

# Re-scan the configured NAS photo folder
sentinel --config ~/.config/sentinel/config.toml house rescan-nas
```

- **Idempotent**: Records match by `(source_record_id, source_id)`; circuits lacking explicit IDs use deterministic keys `<source_record_id>:<panel_id>:<sorted-positions>` (e.g. `home-baseline:elec-main:1-3`). Reimporting identical data creates zero duplicates.
- **Edit preservation**: Fields you edit in the UI are marked `user_modified` in `field_provenance`. Future imports preserve your edits and surface conflicting incoming values in an explicit conflict banner on the asset.
- **ZIP safety**: Extraction enforces bounded entry count, bounded uncompressed byte size, and rejects escaping paths and symlinks before writing files.

## Backup Scope

To back up your complete Sentinel House state, include:

1. Consistent SQLite backup (`sentinel backup create --output ...`)
2. Sentinel master key (`master.key`, stored securely)
3. Sentinel-managed writable & archived manual files (`<data_dir>/house-files`)

Derived thumbnails in `<data_dir>/house-cache` are safe to exclude and regenerate automatically.

## MCP Tools (AI Agents)

Sentinel's MCP server (stdio and Streamable HTTP) exposes scoped House tools:

- **Observe scope (read-only)**: `house_overview`, `house_search`, `house_get_asset`, `house_list_circuits`, `house_search_manuals`, and resource `sentinel://house`.
- **Control scope (mutations)**: `house_record_maintenance`, `house_resolve_question`.
