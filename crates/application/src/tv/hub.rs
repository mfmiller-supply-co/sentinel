//! In-memory live TV node session registry, fingerprint revision counter, and SSE canvas fan-out.

use std::collections::HashMap;
use std::sync::Arc;
use std::sync::atomic::{AtomicU64, Ordering};

use chrono::{DateTime, Utc};
use tokio::sync::{RwLock, broadcast, mpsc};
use tv_protocol::{CoreToNodeMessage, DspTelemetrySnapshot};

use super::sports::SportsFeedEngine;

#[derive(Debug, Clone, Default)]
pub(crate) struct LiveNodeSession {
    pub(crate) node_id: String,
    pub(crate) tx: Option<mpsc::Sender<CoreToNodeMessage>>,
    pub(crate) telemetry: DspTelemetrySnapshot,
    pub(crate) active_hdmi_input: String,
    pub(crate) muted: bool,
    pub(crate) commercial_started_at: Option<DateTime<Utc>>,
    pub(crate) dormant_reason: Option<String>,
}

#[derive(Clone)]
pub struct TvOrchestrator {
    pub(crate) sessions: Arc<RwLock<HashMap<String, LiveNodeSession>>>,
    sports: SportsFeedEngine,
    fingerprint_rev: Arc<AtomicU64>,
    canvas_updates: broadcast::Sender<String>,
}

impl Default for TvOrchestrator {
    fn default() -> Self {
        Self::new()
    }
}

impl TvOrchestrator {
    #[must_use]
    pub fn new() -> Self {
        let (canvas_updates, _) = broadcast::channel(256);
        Self {
            sessions: Arc::new(RwLock::new(HashMap::new())),
            sports: SportsFeedEngine::new(),
            fingerprint_rev: Arc::new(AtomicU64::new(1)),
            canvas_updates,
        }
    }

    #[must_use]
    pub fn sports(&self) -> &SportsFeedEngine {
        &self.sports
    }

    #[must_use]
    pub fn subscribe_canvas_updates(&self) -> broadcast::Receiver<String> {
        self.canvas_updates.subscribe()
    }

    pub fn notify_canvas(&self, room_slug: &str) {
        let _ = self
            .canvas_updates
            .send(room_slug.trim().to_ascii_lowercase());
    }

    pub async fn register_node_sender(
        &self,
        room_slug: &str,
        node_id: &str,
        primary_hdmi: &str,
        tx: mpsc::Sender<CoreToNodeMessage>,
    ) {
        let slug = room_slug.trim().to_ascii_lowercase();
        let mut guard = self.sessions.write().await;
        let entry = guard.entry(slug.clone()).or_default();
        entry.node_id = node_id.to_string();
        entry.tx = Some(tx);
        if entry.active_hdmi_input.is_empty() {
            entry.active_hdmi_input = primary_hdmi.to_string();
        }
        drop(guard);
        self.notify_canvas(&slug);
    }

    pub async fn unregister_node_sender(&self, room_slug: &str, node_id: &str) {
        let slug = room_slug.trim().to_ascii_lowercase();
        let mut guard = self.sessions.write().await;
        if let Some(entry) = guard.get_mut(&slug)
            && entry.node_id == node_id
        {
            entry.tx = None;
        }
        drop(guard);
        self.notify_canvas(&slug);
    }

    pub async fn send_to_room(&self, room_slug: &str, msg: CoreToNodeMessage) -> bool {
        let slug = room_slug.trim().to_ascii_lowercase();
        let tx = {
            let guard = self.sessions.read().await;
            guard.get(&slug).and_then(|s| s.tx.clone())
        };
        tx.is_some_and(|sender| sender.try_send(msg).is_ok())
    }

    pub async fn broadcast_to_all_nodes(
        &self,
        msg: CoreToNodeMessage,
        exclude_room: Option<&str>,
    ) -> usize {
        let targets: Vec<mpsc::Sender<CoreToNodeMessage>> = {
            let guard = self.sessions.read().await;
            guard
                .iter()
                .filter(|(slug, _)| {
                    exclude_room
                        .map(|ex| !slug.eq_ignore_ascii_case(ex))
                        .unwrap_or(true)
                })
                .filter_map(|(_, sess)| sess.tx.clone())
                .collect()
        };
        let mut sent = 0usize;
        for tx in targets {
            if tx.try_send(msg.clone()).is_ok() {
                sent += 1;
            }
        }
        sent
    }

    pub fn next_fingerprint_revision(&self) -> u64 {
        self.fingerprint_rev.fetch_add(1, Ordering::Relaxed) + 1
    }

    #[must_use]
    pub fn current_fingerprint_revision(&self) -> u64 {
        self.fingerprint_rev.load(Ordering::Relaxed)
    }
}
