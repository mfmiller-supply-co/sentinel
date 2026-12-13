use axum::http::{HeaderMap, HeaderValue, StatusCode, Uri, header};
use axum::response::{IntoResponse, Response};
use rust_embed::Embed;

#[derive(Embed)]
#[folder = "../../dashboard/dist"]
struct DashboardAssets;

pub(crate) async fn serve_guest_only_assets(headers: HeaderMap, uri: Uri) -> Response {
    let path = uri.path();
    // Block all non-guest API, MCP, WebSocket, and skill paths with a hard 404
    if path.starts_with("/api/")
        || path.starts_with("/mcp")
        || path == "/skill.md"
        || path.starts_with("/ws")
    {
        return StatusCode::NOT_FOUND.into_response();
    }
    let trimmed = path.trim_start_matches('/');
    let is_static_asset = trimmed.starts_with("assets/")
        || trimmed.starts_with("splash/")
        || matches!(
            trimmed,
            "manifest.webmanifest"
                | "theme-init.js"
                | "logo.svg"
                | "icon.svg"
                | "icon-192.png"
                | "icon-512.png"
                | "apple-touch-icon.png"
                | "favicon-32.png"
                | "favicon.ico"
        );
    if is_static_asset || path == "/guest" || path.starts_with("/guest/") {
        return serve_embedded_dashboard(headers, uri).await;
    }
    axum::response::Redirect::temporary("/guest").into_response()
}

pub(crate) async fn serve_embedded_dashboard(headers: HeaderMap, uri: Uri) -> Response {
    let path = uri.path().trim_start_matches('/');
    let candidate = if path.is_empty() { "index.html" } else { path };

    if let Some(asset) = DashboardAssets::get(candidate) {
        let content_type = if candidate == "manifest.webmanifest" {
            "application/manifest+json; charset=utf-8".to_string()
        } else if candidate.ends_with(".wasm") {
            "application/wasm".to_string()
        } else if candidate == "sw.js" || candidate.ends_with(".mjs") || candidate.ends_with(".js")
        {
            "application/javascript; charset=utf-8".to_string()
        } else {
            mime_guess::from_path(candidate)
                .first_or_octet_stream()
                .as_ref()
                .to_string()
        };
        let hash = asset.metadata.sha256_hash();
        let etag = format!(
            "\"{:02x}{:02x}{:02x}{:02x}{:02x}{:02x}{:02x}{:02x}\"",
            hash[0], hash[1], hash[2], hash[3], hash[4], hash[5], hash[6], hash[7]
        );
        let cache_control = if candidate.starts_with("assets/") {
            "public, max-age=31536000, immutable"
        } else if candidate == "sw.js" || candidate == "index.html" {
            "no-cache, no-store, must-revalidate"
        } else {
            "no-cache"
        };

        if candidate != "sw.js"
            && candidate != "index.html"
            && headers
                .get(header::IF_NONE_MATCH)
                .and_then(|v| v.to_str().ok())
                .is_some_and(|v| v.trim() == etag)
        {
            return (
                StatusCode::NOT_MODIFIED,
                [
                    (header::ETAG, etag),
                    (header::CACHE_CONTROL, cache_control.to_string()),
                ],
            )
                .into_response();
        }

        let mut resp = (
            [
                (header::CONTENT_TYPE, content_type),
                (header::CACHE_CONTROL, cache_control.to_string()),
                (header::ETAG, etag),
            ],
            asset.data.into_owned(),
        )
            .into_response();
        if candidate == "sw.js" {
            resp.headers_mut().insert(
                header::HeaderName::from_static("service-worker-allowed"),
                HeaderValue::from_static("/"),
            );
        }
        return resp;
    }

    // SPA client-side route fallback — NEVER serve index.html for missing /api/* or /assets/* files!
    let looks_like_static_file = path.starts_with("assets/")
        || path.ends_with(".js")
        || path.ends_with(".css")
        || path.ends_with(".map")
        || path.ends_with(".svg")
        || path.ends_with(".png")
        || path.ends_with(".ico")
        || path.ends_with(".webmanifest")
        || path.ends_with(".wasm")
        || path.ends_with(".woff2");

    if !path.starts_with("api/")
        && !looks_like_static_file
        && let Some(index) = DashboardAssets::get("index.html")
    {
        return (
            [
                (header::CONTENT_TYPE, "text/html; charset=utf-8"),
                (header::CACHE_CONTROL, "no-cache, no-store, must-revalidate"),
            ],
            index.data.into_owned(),
        )
            .into_response();
    }

    (StatusCode::NOT_FOUND, "Not Found").into_response()
}
