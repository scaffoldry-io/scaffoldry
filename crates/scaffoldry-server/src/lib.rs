//! Scaffoldry Sovereign API Server (Layer 1 / Layer 2 / Layer 3 Bridge)

pub mod files;
pub mod guard;
pub mod cache;
pub mod calc_jobs;
pub mod content_review;
pub mod content_scan;
pub mod index_jobs;
pub mod jobs;
pub mod pace;
pub mod jwt;
pub mod repository;
pub mod repository_clients;
pub mod repository_ownership;
pub mod repository_timers;
pub mod repository_votes;
pub mod repository_task_grants;
pub mod repository_work;
pub mod holds;
pub mod purge;
pub mod library_fetch;
pub mod notifications;
pub mod mail;
pub mod net;
pub mod secrets;
pub mod connection_drift;
pub mod connection_feed;
pub mod connection_http;
pub mod connection_pg;
pub mod connections;
pub mod webhooks;
pub mod realtime;
pub mod repository_archives;
pub mod repository_snapshots;
pub mod snapshot_jobs;
pub mod repository_templates;
pub mod repository_trials;
pub mod repository_comments;
pub mod repository_disclosure;
pub mod repository_receipts;
pub mod repository_files;
pub mod repository_grants;
pub mod repository_authority;
pub mod repository_access_requests;
pub mod repository_library;
pub mod repository_supervision;
pub mod repository_calc;
pub mod repository_batch;
pub mod repository_index;
pub mod repository_links;
pub mod repository_audit;
pub mod repository_people;
pub mod repository_proposals;
pub mod repository_trash;
pub mod repository_undo;
pub mod import_jobs;
pub mod import_preset;
pub mod export_jobs;
pub mod repository_imports;
pub mod repository_content;
pub mod repository_label_changes;
pub mod repository_label_schedule;
pub mod repository_audience;
pub mod repository_row_shares;
pub mod repository_system_users;
pub mod repository_labels;
pub mod repository_flags;
pub mod repository_datasets;
pub mod repository_catalog;
pub mod repository_policy;
pub mod repository_views;
pub mod routes;
pub mod scan;
pub mod serve;
pub mod service;
pub mod state;
pub mod testing;

use axum::response::IntoResponse;
use axum::Router;
pub use state::{ServerState, SharedState};
use std::sync::Arc;
use tower_http::cors::CorsLayer;

pub fn build_app() -> Result<Router, Box<dyn std::error::Error + Send + Sync>> {
    let state = Arc::new(ServerState::new()?);
    build_app_with_state(state)
}

pub fn build_app_with_state(state: SharedState) -> Result<Router, Box<dyn std::error::Error + Send + Sync>> {
    let state_cors = state.clone();
    let cors = CorsLayer::new()
        .allow_origin(tower_http::cors::AllowOrigin::predicate(
            move |origin: &axum::http::HeaderValue, _req: &axum::http::request::Parts| {
                let origin_str = match origin.to_str() {
                    Ok(s) => s,
                    Err(_) => return false,
                };
                if origin_str == "http://localhost:5173"
                    || origin_str == "http://127.0.0.1:5173"
                    || origin_str == "http://localhost:3000"
                    || origin_str == "http://127.0.0.1:3000"
                {
                    return true;
                }
                if let Ok(settings) = state_cors.settings.read() {
                    if let Some(arr) = settings.get("cors.allowed_origins").and_then(|v| v.as_array()) {
                        if arr.iter().any(|v| v.as_str() == Some(origin_str)) {
                            return true;
                        }
                    }
                }
                // The origin of an active outside app's redirect address may call too.
                crate::service::oauth::client_origins(&state_cors).iter().any(|o| o == origin_str)
            },
        ))
        .allow_methods([
            axum::http::Method::GET,
            axum::http::Method::POST,
            axum::http::Method::PUT,
            axum::http::Method::DELETE,
            axum::http::Method::OPTIONS,
            axum::http::Method::PATCH,
        ])
        .allow_headers([
            axum::http::header::AUTHORIZATION,
            axum::http::header::CONTENT_TYPE,
            axum::http::header::ACCEPT,
            axum::http::header::ORIGIN,
            axum::http::HeaderName::from_static("x-requested-with"),
            axum::http::HeaderName::from_static("x-file-name"),
        ]);

    let mut router = routes::api_router(state.clone());
    let mut web_index = None;
    // One image: when SCAFFOLDRY_WEB_DIR is set, any path no route answers gets a built web file, or the index for
    // a page the browser routes itself. The guard lets those requests through and still guards every API path.
    if let Some(dir) = std::env::var_os("SCAFFOLDRY_WEB_DIR") {
        let index = std::path::Path::new(&dir).join("index.html");
        let files = tower_http::services::ServeDir::new(&dir).fallback(tower_http::services::ServeFile::new(index));
        // An unknown path under /api, /scim or /.well-known is a 404, never the index.
        let web = Router::new().fallback_service(files).layer(axum::middleware::from_fn(
            |req: axum::extract::Request, next: axum::middleware::Next| async move {
                if guard::is_web_path(req.uri().path()) {
                    next.run(req).await
                } else {
                    axum::http::StatusCode::NOT_FOUND.into_response()
                }
            },
        ));
        router = router.fallback_service(web);
        web_index = Some(std::path::Path::new(&dir).join("index.html"));
    }
    let router = router
        .layer(axum::middleware::from_fn_with_state(state.clone(), guard::require_session))
        // The first thing every request does. A request is answered from what the database says now.
        .layer(axum::middleware::from_fn_with_state(state, refresh_state))
        .layer(cors)
        .layer(axum::extract::DefaultBodyLimit::max(2 * 1024 * 1024))
        .layer(tower_http::trace::TraceLayer::new_for_http());
    // A browser navigation to a console page (/admin/jobs) gets the index even where an API route shares the path.
    // The web client calls /api/v1 with a token, so it never matches. Outermost, so it answers before any guard runs.
    let router = match web_index {
        Some(index) => router.layer(axum::middleware::from_fn(move |req: axum::extract::Request, next: axum::middleware::Next| {
            let index = index.clone();
            async move {
                if guard::is_browser_navigation(&req) {
                    return match tower_http::services::ServeFile::new(index).try_call(req).await {
                        Ok(served) => served.map(axum::body::Body::new).into_response(),
                        Err(_) => axum::http::StatusCode::NOT_FOUND.into_response(),
                    };
                }
                next.run(req).await
            }
        })),
        None => router,
    };
    Ok(router)
}

/// Brings this instance up to date with the database before the request is looked at. When the database cannot be
/// read the request fails with `storage_unavailable`, and the next one tries again.
async fn refresh_state(
    axum::extract::State(state): axum::extract::State<SharedState>,
    request: axum::extract::Request,
    next: axum::middleware::Next,
) -> axum::response::Response {
    use axum::response::IntoResponse;
    // Liveness checks nothing, and readiness runs the refresh itself and reports what it finds.
    if matches!(request.uri().path(), "/healthz" | "/readyz") {
        return next.run(request).await;
    }
    match state.refresh() {
        Ok(()) => next.run(request).await,
        Err(e) => service::ServiceError::StorageUnavailable(format!("The server cannot read its database: {e}")).into_response(),
    }
}
