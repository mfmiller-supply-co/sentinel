use std::collections::HashMap;
use std::sync::Mutex;
use std::time::{Duration, Instant};

use axum::http::{HeaderMap, HeaderValue, Method, StatusCode, header};

use sentinel_core::{ActorContext, CorrelationId, TransportKind};

use crate::{ApiError, ApiState};

pub(crate) const SESSION_COOKIE: &str = "sentinel_session";
pub(crate) const LOGIN_RATE_WINDOW: Duration = Duration::from_secs(300);
pub(crate) const LOGIN_MAX_FAILURES: usize = 8;
pub(crate) const LOGIN_IP_MAX_FAILURES: usize = 15;

/// In-memory sliding-window login brute-force limiter keyed by both
/// `ip:username` (account targeting) and `ip` alone (username spraying).
#[derive(Default)]
pub(crate) struct LoginRateLimiter {
    failures: Mutex<HashMap<String, Vec<Instant>>>,
}

impl LoginRateLimiter {
    pub(crate) fn check_with_limit(&self, key: &str, max_failures: usize) -> Result<(), u64> {
        let now = Instant::now();
        let mut map = self
            .failures
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        map.retain(|_, list| {
            list.retain(|ts| now.saturating_duration_since(*ts) < LOGIN_RATE_WINDOW);
            !list.is_empty()
        });
        if let Some(attempts) = map.get(key)
            && attempts.len() >= max_failures
            && let Some(oldest) = attempts.first()
        {
            let elapsed = now.saturating_duration_since(*oldest);
            let wait = LOGIN_RATE_WINDOW.saturating_sub(elapsed).as_secs().max(1);
            return Err(wait);
        }
        Ok(())
    }

    pub(crate) fn check(&self, key: &str) -> Result<(), u64> {
        self.check_with_limit(key, LOGIN_MAX_FAILURES)
    }

    pub(crate) fn check_login(&self, ip_key: &str, user_key: &str) -> Result<(), u64> {
        self.check_with_limit(ip_key, LOGIN_IP_MAX_FAILURES)?;
        self.check_with_limit(user_key, LOGIN_MAX_FAILURES)
    }

    pub(crate) fn record_failure(&self, key: String) {
        let now = Instant::now();
        let mut map = self
            .failures
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        let entry = map.entry(key).or_default();
        entry.retain(|ts| now.saturating_duration_since(*ts) < LOGIN_RATE_WINDOW);
        entry.push(now);
    }

    pub(crate) fn clear(&self, key: &str) {
        let mut map = self
            .failures
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        map.remove(key);
    }
}

pub(crate) fn login_rate_key(headers: &HeaderMap, username: &str) -> String {
    let client = extract_client_ip(headers).unwrap_or_else(|| "lan".to_string());
    format!("{client}:{}", username.trim().to_ascii_lowercase())
}

pub(crate) fn login_rate_keys(headers: &HeaderMap, username: &str) -> (String, String) {
    let client = extract_client_ip(headers).unwrap_or_else(|| "lan".to_string());
    let ip_key = format!("ip:{client}");
    let user_key = format!("user:{client}:{}", username.trim().to_ascii_lowercase());
    (ip_key, user_key)
}

