#![allow(clippy::unwrap_used, clippy::expect_used)]

use std::collections::BTreeMap;
use std::sync::Arc;

use async_trait::async_trait;
use chrono::{Duration as ChronoDuration, Utc};
use serde_json::{Value, json};
use tempfile::TempDir;
use tokio::net::TcpListener;

use sentinel_memory_bank::config::resolve_vault_dir;
use sentinel_memory_bank::http::build_router;
use sentinel_memory_bank::markdown::{
    parse_note_markdown, resolve_contained_path, sanitize_slug, validate_explicit_slug,
    write_note_file,
};
use sentinel_memory_bank::{
    AppContextEntityHint, AppContextHint, AssembleRequest, EdgeRelation, IngestCandidate,
    IngestRequest, MemoryBankConfig, MemoryBankEngine, MemoryBankError, MemoryKind,
    MemoryListQuery, MemoryNote, MemoryStatus, NoteLink, PointerResolver, ResolvedPointer,
    SleepCycleRequest, TrustTier,
};

struct MockPointerResolver;

#[async_trait]
impl PointerResolver for MockPointerResolver {
    async fn resolve(&self, uri: &str) -> Option<ResolvedPointer> {
        if uri == "pointer://house/asset/hvac-panel" {
            return Some(ResolvedPointer {
                uri: uri.to_string(),
                title: "Main HVAC Panel".to_string(),
                summary: "Live telemetry: filter delta-P nominal, blower idle.".to_string(),
                route: Some("/house/assets/hvac-panel".to_string()),
                metadata: BTreeMap::from([("system".to_string(), json!("hvac"))]),
            });
        }
        None
    }
}

#[tokio::test]
async fn yaml_frontmatter_extra_keys_and_path_containment() {
    let dir = TempDir::new().unwrap();
    let vault = dir.path();

    // Path traversal & slug security checks
    assert!(validate_explicit_slug("../escape").is_err());
    assert!(validate_explicit_slug("foo/bar").is_err());
    assert!(validate_explicit_slug("foo\\bar").is_err());
    assert_eq!(
        sanitize_slug("  Main Furnace Filter (16x25x1)! "),
        "main-furnace-filter-16x25x1"
    );

    std::fs::create_dir_all(vault.join("facts")).unwrap();
    assert!(matches!(
        resolve_contained_path(vault, "../outside.md"),
        Err(MemoryBankError::InvalidPath(_))
    ));
    assert!(matches!(
        resolve_contained_path(vault, "/etc/passwd"),
        Err(MemoryBankError::InvalidPath(_))
    ));

    // Write Obsidian note with custom YAML keys
    let raw_md = r#"---
id: "fact:custom-obsidian-note"
title: "Custom Obsidian Note"
kind: "fact"
status: "active"
trust_tier: "verified"
salience: 0.72
confidence: 0.9
access_count: 0
pinned: false
authoritative: false
scope: "household"
tags: ["hvac"]
entities: ["hvac-panel"]
routes: ["/house/assets/hvac-panel"]
obsidian_alias: "Filter Spec"
custom_rating: 42
nested_meta:
  zone: "utility"
created_at: "2027-01-01T10:00:00Z"
updated_at: "2027-01-01T10:00:00Z"
---

Use MERV-11 pleated filters for the main air handler.
"#;
    std::fs::write(vault.join("facts/custom-obsidian-note.md"), raw_md).unwrap();

    let engine = MemoryBankEngine::open(MemoryBankConfig::for_vault(vault))
        .await
        .unwrap();

    let loaded = engine
        .get_memory("fact:custom-obsidian-note", None)
        .await
        .unwrap();
    assert_eq!(
        loaded.extra.get("obsidian_alias").and_then(|v| v.as_str()),
        Some("Filter Spec")
    );
    assert_eq!(
        loaded.extra.get("custom_rating").and_then(|v| v.as_i64()),
        Some(42)
    );

    // Pinning rewrites Markdown and must preserve custom YAML keys verbatim!
    let pinned = engine
        .pin_memory("fact:custom-obsidian-note", true, None)
        .await
        .unwrap();
    assert!(pinned.pinned);
    assert_eq!(pinned.status, MemoryStatus::Pinned);

    let disk_after = std::fs::read_to_string(vault.join("facts/custom-obsidian-note.md")).unwrap();
    let reparsed = parse_note_markdown("facts/custom-obsidian-note.md", &disk_after, None).unwrap();
    assert_eq!(
        reparsed
            .extra
            .get("obsidian_alias")
            .and_then(|v| v.as_str()),
        Some("Filter Spec")
    );
    assert_eq!(
        reparsed.extra.get("custom_rating").and_then(|v| v.as_i64()),
        Some(42)
    );
    assert!(reparsed.extra.contains_key("nested_meta"));

    // Vault fallback check when primary path is blocked by a regular file
    let blocker_file = dir.path().join("blocked-mount");
    std::fs::write(&blocker_file, b"not-a-dir").unwrap();
    let primary_under_file = blocker_file.join("vault");
    let fallback_dir = dir.path().join("local-fallback");
    let resolved = resolve_vault_dir(&primary_under_file, Some(&fallback_dir)).unwrap();
    assert!(resolved.fallback_active);
    assert_eq!(resolved.vault_dir, fallback_dir);
}

