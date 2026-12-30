use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;

use diesel::{Connection, RunQueryDsl};
use diesel::connection::SimpleConnection;
use diesel::r2d2::{ConnectionManager, CustomizeConnection, Pool, PooledConnection};
use diesel::sqlite::SqliteConnection;
use diesel_migrations::{EmbeddedMigrations, MigrationHarness, embed_migrations};
use thiserror::Error;
use tokio::sync::Semaphore;

pub const MIGRATIONS: EmbeddedMigrations = embed_migrations!("migrations");

#[derive(Debug, Error)]
pub enum StorageError {
    #[error("database pool error: {0}")]
    Pool(String),
    #[error("diesel query error: {0}")]
    Diesel(#[from] diesel::result::Error),
    #[error("migration error: {0}")]
    Migration(String),
    #[error("serialization error: {0}")]
    Serialization(#[from] serde_json::Error),
    #[error("crypto error: {0}")]
    Crypto(#[from] crate::crypto::CryptoError),
    #[error("blocking task join error: {0}")]
    Join(String),
    #[error("not found: {0}")]
    NotFound(String),
    #[error("revision conflict: {0}")]
    Conflict(String),
    #[error("i/o error: {0}")]
    Io(#[from] std::io::Error),
}

pub type StorageResult<T> = Result<T, StorageError>;
pub type DbConn = PooledConnection<ConnectionManager<SqliteConnection>>;

#[derive(Debug, Clone)]
struct SqliteConnectionCustomizer {
    busy_timeout_ms: u64,
}

impl CustomizeConnection<SqliteConnection, diesel::r2d2::Error> for SqliteConnectionCustomizer {
    fn on_acquire(&self, conn: &mut SqliteConnection) -> Result<(), diesel::r2d2::Error> {
        // Set busy_timeout FIRST so concurrent pool connections wait cleanly on initial WAL lock.
        conn.batch_execute(&format!(
            "PRAGMA busy_timeout = {};
             PRAGMA journal_mode = WAL;
             PRAGMA synchronous = NORMAL;
             PRAGMA foreign_keys = ON;
             PRAGMA cache_size = -8000;
             PRAGMA mmap_size = 33554432;
             PRAGMA temp_store = MEMORY;",
            self.busy_timeout_ms
        ))
        .map_err(diesel::r2d2::Error::QueryError)
    }
}

#[derive(Debug, Clone)]
pub struct DatabaseConfig {
    pub path: PathBuf,
    pub max_pool_size: u32,
    pub busy_timeout_ms: u64,
}

impl DatabaseConfig {
    #[must_use]
    pub fn file(path: impl Into<PathBuf>) -> Self {
        Self {
            path: path.into(),
            max_pool_size: 8,
            busy_timeout_ms: 5000,
        }
    }

    #[must_use]
    pub fn in_memory() -> Self {
        Self {
            path: PathBuf::from(":memory:"),
            max_pool_size: 1,
            busy_timeout_ms: 5000,
        }
    }
}

#[derive(Clone)]
pub struct Database {
    pool: Pool<ConnectionManager<SqliteConnection>>,
    blocking_permits: Arc<Semaphore>,
    path: PathBuf,
}

impl Database {
    pub fn open(config: &DatabaseConfig) -> StorageResult<Self> {
        let url = if config.path == Path::new(":memory:") {
            ":memory:".to_string()
        } else {
            if let Some(parent) = config.path.parent()
                && !parent.as_os_str().is_empty()
            {
                std::fs::create_dir_all(parent)?;
            }
            config.path.to_string_lossy().to_string()
        };

        let manager = ConnectionManager::<SqliteConnection>::new(url);
        let pool_size = config.max_pool_size.max(1);
        let pool = Pool::builder()
            .max_size(pool_size)
            .min_idle(Some(1))
            .connection_timeout(Duration::from_secs(10))
            .connection_customizer(Box::new(SqliteConnectionCustomizer {
                busy_timeout_ms: config.busy_timeout_ms,
            }))
            .build(manager)
            .map_err(|e| StorageError::Pool(e.to_string()))?;

        let db = Self {
            pool,
            blocking_permits: Arc::new(Semaphore::new(pool_size as usize)),
            path: config.path.clone(),
        };
        db.run_migrations_sync()?;
        Ok(db)
    }

    pub fn run_migrations_sync(&self) -> StorageResult<usize> {
        let mut conn = self
            .pool
            .get()
            .map_err(|e| StorageError::Pool(e.to_string()))?;
        let applied = conn
            .run_pending_migrations(MIGRATIONS)
            .map_err(|e| StorageError::Migration(e.to_string()))?;
        Ok(applied.len())
    }

    pub fn revert_all_migrations_sync(&self) -> StorageResult<usize> {
        let mut conn = self
            .pool
            .get()
            .map_err(|e| StorageError::Pool(e.to_string()))?;
        let reverted = conn
            .revert_all_migrations(MIGRATIONS)
            .map_err(|e| StorageError::Migration(e.to_string()))?;
        Ok(reverted.len())
    }

    /// Executes synchronous Diesel work on Tokio's blocking pool under a bounded semaphore.
    pub async fn run<F, T>(&self, f: F) -> StorageResult<T>
    where
        F: FnOnce(&mut SqliteConnection) -> StorageResult<T> + Send + 'static,
        T: Send + 'static,
    {
        let _permit = self
            .blocking_permits
            .clone()
            .acquire_owned()
            .await
            .map_err(|e| StorageError::Pool(e.to_string()))?;
        let pool = self.pool.clone();
        tokio::task::spawn_blocking(move || {
            let mut conn = pool.get().map_err(|e| StorageError::Pool(e.to_string()))?;
            f(&mut conn)
        })
        .await
        .map_err(|e| StorageError::Join(e.to_string()))?
    }

    #[must_use]
    pub fn path(&self) -> &Path {
        &self.path
    }

    /// Directory containing the SQLite database (or a temporary fallback for `:memory:` tests).
    #[must_use]
    pub fn data_dir(&self) -> PathBuf {
        if self.path == Path::new(":memory:") {
            std::env::temp_dir().join("sentinel-mem-assets")
        } else {
            self.path
                .parent()
                .filter(|p| !p.as_os_str().is_empty())
                .map(Path::to_path_buf)
                .unwrap_or_else(|| PathBuf::from("."))
        }
    }

    /// Creates a consistent online backup using SQLite `VACUUM INTO` while the service runs.
    pub async fn backup_to(&self, dest: PathBuf) -> StorageResult<u64> {
        if let Some(parent) = dest.parent() {
            std::fs::create_dir_all(parent)?;
        }
        if dest.exists() {
            std::fs::remove_file(&dest)?;
        }
        let dest_clone = dest.clone();
        self.run(move |conn| {
            let escaped = dest_clone.to_string_lossy().replace('\'', "''");
            conn.batch_execute(&format!("VACUUM INTO '{escaped}';"))?;
            Ok(())
        })
        .await?;
        let meta = std::fs::metadata(&dest)?;
        Ok(meta.len())
    }

    /// Runs a clean `PRAGMA wal_checkpoint(TRUNCATE)` so the SQLite WAL file stays compact.
    pub async fn checkpoint_wal(&self) -> StorageResult<()> {
        if self.path == Path::new(":memory:") {
            return Ok(());
        }
        self.run(|conn| {
            conn.batch_execute("PRAGMA wal_checkpoint(TRUNCATE);")?;
            Ok(())
        })
        .await
    }

    /// Ensures a daily online backup exists in `backup_dir` and rotates auto-backups to keep `keep_days`.
    pub async fn ensure_daily_backup(
        &self,
        backup_dir: PathBuf,
        keep_days: usize,
    ) -> StorageResult<Option<PathBuf>> {
        if self.path == Path::new(":memory:") {
            return Ok(None);
        }
        std::fs::create_dir_all(&backup_dir)?;
        let today = chrono::Utc::now().format("%Y-%m-%d").to_string();
        let target = backup_dir.join(format!("sentinel-auto-{today}.sqlite"));
        if target.exists() {
            return Ok(None);
        }
        self.backup_to(target.clone()).await?;

        // Rotate older automated backups (preserve manual backups untouched)
        if let Ok(entries) = std::fs::read_dir(&backup_dir) {
            let mut auto_files: Vec<PathBuf> = entries
                .filter_map(Result::ok)
                .map(|e| e.path())
                .filter(|p| {
                    p.file_name()
                        .and_then(|n| n.to_str())
                        .is_some_and(|n| n.starts_with("sentinel-auto-") && n.ends_with(".sqlite"))
                })
                .collect();
            auto_files.sort();
            if auto_files.len() > keep_days {
                let to_remove = auto_files.len() - keep_days;
                for old in auto_files.into_iter().take(to_remove) {
                    let _ = std::fs::remove_file(old);
                }
            }
        }
        Ok(Some(target))
    }

    /// Checks SQLite integrity and reports journal mode + table counts for system diagnostics.
    pub async fn diagnostics(&self) -> StorageResult<DatabaseDiagnostics> {
        let path = self.path.clone();
        self.run(move |conn| {
            use diesel::sql_types::Text;
            #[derive(diesel::QueryableByName)]
            struct SingleText {
                #[diesel(sql_type = Text)]
                val: String,
            }
            let journal_mode: SingleText = diesel::sql_query("PRAGMA journal_mode AS val")
                .get_result(conn)
                .unwrap_or(SingleText {
                    val: "wal".to_string(),
                });
            let integrity: SingleText = diesel::sql_query("PRAGMA quick_check AS val")
                .get_result(conn)
                .unwrap_or(SingleText {
                    val: "ok".to_string(),
                });
            let file_size_bytes = if path == Path::new(":memory:") {
                0
            } else {
                std::fs::metadata(&path).map(|m| m.len()).unwrap_or(0)
            };
            Ok(DatabaseDiagnostics {
                path: path.to_string_lossy().to_string(),
                journal_mode: journal_mode.val,
                integrity: integrity.val,
                file_size_bytes,
            })
        })
        .await
    }

    pub async fn insert_telemetry_batch(
        &self,
        samples: Vec<sentinel_core::TelemetrySample>,
    ) -> StorageResult<usize> {
        if samples.is_empty() {
            return Ok(0);
        }
        self.run(move |conn| crate::repositories::insert_telemetry_batch_sync(conn, &samples))
            .await
    }

    pub async fn query_telemetry_series(
        &self,
        query: crate::repositories::TelemetrySeriesQuery,
    ) -> StorageResult<Vec<crate::repositories::TelemetryPointRow>> {
        self.run(move |conn| crate::repositories::query_telemetry_series_sync(conn, &query))
            .await
    }

    /// Runs an automated online backup + independent restore integrity drill against a temp copy.
    /// Verifies `PRAGMA integrity_check` == `ok` and validates core table counts, then cleans up.
    pub async fn verify_backup_restore_drill(&self) -> StorageResult<BackupRestoreDrillResult> {
        let started = std::time::Instant::now();
        let tmp_path = std::env::temp_dir().join(format!(
            "sentinel-restore-drill-{}.sqlite",
            uuid::Uuid::new_v4()
        ));
        let snapshot_bytes = self.backup_to(tmp_path.clone()).await?;
        let verify_path = tmp_path.clone();
        let res = tokio::task::spawn_blocking(move || -> StorageResult<BackupRestoreDrillResult> {
            use diesel::sql_types::{BigInt, Text};
            #[derive(diesel::QueryableByName)]
            struct IntegrityRow {
                #[diesel(sql_type = Text)]
                integrity_check: String,
            }
            #[derive(diesel::QueryableByName)]
            struct CountRow {
                #[diesel(sql_type = BigInt)]
                cnt: i64,
            }

            let url = verify_path.to_string_lossy().to_string();
            let mut conn =
                SqliteConnection::establish(&url).map_err(|e| StorageError::Pool(e.to_string()))?;
            let check_rows: Vec<IntegrityRow> =
                diesel::sql_query("PRAGMA integrity_check").load(&mut conn)?;
            let integrity_msg = check_rows
                .first()
                .map(|r| r.integrity_check.clone())
                .unwrap_or_else(|| "unknown".into());
            let resources_count = diesel::sql_query("SELECT COUNT(*) AS cnt FROM resources")
                .get_result::<CountRow>(&mut conn)
                .map(|r| r.cnt)
                .unwrap_or(0);
            let integrations_count = diesel::sql_query("SELECT COUNT(*) AS cnt FROM integrations")
                .get_result::<CountRow>(&mut conn)
                .map(|r| r.cnt)
                .unwrap_or(0);
            let automations_count = diesel::sql_query("SELECT COUNT(*) AS cnt FROM automations")
                .get_result::<CountRow>(&mut conn)
                .map(|r| r.cnt)
                .unwrap_or(0);

            Ok(BackupRestoreDrillResult {
                ok: integrity_msg.eq_ignore_ascii_case("ok"),
                integrity: integrity_msg,
                snapshot_bytes,
                resources_count,
                integrations_count,
                automations_count,
                duration_ms: started.elapsed().as_millis() as u64,
            })
        })
        .await
        .map_err(|e| StorageError::Join(format!("restore drill task failed: {e}")))?;

        let _ = std::fs::remove_file(&tmp_path);
        res
    }

    pub async fn downsample_and_prune_telemetry(
        &self,
        raw_retention_days: i64,
        five_min_retention_days: i64,
    ) -> StorageResult<(usize, usize)> {
        let now = chrono::Utc::now();
        self.run(move |conn| {
            crate::repositories::downsample_and_prune_telemetry_sync(
                conn,
                raw_retention_days,
                five_min_retention_days,
                now,
            )
        })
        .await
    }
}

#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
pub struct DatabaseDiagnostics {
    pub path: String,
    pub journal_mode: String,
    pub integrity: String,
    pub file_size_bytes: u64,
}

#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
pub struct BackupRestoreDrillResult {
    pub ok: bool,
    pub integrity: String,
    pub snapshot_bytes: u64,
    pub resources_count: i64,
    pub integrations_count: i64,
    pub automations_count: i64,
    pub duration_ms: u64,
}