pub(crate) async fn authenticate(
    state: &ApiState,
    headers: &HeaderMap,
    method: &Method,
) -> Result<(ActorContext, String), ApiError> {
    let corr = headers
        .get("X-Correlation-Id")
        .and_then(|v| v.to_str().ok())
        .map(str::to_string)
        .unwrap_or_else(|| CorrelationId::new().to_string());

    if let Some(bearer) = headers
        .get(header::AUTHORIZATION)
        .and_then(|v| v.to_str().ok())
        .and_then(|s| s.strip_prefix("Bearer "))
    {
        let mut actor = state
            .app
            .authenticate_bearer(bearer, TransportKind::HttpApi)
            .await
            .map_err(|e| ApiError::from_domain(e, corr.clone()))?;
        actor.client_ip = extract_client_ip(headers);
        return Ok((actor, corr));
    }

    if let Some(raw_sess) = extract_cookie(headers, SESSION_COOKIE) {
        let (mut actor, info) = state
            .app
            .authenticate_session(&raw_sess)
            .await
            .map_err(|e| ApiError::from_domain(e, corr.clone()))?;
        actor.client_ip = extract_client_ip(headers);
        let is_mutating = matches!(
            *method,
            Method::POST | Method::PUT | Method::PATCH | Method::DELETE
        );
        if is_mutating {
            let csrf = headers
                .get("X-CSRF-Token")
                .and_then(|v| v.to_str().ok())
                .unwrap_or("");
            if csrf != info.csrf_token {
                return Err(ApiError::new(
                    StatusCode::FORBIDDEN,
                    "csrf_mismatch",
                    "Missing or invalid X-CSRF-Token header".into(),
                    corr,
                ));
            }
        }
        return Ok((actor, corr));
    }

    if state.demo_mode {
        let (mut actor, _) = state
            .app
            .demo_sandbox_actor_and_session()
            .await
            .map_err(|e| ApiError::from_domain(e, corr.clone()))?;
        actor.client_ip = extract_client_ip(headers);
        return Ok((actor, corr));
    }

    Err(ApiError::new(
        StatusCode::UNAUTHORIZED,
        "unauthorized",
        "Authentication required (session cookie or Bearer token)".into(),
        corr,
    ))
}

pub(crate) fn extract_client_ip(headers: &HeaderMap) -> Option<String> {
    // Prefer Cloudflare's authoritative client IP header when behind Cloudflare Tunnel
    // so callers cannot spoof X-Forwarded-For to bypass per-IP rate limiting.
    if let Some(v) = headers
        .get("cf-connecting-ip")
        .and_then(|v| v.to_str().ok())
    {
        let trimmed = v.trim();
        if !trimmed.is_empty() {
            return Some(trimmed.to_string());
        }
    }
    if let Some(v) = headers.get("x-real-ip").and_then(|v| v.to_str().ok()) {
        let trimmed = v.trim();
        if !trimmed.is_empty() {
            return Some(trimmed.to_string());
        }
    }
    if let Some(v) = headers.get("x-forwarded-for").and_then(|v| v.to_str().ok())
        && let Some(first) = v.split(',').next()
    {
        let trimmed = first.trim();
        if !trimmed.is_empty() {
            return Some(trimmed.to_string());
        }
    }
    None
}

pub(crate) fn is_https_request(headers: &HeaderMap) -> bool {
    if std::env::var("SENTINEL_COOKIE_SECURE")
        .ok()
        .is_some_and(|v| matches!(v.trim().to_ascii_lowercase().as_str(), "1" | "true" | "yes"))
    {
        return true;
    }
    if headers
        .get("x-forwarded-proto")
        .and_then(|v| v.to_str().ok())
        .is_some_and(|v| v.trim().eq_ignore_ascii_case("https"))
    {
        return true;
    }
    if headers
        .get("cf-visitor")
        .and_then(|v| v.to_str().ok())
        .is_some_and(|v| v.contains("\"https\""))
    {
        return true;
    }
    false
}

pub(crate) fn extract_cookie(headers: &HeaderMap, name: &str) -> Option<String> {
    let raw = headers.get(header::COOKIE)?.to_str().ok()?;
    for part in raw.split(';') {
        let trimmed = part.trim();
        if let Some((k, v)) = trimmed.split_once('=')
            && k.trim() == name
        {
            return Some(v.trim().to_string());
        }
    }
    None
}

pub(crate) fn session_cookie_header(
    headers: &HeaderMap,
    raw_token: &str,
    max_age_secs: i64,
) -> HeaderValue {
    let domain_attr = std::env::var("SENTINEL_COOKIE_DOMAIN")
        .ok()
        .map(|d| d.trim().to_string())
        .filter(|d| !d.is_empty())
        .map(|d| format!("; Domain={d}"))
        .unwrap_or_default();
    let secure_attr = if is_https_request(headers) {
        "; Secure"
    } else {
        ""
    };
    HeaderValue::from_str(&format!(
        "{SESSION_COOKIE}={raw_token}; Path=/{domain_attr}; HttpOnly; SameSite=Lax{secure_attr}; Max-Age={max_age_secs}"
    ))
    .unwrap_or_else(|_| HeaderValue::from_static(""))
}