#[tokio::test]
async fn bidirectional_sync_handles_external_edit_move_archive_and_delete() {
    let dir = TempDir::new().unwrap();
    let vault = dir.path();
    let engine = MemoryBankEngine::open(MemoryBankConfig::for_vault(vault))
        .await
        .unwrap();

    engine
        .ingest(&IngestRequest {
            user_text: String::new(),
            assistant_text: None,
            app_context: None,
            scope: None,
            explicit_items: vec![IngestCandidate {
                id: Some("fact:water-shutoff".to_string()),
                title: "Main Water Shutoff Valve".to_string(),
                content: "Located on the north basement wall near the pressure tank.".to_string(),
                kind: MemoryKind::Fact,
                trust_tier: Some(TrustTier::Verified),
                salience: Some(0.8),
                confidence: Some(0.95),
                pinned: Some(false),
                authoritative: Some(false),
                scope: None,
                tags: vec!["plumbing".to_string()],
                entities: vec!["water-shutoff".to_string()],
                routes: vec![],
                pointer_uri: None,
                links: vec![],
            }],
            source: Some("test".to_string()),
        })
        .await
        .unwrap();

    // 1. External edit on disk updates SQLite + FTS5
    let path = vault.join("facts/main-water-shutoff-valve.md");
    let edited = std::fs::read_to_string(&path)
        .unwrap()
        .replace("north basement wall", "east mechanical alcove");
    std::fs::write(&path, edited).unwrap();

    let report1 = engine.reindex(false).await.unwrap();
    assert_eq!(report1.updated, 1);

    let search_hit = engine
        .list_memories(&MemoryListQuery {
            q: Some("alcove".to_string()),
            ..Default::default()
        })
        .await
        .unwrap();
    assert_eq!(search_hit.total, 1);

    // 2. External move into archive/ marks archived and clears FTS5
    std::fs::create_dir_all(vault.join("archive/2027-01")).unwrap();
    let archive_path = vault.join("archive/2027-01/main-water-shutoff-valve.md");
    std::fs::rename(&path, &archive_path).unwrap();

    let report2 = engine.reindex(false).await.unwrap();
    assert_eq!(report2.moved, 1);

    let archived_note = engine.get_memory("fact:water-shutoff", None).await.unwrap();
    assert_eq!(archived_note.status, MemoryStatus::Archived);

    let assembled = engine
        .assemble(&AssembleRequest {
            query: "water shutoff alcove".to_string(),
            app_context: None,
            active_entities: vec![],
            scope: None,
            token_budget: Some(1200),
            max_hops: Some(2),
            limit: Some(10),
        })
        .await
        .unwrap();
    assert!(assembled.items.is_empty());

    // 3. External move back out of archive/ restores to active & FTS5
    std::fs::rename(&archive_path, &path).unwrap();
    let _ = engine.reindex(false).await.unwrap();
    let restored_note = engine.get_memory("fact:water-shutoff", None).await.unwrap();
    assert_eq!(restored_note.status, MemoryStatus::Active);

    // 4. External delete prunes SQLite & FTS5
    std::fs::remove_file(&path).unwrap();
    let report4 = engine.reindex(false).await.unwrap();
    assert_eq!(report4.pruned, 1);
    assert!(matches!(
        engine.get_memory("fact:water-shutoff", None).await,
        Err(MemoryBankError::NotFound(_))
    ));
}

