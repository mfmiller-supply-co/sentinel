use std::sync::atomic::{AtomicI64, Ordering};

use chrono::Utc;
use diesel::prelude::*;
use diesel::sql_types::{Double, Text};
use serde::{Deserialize, Serialize};

use crate::pool::StorageResult;
use crate::repositories::Store;

/// Minimum interval (seconds) between automatic FTS5 corpus refreshes.
const FTS_REFRESH_INTERVAL_SECS: i64 = 45;
static LAST_FTS_REFRESH_EPOCH: AtomicI64 = AtomicI64::new(0);

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct FtsSearchHit {
    pub kind: String,
    pub item_id: String,
    pub title: String,
    pub subtitle: String,
    pub snippet: String,
    pub route: String,
    pub score: f64,
    pub updated_at: String,
}

#[derive(Debug, QueryableByName)]
struct FtsHitRow {
    #[diesel(sql_type = Text)]
    kind: String,
    #[diesel(sql_type = Text)]
    item_id: String,
    #[diesel(sql_type = Text)]
    title: String,
    #[diesel(sql_type = Text)]
    subtitle: String,
    #[diesel(sql_type = Text)]
    snippet: String,
    #[diesel(sql_type = Text)]
    route: String,
    #[diesel(sql_type = Text)]
    updated_at: String,
    #[diesel(sql_type = Double)]
    rank: f64,
}

/// Converts arbitrary user input into a safe FTS5 MATCH expression with prefix matching.
/// Example: `"furnace filter 16x25!"` -> `"\"furnace\"* \"filter\"* \"16x25\"*"`
#[must_use]
pub fn build_fts5_match_query(raw: &str) -> Option<String> {
    let mut terms: Vec<String> = Vec::new();
    for token in raw.split(|c: char| !c.is_alphanumeric() && c != '_') {
        let cleaned = token.trim();
        if cleaned.len() < 2 {
            continue;
        }
        // Escape embedded quotes (defensive) and enable prefix matching
        let escaped = cleaned.replace('"', "");
        if !escaped.is_empty() {
            terms.push(format!("\"{escaped}\"*"));
        }
        if terms.len() >= 8 {
            break;
        }
    }
    if terms.is_empty() {
        None
    } else {
        Some(terms.join(" "))
    }
}