#[tokio::test]
async fn librarian_assembles_graph_hops_pointers_budget_and_scope_with_offline_fallback() {
    let dir = TempDir::new().unwrap();
    let engine = MemoryBankEngine::open_with_resolver(
        MemoryBankConfig::for_vault(dir.path()),
        Arc::new(MockPointerResolver),
    )
    .await
    .unwrap();

    // Seed entity -> pointer -> fact graph + private actor note + archived note
    engine
        .ingest(&IngestRequest {
            user_text: String::new(),
            assistant_text: None,
            app_context: None,
            scope: None,
            explicit_items: vec![
                IngestCandidate {
                    id: Some("entity:hvac-panel".to_string()),
                    title: "Main HVAC Panel".to_string(),
                    content: "Primary forced-air furnace and variable-speed air handler.".to_string(),
                    kind: MemoryKind::Entity,
                    trust_tier: Some(TrustTier::Authoritative),
                    salience: Some(0.85),
                    confidence: Some(0.95),
                    pinned: Some(true),
                    authoritative: Some(true),
                    scope: Some("household".to_string()),
                    tags: vec!["hvac".to_string()],
                    entities: vec!["hvac-panel".to_string()],
                    routes: vec!["/house/assets/hvac-panel".to_string()],
                    pointer_uri: None,
                    links: vec![NoteLink {
                        target: "pointer:hvac-panel".to_string(),
                        rel: EdgeRelation::PointsTo,
                        weight: 1.3,
                    }],
                },
                IngestCandidate {
                    id: Some("pointer:hvac-panel".to_string()),
                    title: "HVAC Asset Pointer".to_string(),
                    content: "Smart pointer to live Main HVAC Panel telemetry and specs.".to_string(),
                    kind: MemoryKind::Pointer,
                    trust_tier: Some(TrustTier::Verified),
                    salience: Some(0.80),
                    confidence: Some(0.95),
                    pinned: Some(false),
                    authoritative: Some(false),
                    scope: Some("household".to_string()),
                    tags: vec!["hvac".to_string(), "pointer".to_string()],
                    entities: vec!["hvac-panel".to_string()],
                    routes: vec!["/house/assets/hvac-panel".to_string()],
                    pointer_uri: Some("pointer://house/asset/hvac-panel".to_string()),
                    links: vec![NoteLink {
                        target: "entity:hvac-panel".to_string(),
                        rel: EdgeRelation::BelongsTo,
                        weight: 1.2,
                    }],
                },
                IngestCandidate {
                    id: Some("fact:furnace-filter-spec".to_string()),
                    title: "Furnace Air Filter Size".to_string(),
                    content: "Main furnace requires a 16x25x4 MERV-11 pleated air filter replaced every 90 days.".to_string(),
                    kind: MemoryKind::Fact,
                    trust_tier: Some(TrustTier::Verified),
                    salience: Some(0.75),
                    confidence: Some(0.92),
                    pinned: Some(false),
                    authoritative: Some(false),
                    scope: Some("household".to_string()),
                    tags: vec!["hvac".to_string(), "filter".to_string()],
                    entities: vec!["hvac-panel".to_string()],
                    routes: vec!["/house/assets/hvac-panel".to_string()],
                    pointer_uri: None,
                    links: vec![NoteLink {
                        target: "entity:hvac-panel".to_string(),
                        rel: EdgeRelation::BelongsTo,
                        weight: 1.4,
                    }],
                },
                IngestCandidate {
                    id: Some("fact:bob-private-pref".to_string()),
                    title: "Bob Private HVAC Note".to_string(),
                    content: "Bob prefers HVAC bedroom damper closed at night.".to_string(),
                    kind: MemoryKind::Fact,
                    trust_tier: Some(TrustTier::Observed),
                    salience: Some(0.90),
                    confidence: Some(0.90),
                    pinned: Some(false),
                    authoritative: Some(false),
                    scope: Some("actor:bob".to_string()),
                    tags: vec!["hvac".to_string()],
                    entities: vec!["hvac-panel".to_string()],
                    routes: vec!["/house/assets/hvac-panel".to_string()],
                    pointer_uri: None,
                    links: vec![],
                },
            ],
            source: Some("test".to_string()),
        })
        .await
        .unwrap();

    // Ensure reindex resolves bidirectional edges when entity was created alongside pointer
    let _ = engine.reindex(false).await.unwrap();

    // Assemble as actor:alice with strict token budget & spatial context
    let resp = engine
        .assemble(&AssembleRequest {
            query: "What filter does this HVAC unit need?".to_string(),
            app_context: Some(AppContextHint {
                route: "/house/assets/hvac-panel".to_string(),
                page_label: "House Asset Detail".to_string(),
                entity: Some(AppContextEntityHint {
                    kind: "house_asset".to_string(),
                    id: "hvac-panel".to_string(),
                    label: "Main HVAC Panel".to_string(),
                    subtitle: Some("Utility Room".to_string()),
                    metadata: BTreeMap::new(),
                }),
            }),
            active_entities: vec![],
            scope: Some("actor:alice".to_string()),
            token_budget: Some(320),
            max_hops: Some(2),
            limit: Some(10),
        })
        .await
        .unwrap();

    assert!(resp.tokens_used <= 320);
    assert!(resp.dossier.contains("<memory_bank "));
    assert!(resp.dossier.contains("<spatial_focus "));
    assert!(!resp.items.is_empty());
    // Scope isolation: actor:bob's private memory must never appear for actor:alice
    assert!(!resp.items.iter().any(|i| i.id == "fact:bob-private-pref"));
    assert!(!resp.dossier.contains("Bob prefers"));

    // Pointer resolved via MockPointerResolver
    assert!(resp.pointers.iter().any(|p| {
        p.uri == "pointer://house/asset/hvac-panel"
            && p.resolved_summary
                .as_deref()
                .is_some_and(|s| s.contains("filter delta-P nominal"))
    }));

    // Verify salience & access_count were reinforced on recalled item
    let reinforced = engine
        .get_memory("fact:furnace-filter-spec", Some("actor:alice"))
        .await
        .unwrap();
    assert!(reinforced.access_count >= 1);
    assert!(reinforced.salience > 0.75);

    // Offline fallback test: simulate a note previously embedded with a mismatched remote embedder
    // (1536d) and verify offline query still retrieves it via local_embedding_blob!
    let db_path = engine.db_path().to_path_buf();
    drop(engine);
    {
        let store = sentinel_memory_bank::store::MemoryStore::open(&db_path, 2).unwrap();
        let fake_remote = vec![0.1f32; 1536];
        let fake_blob = sentinel_memory_bank::embed::encode_f32_le(&fake_remote);
        store
            .run(move |conn| {
                use diesel::RunQueryDsl;
                use diesel::sql_types::Binary;
                diesel::sql_query(
                    "UPDATE memory_nodes
                     SET embedder_id = 'remote:text-embedding-3-small',
                         embedding_dim = 1536,
                         embedding_blob = ?1
                     WHERE id = 'fact:furnace-filter-spec'",
                )
                .bind::<Binary, _>(&fake_blob)
                .execute(conn)?;
                Ok(())
            })
            .await
            .unwrap();
    }
    let offline_engine = MemoryBankEngine::open(MemoryBankConfig::for_vault(dir.path()))
        .await
        .unwrap();
    let offline_asm = offline_engine
        .assemble(&AssembleRequest {
            query: "MERV-11 pleated air filter".to_string(),
            app_context: None,
            active_entities: vec![],
            scope: Some("actor:alice".to_string()),
            token_budget: Some(1200),
            max_hops: Some(2),
            limit: Some(10),
        })
        .await
        .unwrap();
    assert!(
        offline_asm
            .items
            .iter()
            .any(|i| i.id == "fact:furnace-filter-spec"),
        "offline local_embedding_blob fallback must still retrieve remote-embedded notes"
    );
}

#[tokio::test]
async fn ingest_merges_similar_and_supersedes_contradictions_while_protecting_pinned() {
    let dir = TempDir::new().unwrap();
    let engine = MemoryBankEngine::open(MemoryBankConfig::for_vault(dir.path()))
        .await
        .unwrap();

    // 1. Initial active fact
    let r1 = engine
        .ingest(&IngestRequest {
            user_text: "Remember that the garage furnace filter size is 16x25x1.".to_string(),
            assistant_text: None,
            app_context: None,
            scope: Some("household".to_string()),
            explicit_items: vec![IngestCandidate {
                id: Some("fact:garage-furnace-filter".to_string()),
                title: "Garage Furnace Filter Size".to_string(),
                content: "The garage furnace filter size is 16x25x1.".to_string(),
                kind: MemoryKind::Fact,
                trust_tier: Some(TrustTier::Verified),
                salience: Some(0.70),
                confidence: Some(0.82),
                pinned: Some(false),
                authoritative: Some(false),
                scope: Some("household".to_string()),
                tags: vec!["hvac".to_string()],
                entities: vec!["garage-furnace".to_string()],
                routes: vec![],
                pointer_uri: None,
                links: vec![],
            }],
            source: None,
        })
        .await
        .unwrap();
    assert_eq!(r1.created, vec!["fact:garage-furnace-filter"]);

    // 2. Identical/reinforcing ingestion merges instead of duplicating
    let r2 = engine
        .ingest(&IngestRequest {
            user_text: String::new(),
            assistant_text: None,
            app_context: None,
            scope: Some("household".to_string()),
            explicit_items: vec![IngestCandidate {
                id: Some("fact:garage-furnace-filter".to_string()),
                title: "Garage Furnace Filter Size".to_string(),
                content: "The garage furnace filter size is 16x25x1.".to_string(),
                kind: MemoryKind::Fact,
                trust_tier: Some(TrustTier::Verified),
                salience: None,
                confidence: None,
                pinned: None,
                authoritative: None,
                scope: None,
                tags: vec!["maintenance".to_string()],
                entities: vec!["garage-furnace".to_string()],
                routes: vec![],
                pointer_uri: None,
                links: vec![],
            }],
            source: None,
        })
        .await
        .unwrap();
    assert!(r2.created.is_empty());
    assert_eq!(r2.updated, vec!["fact:garage-furnace-filter"]);

    // 3. Contradiction supersedes the unpinned note
    let r3 = engine
        .ingest(&IngestRequest {
            user_text: "Actually the garage furnace filter size changed to 20x25x4.".to_string(),
            assistant_text: None,
            app_context: None,
            scope: Some("household".to_string()),
            explicit_items: vec![IngestCandidate {
                id: None,
                title: "Garage Furnace Filter Size".to_string(),
                content: "Actually the garage furnace filter size changed to 20x25x4.".to_string(),
                kind: MemoryKind::Fact,
                trust_tier: Some(TrustTier::Verified),
                salience: None,
                confidence: None,
                pinned: None,
                authoritative: None,
                scope: None,
                tags: vec!["hvac".to_string()],
                entities: vec!["garage-furnace".to_string()],
                routes: vec![],
                pointer_uri: None,
                links: vec![],
            }],
            source: None,
        })
        .await
        .unwrap();
    assert_eq!(r3.superseded, vec!["fact:garage-furnace-filter"]);
    assert_eq!(r3.created.len(), 1);

    let old_note = engine
        .get_memory("fact:garage-furnace-filter", None)
        .await
        .unwrap();
    assert_eq!(old_note.status, MemoryStatus::Superseded);
    assert_eq!(
        old_note.superseded_by.as_deref(),
        Some(r3.created[0].as_str())
    );

    // Old superseded note must NOT appear in active Librarian assembly
    let assembled = engine
        .assemble(&AssembleRequest {
            query: "garage furnace filter size".to_string(),
            app_context: None,
            active_entities: vec![],
            scope: None,
            token_budget: Some(1200),
            max_hops: Some(2),
            limit: Some(10),
        })
        .await
        .unwrap();
    assert!(
        !assembled
            .items
            .iter()
            .any(|i| i.id == "fact:garage-furnace-filter")
    );
    assert!(assembled.items.iter().any(|i| i.id == r3.created[0]));

    // 4. Protected (pinned/authoritative) note must NOT be auto-superseded
    engine.pin_memory(&r3.created[0], true, None).await.unwrap();
    let r4 = engine
        .ingest(&IngestRequest {
            user_text: "Actually the garage furnace filter size changed to 14x20x1.".to_string(),
            assistant_text: None,
            app_context: None,
            scope: Some("household".to_string()),
            explicit_items: vec![IngestCandidate {
                id: None,
                title: "Garage Furnace Filter Size".to_string(),
                content: "Actually the garage furnace filter size changed to 14x20x1.".to_string(),
                kind: MemoryKind::Fact,
                trust_tier: Some(TrustTier::Verified),
                salience: None,
                confidence: None,
                pinned: None,
                authoritative: None,
                scope: None,
                tags: vec!["hvac".to_string()],
                entities: vec!["garage-furnace".to_string()],
                routes: vec![],
                pointer_uri: None,
                links: vec![],
            }],
            source: None,
        })
        .await
        .unwrap();
    assert!(r4.superseded.is_empty());
    let still_pinned = engine.get_memory(&r3.created[0], None).await.unwrap();
    assert_eq!(still_pinned.status, MemoryStatus::Pinned);
    let draft = engine.get_memory(&r4.created[0], None).await.unwrap();
    assert_eq!(draft.trust_tier, TrustTier::AgentDraft);
}