fn ensure_and_refresh_fts(
    conn: &mut SqliteConnection,
    force: bool,
) -> Result<(), diesel::result::Error> {
    diesel::sql_query(
        "CREATE VIRTUAL TABLE IF NOT EXISTS sentinel_fts_v1 USING fts5(
            kind UNINDEXED,
            item_id UNINDEXED,
            route UNINDEXED,
            updated_at UNINDEXED,
            title,
            subtitle,
            body,
            tokenize='porter unicode61'
        )",
    )
    .execute(conn)?;

    let now_epoch = Utc::now().timestamp();
    let last_epoch = LAST_FTS_REFRESH_EPOCH.load(Ordering::Acquire);
    if !force && now_epoch.saturating_sub(last_epoch) < FTS_REFRESH_INTERVAL_SECS {
        return Ok(());
    }

    conn.transaction::<_, diesel::result::Error, _>(|tx| {
        diesel::sql_query("DELETE FROM sentinel_fts_v1").execute(tx)?;

        // 1. House Manual PDF pages
        diesel::sql_query(
            "INSERT INTO sentinel_fts_v1(kind, item_id, route, updated_at, title, subtitle, body)
             SELECT
                 'manual',
                 p.id,
                 '/house/manuals',
                 p.extracted_at,
                 COALESCE(d.title, 'House Manual'),
                 'Manual · Page ' || p.page_number,
                 p.text_content
             FROM house_document_pages p
             LEFT JOIN house_documents d ON d.id = p.document_id
             WHERE length(trim(p.text_content)) > 0",
        )
        .execute(tx)?;

        // 2. House Assets & Equipment
        diesel::sql_query(
            "INSERT INTO sentinel_fts_v1(kind, item_id, route, updated_at, title, subtitle, body)
             SELECT
                 'asset',
                 a.id,
                 '/house/assets/' || a.id,
                 a.updated_at,
                 a.name,
                 trim(COALESCE(a.manufacturer, '') || ' ' || COALESCE(a.model, a.category)),
                 trim(
                     COALESCE(a.purpose, '') || ' ' ||
                     COALESCE(a.location_text, '') || ' ' ||
                     COALESCE(a.serial, '') || ' ' ||
                     COALESCE(a.sentinel_notes_json, '') || ' ' ||
                     COALESCE(a.configuration_notes_json, '')
                 )
             FROM house_assets a",
        )
        .execute(tx)?;

        // 3. House Maintenance History & Tasks
        diesel::sql_query(
            "INSERT INTO sentinel_fts_v1(kind, item_id, route, updated_at, title, subtitle, body)
             SELECT
                 'maintenance',
                 m.id,
                 '/house/assets/' || m.asset_id,
                 m.created_at,
                 COALESCE(a.name, 'Maintenance') || ' · Service',
                 COALESCE(m.provider, COALESCE(m.service_date, 'Maintenance Log')),
                 m.work_performed
             FROM house_maintenance_entries m
             LEFT JOIN house_assets a ON a.id = m.asset_id",
        )
        .execute(tx)?;

        diesel::sql_query(
            "INSERT INTO sentinel_fts_v1(kind, item_id, route, updated_at, title, subtitle, body)
             SELECT
                 'maintenance',
                 t.id,
                 '/house/assets/' || t.asset_id,
                 t.updated_at,
                 t.title,
                 COALESCE(a.name, 'Scheduled Task'),
                 COALESCE(t.description, '')
             FROM house_maintenance_tasks t
             LEFT JOIN house_assets a ON a.id = t.asset_id",
        )
        .execute(tx)?;

        // 4. Past AI Chat Messages (limit to most recent 1500 messages to keep sync <15ms)
        diesel::sql_query(
            "INSERT INTO sentinel_fts_v1(kind, item_id, route, updated_at, title, subtitle, body)
             SELECT
                 'chat',
                 m.session_id,
                 '/assistant',
                 m.created_at,
                 COALESCE(s.title, 'Sentinel AI Chat'),
                 'AI Chat · ' || m.role,
                 m.content
             FROM ai_chat_messages m
             LEFT JOIN ai_chat_sessions s ON s.id = m.session_id
             WHERE length(trim(m.content)) > 0
             ORDER BY m.created_at DESC
             LIMIT 1500",
        )
        .execute(tx)?;

        // 5. AI Household Memories
        diesel::sql_query(
            "INSERT INTO sentinel_fts_v1(kind, item_id, route, updated_at, title, subtitle, body)
             SELECT
                 'memory',
                 id,
                 '/assistant',
                 updated_at,
                 memory_key,
                 'AI Memory · ' || category,
                 content
             FROM ai_memories",
        )
        .execute(tx)?;

        // 6. RSS & Clipped Reader Articles (most recent 1500)
        diesel::sql_query(
            "INSERT INTO sentinel_fts_v1(kind, item_id, route, updated_at, title, subtitle, body)
             SELECT
                 'article',
                 id,
                 '/reader',
                 COALESCE(published_at, created_at),
                 title,
                 COALESCE(author, 'Reader Article'),
                 COALESCE(summary, '')
             FROM feed_articles
             ORDER BY created_at DESC
             LIMIT 1500",
        )
        .execute(tx)?;

        Ok(())
    })?;

    LAST_FTS_REFRESH_EPOCH.store(now_epoch, Ordering::Release);
    Ok(())
}

impl Store {
    /// Full-text BM25 search across House Manuals, Assets, Maintenance, AI Chats, Memories & Reader Articles.
    pub async fn universal_fts_search(
        &self,
        query: &str,
        limit: i64,
    ) -> StorageResult<Vec<FtsSearchHit>> {
        let Some(match_expr) = build_fts5_match_query(query) else {
            return Ok(Vec::new());
        };
        let lim = limit.clamp(1, 50);

        self.db
            .run(move |conn| {
                ensure_and_refresh_fts(conn, false)?;
                let rows: Vec<FtsHitRow> = diesel::sql_query(
                    "SELECT
                        kind,
                        item_id,
                        title,
                        subtitle,
                        snippet(sentinel_fts_v1, 6, '«', '»', '…', 22) AS snippet,
                        route,
                        updated_at,
                        bm25(sentinel_fts_v1, 0.0, 0.0, 0.0, 0.0, 5.0, 2.0, 1.0) AS rank
                     FROM sentinel_fts_v1
                     WHERE sentinel_fts_v1 MATCH ?1
                     ORDER BY rank ASC
                     LIMIT ?2",
                )
                .bind::<Text, _>(&match_expr)
                .bind::<diesel::sql_types::BigInt, _>(lim)
                .load(conn)?;

                Ok(rows
                    .into_iter()
                    .map(|r| FtsSearchHit {
                        kind: r.kind,
                        item_id: r.item_id,
                        title: r.title,
                        subtitle: r.subtitle,
                        snippet: r.snippet,
                        route: r.route,
                        score: (-r.rank * 100.0).round() / 100.0,
                        updated_at: r.updated_at,
                    })
                    .collect())
            })
            .await
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn builds_safe_fts5_prefix_queries() {
        assert_eq!(
            build_fts5_match_query("furnace filter 16x25!"),
            Some("\"furnace\"* \"filter\"* \"16x25\"*".to_string())
        );
        assert_eq!(build_fts5_match_query("  a  "), None);
        assert_eq!(
            build_fts5_match_query("what's \"hvac\"-temp?"),
            Some("\"what\"* \"hvac\"* \"temp\"*".to_string())
        );
    }
}