#[tokio::test]
async fn sleep_cycle_dry_run_idempotent_decay_safe_archive_and_restore() {
    let dir = TempDir::new().unwrap();
    let vault = dir.path();

    // Pre-seed old notes directly in the vault before opening engine so timestamps reflect age.
    std::fs::create_dir_all(vault.join("episodes")).unwrap();
    std::fs::create_dir_all(vault.join("facts")).unwrap();

    let old_ts =
        (Utc::now() - ChronoDuration::days(15)).to_rfc3339_opts(chrono::SecondsFormat::Secs, true);
    let stale_ep_ts =
        (Utc::now() - ChronoDuration::days(35)).to_rfc3339_opts(chrono::SecondsFormat::Secs, true);

    let decaying_episode = MemoryNote {
        id: "episode:transient-ping-spike".to_string(),
        rel_path: "episodes/transient-ping-spike.md".to_string(),
        title: "Transient WAN Latency Spike".to_string(),
        kind: MemoryKind::Episode,
        status: MemoryStatus::Active,
        trust_tier: TrustTier::Observed,
        salience: 0.30,
        confidence: 0.70,
        access_count: 0,
        pinned: false,
        authoritative: false,
        scope: "household".to_string(),
        tags: vec!["network".to_string()],
        entities: vec!["wan".to_string()],
        routes: vec![],
        pointer_uri: None,
        superseded_by: None,
        archive_reason: None,
        archived_at: None,
        last_accessed_at: Some(stale_ep_ts.clone()),
        last_decayed_at: None,
        created_at: stale_ep_ts.clone(),
        updated_at: stale_ep_ts,
        links: vec![],
        body: "Brief 40ms latency jitter observed at midnight.".to_string(),
        extra: BTreeMap::new(),
    };
    write_note_file(vault, &decaying_episode).unwrap();

    let pinned_fact = MemoryNote {
        id: "fact:breaker-panel-main".to_string(),
        rel_path: "facts/breaker-panel-main.md".to_string(),
        title: "Main Breaker Panel Rating".to_string(),
        kind: MemoryKind::Fact,
        status: MemoryStatus::Pinned,
        trust_tier: TrustTier::Authoritative,
        salience: 0.40,
        confidence: 0.99,
        access_count: 0,
        pinned: true,
        authoritative: true,
        scope: "household".to_string(),
        tags: vec!["electrical".to_string()],
        entities: vec!["elec-main".to_string()],
        routes: vec![],
        pointer_uri: None,
        superseded_by: None,
        archive_reason: None,
        archived_at: None,
        last_accessed_at: Some(old_ts.clone()),
        last_decayed_at: None,
        created_at: old_ts.clone(),
        updated_at: old_ts.clone(),
        links: vec![],
        body: "Main service panel is 200A copper bus.".to_string(),
        extra: BTreeMap::new(),
    };
    write_note_file(vault, &pinned_fact).unwrap();

    let noise_fact = MemoryNote {
        id: "fact:tiny-noise".to_string(),
        rel_path: "facts/tiny-noise.md".to_string(),
        title: "Noise".to_string(),
        kind: MemoryKind::Fact,
        status: MemoryStatus::Active,
        trust_tier: TrustTier::Unverified,
        salience: 0.45,
        confidence: 0.40,
        access_count: 0,
        pinned: false,
        authoritative: false,
        scope: "household".to_string(),
        tags: vec![],
        entities: vec![],
        routes: vec![],
        pointer_uri: None,
        superseded_by: None,
        archive_reason: None,
        archived_at: None,
        last_accessed_at: Some(old_ts.clone()),
        last_decayed_at: None,
        created_at: old_ts.clone(),
        updated_at: old_ts,
        links: vec![],
        body: "ok test".to_string(),
        extra: BTreeMap::new(),
    };
    write_note_file(vault, &noise_fact).unwrap();

    let engine = MemoryBankEngine::open(MemoryBankConfig::for_vault(vault))
        .await
        .unwrap();

    // 1. Dry-run must perform ZERO writes
    let dry = engine
        .sleep_cycle(&SleepCycleRequest {
            dry_run: Some(true),
            trigger_source: Some("manual".to_string()),
        })
        .await
        .unwrap();
    assert!(dry.dry_run);
    assert!(dry.archived_count >= 2);
    assert!(vault.join("episodes/transient-ping-spike.md").exists());
    assert!(vault.join("facts/tiny-noise.md").exists());
    assert!(!vault.join(&dry.digest_rel_path).exists());
    assert_eq!(engine.maintenance_runs(10).await.unwrap().runs.len(), 0);

    // 2. Real sleep cycle moves eligible notes to archive/YYYY-MM/, spares pinned/authoritative, writes digest
    let live = engine
        .sleep_cycle(&SleepCycleRequest {
            dry_run: Some(false),
            trigger_source: Some("manual".to_string()),
        })
        .await
        .unwrap();
    assert!(!live.dry_run);
    assert_eq!(live.archived_count, 2);
    assert!(!vault.join("episodes/transient-ping-spike.md").exists());
    assert!(!vault.join("facts/tiny-noise.md").exists());
    assert!(vault.join(&live.digest_rel_path).exists());
    for item in &live.archived_items {
        assert!(item.rel_path.starts_with("archive/"));
        assert!(vault.join(&item.rel_path).exists());
    }

    // Pinned/authoritative remained untouched
    let spared = engine
        .get_memory("fact:breaker-panel-main", None)
        .await
        .unwrap();
    assert_eq!(spared.status, MemoryStatus::Pinned);
    assert!((spared.salience - 0.40).abs() < 1e-6);

    // 3. Idempotent on same day: repeating sleep-cycle does NOT decay again
    let repeat = engine
        .sleep_cycle(&SleepCycleRequest {
            dry_run: Some(false),
            trigger_source: Some("manual".to_string()),
        })
        .await
        .unwrap();
    assert_eq!(repeat.decayed_count, 0);
    assert_eq!(repeat.archived_count, 0);

    // 4. Archived note excluded from active retrieval & FTS, then restored cleanly
    let archived_search = engine
        .assemble(&AssembleRequest {
            query: "Transient WAN Latency Spike".to_string(),
            app_context: None,
            active_entities: vec![],
            scope: None,
            token_budget: Some(1200),
            max_hops: Some(2),
            limit: Some(10),
        })
        .await
        .unwrap();
    assert!(
        !archived_search
            .items
            .iter()
            .any(|i| i.id == "episode:transient-ping-spike")
    );

    let restored = engine
        .restore_memory("episode:transient-ping-spike", false, None)
        .await
        .unwrap();
    assert_eq!(restored.status, MemoryStatus::Active);
    assert!(restored.rel_path.starts_with("episodes/"));
    assert!(restored.archive_reason.is_none());
    assert!(vault.join(&restored.rel_path).exists());

    let restored_search = engine
        .list_memories(&MemoryListQuery {
            q: Some("latency jitter".to_string()),
            ..Default::default()
        })
        .await
        .unwrap();
    assert!(
        restored_search
            .memories
            .iter()
            .any(|m| m.id == "episode:transient-ping-spike")
    );
}

#[tokio::test]
async fn rest_endpoints_bearer_auth_and_streamable_mcp_session_work_end_to_end() {
    let dir = TempDir::new().unwrap();
    let mut cfg = MemoryBankConfig::for_vault(dir.path());
    cfg.auth_token = Some("test-bearer-secret-123".to_string());

    let engine = MemoryBankEngine::open_with_resolver(cfg, Arc::new(MockPointerResolver))
        .await
        .unwrap();
    let router = build_router(engine);

    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    let server_task = tokio::spawn(async move {
        axum::serve(listener, router).await.unwrap();
    });

    let base = format!("http://{addr}");
    let client = reqwest::Client::new();

    // 1. /v1/health is unauthenticated and reports auth_required: true
    let health_resp = client
        .get(format!("{base}/v1/health"))
        .send()
        .await
        .unwrap();
    assert_eq!(health_resp.status(), reqwest::StatusCode::OK);
    let health_json: Value = health_resp.json().await.unwrap();
    assert_eq!(health_json["ok"], true);
    assert_eq!(health_json["auth_required"], true);

    // 2. Protected REST and /mcp reject missing/invalid tokens with 401
    let unauth_mem = client
        .get(format!("{base}/v1/memories"))
        .send()
        .await
        .unwrap();
    assert_eq!(unauth_mem.status(), reqwest::StatusCode::UNAUTHORIZED);

    let bad_tok_mcp = client
        .post(format!("{base}/mcp"))
        .bearer_auth("wrong-token")
        .header("Accept", "application/json, text/event-stream")
        .json(&json!({
            "jsonrpc": "2.0",
            "id": 1,
            "method": "initialize",
            "params": {
                "protocolVersion": "2025-03-26",
                "capabilities": {},
                "clientInfo": { "name": "test-client", "version": "0.1.0" }
            }
        }))
        .send()
        .await
        .unwrap();
    assert_eq!(bad_tok_mcp.status(), reqwest::StatusCode::UNAUTHORIZED);

    let token = "test-bearer-secret-123";

    // 3. Streamable HTTP MCP session: initialize -> initialized -> tools/list -> tools/call (all 6 tools!)
    let init_resp = client
        .post(format!("{base}/mcp"))
        .bearer_auth(token)
        .header("Accept", "application/json, text/event-stream")
        .json(&json!({
            "jsonrpc": "2.0",
            "id": 1,
            "method": "initialize",
            "params": {
                "protocolVersion": "2025-03-26",
                "capabilities": {},
                "clientInfo": { "name": "test-client", "version": "0.1.0" }
            }
        }))
        .send()
        .await
        .unwrap();
    assert_eq!(init_resp.status(), reqwest::StatusCode::OK);
    let session_id = init_resp
        .headers()
        .get("mcp-session-id")
        .expect("missing Mcp-Session-Id header from initialize")
        .to_str()
        .unwrap()
        .to_string();

    let notif_resp = client
        .post(format!("{base}/mcp"))
        .bearer_auth(token)
        .header("Accept", "application/json, text/event-stream")
        .header("mcp-session-id", &session_id)
        .json(&json!({
            "jsonrpc": "2.0",
            "method": "notifications/initialized"
        }))
        .send()
        .await
        .unwrap();
    assert!(notif_resp.status().is_success());

    let list_resp = client
        .post(format!("{base}/mcp"))
        .bearer_auth(token)
        .header("Accept", "application/json, text/event-stream")
        .header("mcp-session-id", &session_id)
        .json(&json!({
            "jsonrpc": "2.0",
            "id": 2,
            "method": "tools/list",
            "params": {}
        }))
        .send()
        .await
        .unwrap();
    assert_eq!(list_resp.status(), reqwest::StatusCode::OK);
    let list_text = list_resp.text().await.unwrap();
    let list_json = parse_mcp_body(&list_text);
    let tool_names: Vec<String> = list_json["result"]["tools"]
        .as_array()
        .unwrap()
        .iter()
        .map(|t| t["name"].as_str().unwrap().to_string())
        .collect();
    for expected in [
        "memory_assemble",
        "memory_remember",
        "memory_search",
        "memory_resolve_pointer",
        "memory_review_archive",
        "memory_restore",
    ] {
        assert!(
            tool_names.iter().any(|n| n == expected),
            "missing MCP tool {expected} in {tool_names:?}"
        );
    }

    // Call memory_remember via MCP (creates pointer note)
    let rem_resp = mcp_call(
        &client,
        &base,
        token,
        &session_id,
        3,
        "memory_remember",
        json!({
            "title": "HVAC Asset Pointer",
            "content": "Pointer to main HVAC panel asset in utility room.",
            "kind": "pointer",
            "tags": ["hvac"],
            "entities": ["hvac-panel"],
            "routes": ["/house/assets/hvac-panel"],
            "pointer_uri": "pointer://house/asset/hvac-panel",
            "scope": "household"
        }),
    )
    .await;
    assert_eq!(rem_resp["result"]["isError"], false);

    // Call memory_assemble via MCP
    let asm_resp = mcp_call(
        &client,
        &base,
        token,
        &session_id,
        4,
        "memory_assemble",
        json!({
            "query": "HVAC asset",
            "route": "/house/assets/hvac-panel",
            "entity_id": "hvac-panel",
            "scope": "actor:alice"
        }),
    )
    .await;
    assert_eq!(asm_resp["result"]["isError"], false);
    let asm_text = asm_resp["result"]["content"][0]["text"].as_str().unwrap();
    assert!(asm_text.contains("pointer://house/asset/hvac-panel"));

    // Call memory_search via MCP
    let srch_resp = mcp_call(
        &client,
        &base,
        token,
        &session_id,
        5,
        "memory_search",
        json!({ "query": "HVAC", "scope": "actor:alice" }),
    )
    .await;
    assert_eq!(srch_resp["result"]["isError"], false);

    // Call memory_resolve_pointer via MCP
    let ptr_resp = mcp_call(
        &client,
        &base,
        token,
        &session_id,
        6,
        "memory_resolve_pointer",
        json!({ "uri": "pointer://house/asset/hvac-panel", "scope": "actor:alice" }),
    )
    .await;
    assert_eq!(ptr_resp["result"]["isError"], false);
    let ptr_text = ptr_resp["result"]["content"][0]["text"].as_str().unwrap();
    assert!(ptr_text.contains("filter delta-P nominal"));

    // Call memory_review_archive via MCP
    let rev_resp = mcp_call(
        &client,
        &base,
        token,
        &session_id,
        7,
        "memory_review_archive",
        json!({ "limit": 10 }),
    )
    .await;
    assert_eq!(rev_resp["result"]["isError"], false);

    // Exercise REST endpoints with Bearer auth
    let graph_resp = client
        .get(format!("{base}/v1/graph"))
        .bearer_auth(token)
        .send()
        .await
        .unwrap();
    assert_eq!(graph_resp.status(), reqwest::StatusCode::OK);
    let graph_json: Value = graph_resp.json().await.unwrap();
    assert!(!graph_json["nodes"].as_array().unwrap().is_empty());

    let node_id = graph_json["nodes"][0]["id"].as_str().unwrap();
    let nbr_resp = client
        .get(format!("{base}/v1/graph/neighborhood/{node_id}?hops=1"))
        .bearer_auth(token)
        .send()
        .await
        .unwrap();
    assert_eq!(nbr_resp.status(), reqwest::StatusCode::OK);

    let runs_resp = client
        .get(format!("{base}/v1/maintenance/runs"))
        .bearer_auth(token)
        .send()
        .await
        .unwrap();
    assert_eq!(runs_resp.status(), reqwest::StatusCode::OK);

    let reindex_resp = client
        .post(format!("{base}/v1/reindex"))
        .bearer_auth(token)
        .json(&json!({ "force": false }))
        .send()
        .await
        .unwrap();
    assert_eq!(reindex_resp.status(), reqwest::StatusCode::OK);

    // Archive via sleep cycle after creating a noise note and test memory_restore over MCP + REST
    let ingest_noise = client
        .post(format!("{base}/v1/ingest"))
        .bearer_auth(token)
        .json(&json!({
            "user_text": "",
            "explicit_items": [{
                "id": "fact:rest-restore-test",
                "title": "Restorable Note",
                "content": "Temporary HVAC log note to archive and restore.",
                "kind": "fact",
                "trust_tier": "observed",
                "salience": 0.10,
                "scope": "household"
            }]
        }))
        .send()
        .await
        .unwrap();
    assert_eq!(ingest_noise.status(), reqwest::StatusCode::OK);

    let sleep_resp = client
        .post(format!("{base}/v1/maintenance/sleep-cycle"))
        .bearer_auth(token)
        .json(&json!({ "dry_run": false }))
        .send()
        .await
        .unwrap();
    assert_eq!(sleep_resp.status(), reqwest::StatusCode::OK);

    let archive_resp = client
        .get(format!("{base}/v1/archive"))
        .bearer_auth(token)
        .send()
        .await
        .unwrap();
    let archive_json: Value = archive_resp.json().await.unwrap();
    assert!(
        archive_json["items"]
            .as_array()
            .unwrap()
            .iter()
            .any(|i| i["id"] == "fact:rest-restore-test")
    );

    // Call memory_restore via MCP
    let rest_mcp = mcp_call(
        &client,
        &base,
        token,
        &session_id,
        8,
        "memory_restore",
        json!({ "id": "fact:rest-restore-test", "pin": true }),
    )
    .await;
    assert_eq!(rest_mcp["result"]["isError"], false);

    let restored_get = client
        .get(format!("{base}/v1/memories/fact:rest-restore-test"))
        .bearer_auth(token)
        .send()
        .await
        .unwrap();
    assert_eq!(restored_get.status(), reqwest::StatusCode::OK);
    let restored_json: Value = restored_get.json().await.unwrap();
    assert_eq!(restored_json["status"], "pinned");

    server_task.abort();
}

async fn mcp_call(
    client: &reqwest::Client,
    base: &str,
    token: &str,
    session_id: &str,
    id: u64,
    tool_name: &str,
    arguments: Value,
) -> Value {
    let resp = client
        .post(format!("{base}/mcp"))
        .bearer_auth(token)
        .header("Accept", "application/json, text/event-stream")
        .header("mcp-session-id", session_id)
        .json(&json!({
            "jsonrpc": "2.0",
            "id": id,
            "method": "tools/call",
            "params": {
                "name": tool_name,
                "arguments": arguments
            }
        }))
        .send()
        .await
        .unwrap();
    assert_eq!(resp.status(), reqwest::StatusCode::OK);
    let body = resp.text().await.unwrap();
    parse_mcp_body(&body)
}

fn parse_mcp_body(raw: &str) -> Value {
    let trimmed = raw.trim();
    if trimmed.starts_with('{') {
        return serde_json::from_str(trimmed).unwrap();
    }
    for line in trimmed.lines() {
        if let Some(data) = line.strip_prefix("data:") {
            let payload = data.trim();
            if !payload.is_empty() && payload != "[DONE]" {
                return serde_json::from_str(payload).unwrap();
            }
        }
    }
    panic!("unexpected MCP response format: {raw}");
}

#[tokio::test]
async fn restored_aged_note_is_not_immediately_re_archived_on_next_sleep_cycle() {
    let dir = TempDir::new().unwrap();
    let vault = dir.path();
    std::fs::create_dir_all(vault.join("archive/2026-12")).unwrap();

    let old_ts =
        (Utc::now() - ChronoDuration::days(40)).to_rfc3339_opts(chrono::SecondsFormat::Secs, true);
    let archived_ts =
        (Utc::now() - ChronoDuration::days(18)).to_rfc3339_opts(chrono::SecondsFormat::Secs, true);
    let previously_archived = MemoryNote {
        id: "fact:aged-restorable".to_string(),
        rel_path: "archive/2026-12/aged-restorable.md".to_string(),
        title: "Aged Restorable Fact".to_string(),
        kind: MemoryKind::Fact,
        status: MemoryStatus::Archived,
        trust_tier: TrustTier::Observed,
        salience: 0.12,
        confidence: 0.85,
        access_count: 0,
        pinned: false,
        authoritative: false,
        scope: "household".to_string(),
        tags: vec!["maintenance".to_string()],
        entities: vec![],
        routes: vec![],
        pointer_uri: None,
        superseded_by: None,
        archive_reason: Some("low_salience_decay".to_string()),
        archived_at: Some(archived_ts.clone()),
        last_accessed_at: None,
        last_decayed_at: Some(archived_ts),
        created_at: old_ts.clone(),
        updated_at: old_ts,
        links: vec![],
        body: "Old sump pump float switch inspection note.".to_string(),
        extra: BTreeMap::new(),
    };
    write_note_file(vault, &previously_archived).unwrap();

    let engine = MemoryBankEngine::open(MemoryBankConfig::for_vault(vault))
        .await
        .unwrap();

    // User restores a note archived in a prior day's sleep cycle back to active.
    let restored = engine
        .restore_memory("fact:aged-restorable", false, None)
        .await
        .unwrap();
    assert_eq!(restored.status, MemoryStatus::Active);

    // The next nightly sleep cycle must NOT immediately decay and re-archive a freshly restored note.
    let s_next = engine
        .sleep_cycle(&SleepCycleRequest {
            dry_run: Some(false),
            trigger_source: Some("manual".to_string()),
        })
        .await
        .unwrap();
    assert!(
        !s_next
            .archived_items
            .iter()
            .any(|i| i.id == "fact:aged-restorable"),
        "freshly restored note should not be immediately re-archived: {s_next:?}"
    );
    let after = engine
        .get_memory("fact:aged-restorable", None)
        .await
        .unwrap();
    assert_eq!(after.status, MemoryStatus::Active);
}

#[tokio::test]
async fn ingest_cannot_overwrite_or_mutate_pinned_or_authoritative_notes_without_digits() {
    let dir = TempDir::new().unwrap();
    let engine = MemoryBankEngine::open(MemoryBankConfig::for_vault(dir.path()))
        .await
        .unwrap();

    engine
        .ingest(&IngestRequest {
            user_text: String::new(),
            assistant_text: None,
            app_context: None,
            scope: Some("household".to_string()),
            explicit_items: vec![IngestCandidate {
                id: Some("fact:guest-wifi-secret".to_string()),
                title: "Guest WiFi Password".to_string(),
                content: "The guest wifi password is BlueSkyMountain.".to_string(),
                kind: MemoryKind::Fact,
                trust_tier: Some(TrustTier::Authoritative),
                salience: Some(0.90),
                confidence: Some(0.99),
                pinned: Some(true),
                authoritative: Some(true),
                scope: Some("household".to_string()),
                tags: vec!["network".to_string()],
                entities: vec!["wifi".to_string()],
                routes: vec![],
                pointer_uri: None,
                links: vec![],
            }],
            source: Some("explicit".to_string()),
        })
        .await
        .unwrap();

    // Non-numeric conflicting ingest against pinned + authoritative note must NOT overwrite/append its body.
    let res = engine
        .ingest(&IngestRequest {
            user_text: String::new(),
            assistant_text: None,
            app_context: None,
            scope: Some("household".to_string()),
            explicit_items: vec![IngestCandidate {
                id: Some("fact:guest-wifi-secret".to_string()),
                title: "Guest WiFi Password".to_string(),
                content: "The guest wifi password is RedOceanValley.".to_string(),
                kind: MemoryKind::Fact,
                trust_tier: Some(TrustTier::Observed),
                salience: None,
                confidence: None,
                pinned: None,
                authoritative: None,
                scope: Some("household".to_string()),
                tags: vec![],
                entities: vec!["wifi".to_string()],
                routes: vec![],
                pointer_uri: None,
                links: vec![],
            }],
            source: Some("chat_turn".to_string()),
        })
        .await
        .unwrap();

    assert!(res.superseded.is_empty());
    let protected = engine
        .get_memory("fact:guest-wifi-secret", None)
        .await
        .unwrap();
    assert_eq!(protected.status, MemoryStatus::Pinned);
    assert_eq!(
        protected.body,
        "The guest wifi password is BlueSkyMountain."
    );
}

#[tokio::test]
async fn actor_scoped_ingest_cannot_supersede_household_notes() {
    let dir = TempDir::new().unwrap();
    let engine = MemoryBankEngine::open(MemoryBankConfig::for_vault(dir.path()))
        .await
        .unwrap();

    engine
        .ingest(&IngestRequest {
            user_text: String::new(),
            assistant_text: None,
            app_context: None,
            scope: Some("household".to_string()),
            explicit_items: vec![IngestCandidate {
                id: Some("fact:shared-deadbolt".to_string()),
                title: "Shared Front Door Model".to_string(),
                content: "Front door deadbolt is Schlage Encode Plus 100.".to_string(),
                kind: MemoryKind::Fact,
                trust_tier: Some(TrustTier::Verified),
                salience: Some(0.85),
                confidence: Some(0.95),
                pinned: Some(false),
                authoritative: Some(false),
                scope: Some("household".to_string()),
                tags: vec!["door".to_string()],
                entities: vec!["front-door".to_string()],
                routes: vec![],
                pointer_uri: None,
                links: vec![],
            }],
            source: Some("explicit".to_string()),
        })
        .await
        .unwrap();

    // actor:alice ingesting a contradiction in her private scope must NOT supersede the shared household note
    let res = engine
        .ingest(&IngestRequest {
            user_text: "Actually the front door deadbolt is Yale Assure 200.".to_string(),
            assistant_text: None,
            app_context: None,
            scope: Some("actor:alice".to_string()),
            explicit_items: vec![IngestCandidate {
                id: None,
                title: "Shared Front Door Model".to_string(),
                content: "Actually the front door deadbolt is Yale Assure 200.".to_string(),
                kind: MemoryKind::Fact,
                trust_tier: Some(TrustTier::Verified),
                salience: None,
                confidence: None,
                pinned: None,
                authoritative: None,
                scope: Some("actor:alice".to_string()),
                tags: vec!["door".to_string()],
                entities: vec!["front-door".to_string()],
                routes: vec![],
                pointer_uri: None,
                links: vec![],
            }],
            source: Some("chat_turn".to_string()),
        })
        .await
        .unwrap();

    assert!(
        !res.superseded.iter().any(|id| id == "fact:shared-deadbolt"),
        "actor-scoped ingest must not supersede household note: {res:?}"
    );
    let bob_view = engine
        .get_memory("fact:shared-deadbolt", Some("actor:bob"))
        .await
        .unwrap();
    assert_eq!(bob_view.status, MemoryStatus::Active);
}
