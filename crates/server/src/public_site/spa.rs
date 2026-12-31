//! The built SPA, as `build-server.ts` and `setNotFoundHandler` serve it: files as `@fastify/static`
//! sends them, and `index.html` with the nonce of the response for every other path, with a real 404
//! for what is not a route of the app.

use std::{
    path::{Path, PathBuf},
    sync::Arc,
    time::UNIX_EPOCH,
};

use axum::{
    extract::{Request, State},
    http::{header, HeaderMap, Method, StatusCode},
    response::{IntoResponse, Response},
    Router,
};
use chrono::{DateTime, Utc};

use crate::{api::SecurityHeaders, error::ApiError};

/// The route map the SPA and Node share, read from its source so that there is one list.
const ROUTE_MAP: &str = include_str!("../../../../packages/contracts/src/app-route-map.ts");
const NONCE_PLACEHOLDER: &str = r#"<meta name="csp-nonce" content="" />"#;

pub(super) struct Spa {
    root: PathBuf,
    headers: SecurityHeaders,
}

impl Spa {
    pub(super) fn new(root: PathBuf, headers: SecurityHeaders) -> Self {
        Self { root, headers }
    }
}

pub(super) fn router(spa: Arc<Spa>) -> Router {
    Router::new().fallback(serve).with_state(spa)
}

async fn serve(State(spa): State<Arc<Spa>>, request: Request) -> Response {
    let raw = request.uri().path();
    let Some(path) = decode_uri(raw) else {
        return StatusCode::BAD_REQUEST.into_response();
    };
    if path == "/" {
        return shell(&spa, StatusCode::OK).await;
    }
    // Only a read gets a file.
    if matches!(*request.method(), Method::GET | Method::HEAD) {
        if let Some(response) = file(&spa.root, &path, request.headers()).await {
            return response;
        }
    }
    let status = if is_app_route(raw) {
        StatusCode::OK
    } else {
        StatusCode::NOT_FOUND
    };
    shell(&spa, status).await
}

/// `index.html`, read each time: a new build is served without a restart.
async fn shell(spa: &Spa, status: StatusCode) -> Response {
    let html = match tokio::fs::read_to_string(spa.root.join("index.html")).await {
        Ok(html) => html,
        Err(error) => return ApiError::internal(error).into_response(),
    };
    let (nonce, policy) = match spa.headers.fresh() {
        Ok(fresh) => fresh,
        Err(error) => return error.into_response(),
    };
    let filled = format!(r#"<meta name="csp-nonce" content="{nonce}" />"#);
    let html = html.replacen(NONCE_PLACEHOLDER, &filled, 1);
    let headers = [
        (header::CACHE_CONTROL, "no-cache"),
        // Without a charset, as Node sends it: the page declares its own.
        (header::CONTENT_TYPE, "text/html"),
    ];
    let mut response = (status, headers, html).into_response();
    response
        .headers_mut()
        .insert(header::CONTENT_SECURITY_POLICY, policy);
    response
}

/// The file `path` names under `root`; `None` if there is none.
async fn file(root: &Path, path: &str, request: &HeaderMap) -> Option<Response> {
    let relative = path.strip_prefix('/')?;
    // Nothing that could leave the directory.
    if relative
        .split('/')
        .any(|part| part == ".." || part.contains(['\\', '\0']))
    {
        return None;
    }
    let target = root.join(relative.trim_start_matches('/'));
    let found = tokio::fs::metadata(&target).await.ok()?;
    if !found.is_file() {
        return None;
    }
    let modified = found.modified().ok()?;
    // Rounded as the `mtime` of Node.
    let millis = (modified.duration_since(UNIX_EPOCH).ok()?.as_nanos() + 500_000) / 1_000_000;
    // The validators of `send`, so what a browser cached from Node still holds.
    let etag = format!(r#"W/"{:x}-{millis:x}""#, found.len());
    let last_modified = DateTime::<Utc>::from(modified)
        .format("%a, %d %b %Y %H:%M:%S GMT")
        .to_string();
    // Vite puts a content hash in every name under `/assets/`: a given URL never changes its bytes.
    let cache = if path.starts_with("/assets/") {
        "public, max-age=31536000, immutable"
    } else {
        "public, max-age=0"
    };
    let validators = [
        (header::CACHE_CONTROL, cache.to_owned()),
        (header::ETAG, etag.clone()),
        (header::LAST_MODIFIED, last_modified),
    ];
    if is_fresh(request, &etag, millis / 1000) {
        return Some((StatusCode::NOT_MODIFIED, validators).into_response());
    }
    let bytes = tokio::fs::read(&target).await.ok()?;
    let kind = [(header::CONTENT_TYPE, content_type(&target))];
    Some((validators, kind, bytes).into_response())
}

/// Whether the copy the client says it has is still good.
fn is_fresh(request: &HeaderMap, etag: &str, modified_seconds: u128) -> bool {
    let text = |name| {
        request
            .get(name)
            .and_then(|value: &axum::http::HeaderValue| value.to_str().ok())
    };
    if text(header::CACHE_CONTROL).is_some_and(|value| value.contains("no-cache")) {
        return false;
    }
    if let Some(tags) = text(header::IF_NONE_MATCH) {
        let strong = |tag: &str| tag.trim().trim_start_matches("W/").to_owned();
        return tags.trim() == "*" || tags.split(',').any(|tag| strong(tag) == strong(etag));
    }
    text(header::IF_MODIFIED_SINCE)
        .and_then(|value| DateTime::parse_from_rfc2822(value).ok())
        .is_some_and(|since| u128::try_from(since.timestamp()).is_ok_and(|s| modified_seconds <= s))
}

fn content_type(path: &Path) -> &'static str {
    match path.extension().and_then(|value| value.to_str()) {
        Some("html") => "text/html; charset=utf-8",
        Some("js" | "mjs") => "application/javascript; charset=utf-8",
        Some("css") => "text/css; charset=utf-8",
        Some("json" | "map") => "application/json; charset=utf-8",
        Some("txt") => "text/plain; charset=utf-8",
        Some("svg") => "image/svg+xml",
        Some("png") => "image/png",
        Some("jpg" | "jpeg") => "image/jpeg",
        Some("gif") => "image/gif",
        Some("webp") => "image/webp",
        Some("ico") => "image/vnd.microsoft.icon",
        Some("woff") => "font/woff",
        Some("woff2") => "font/woff2",
        Some("ttf") => "font/ttf",
        Some("wasm") => "application/wasm",
        _ => "application/octet-stream",
    }
}

/// `decodeURI`: the escapes of the characters that separate the parts of a URL stay as they are, so
/// `%2F` never becomes a path separator. `None` for what it refuses.
pub(super) fn decode_uri(path: &str) -> Option<String> {
    let hex = |byte: u8| char::from(byte).to_digit(16);
    let mut bytes = path.bytes();
    let mut decoded = Vec::with_capacity(path.len());
    while let Some(byte) = bytes.next() {
        if byte != b'%' {
            decoded.push(byte);
            continue;
        }
        let (high, low) = (bytes.next()?, bytes.next()?);
        let value = u8::try_from(hex(high)? * 16 + hex(low)?).ok()?;
        if b";/?:@&=+$,#".contains(&value) {
            decoded.extend([b'%', high, low]);
        } else {
            decoded.push(value);
        }
    }
    String::from_utf8(decoded).ok()
}

/// `matchesAppRoute` of `@prdm/contracts`.
fn is_app_route(path: &str) -> bool {
    let path = match path.strip_suffix('/') {
        Some(rest) if !rest.is_empty() => rest,
        _ => path,
    };
    route_patterns().any(|pattern| {
        let mut parts = path.split('/');
        pattern.split('/').all(|expected| {
            parts.next().is_some_and(|part| {
                if expected.starts_with(':') {
                    !part.is_empty()
                } else {
                    part == expected
                }
            })
        }) && parts.next().is_none()
    })
}

/// The quoted strings of the `APP_ROUTE_PATTERNS` array.
fn route_patterns() -> impl Iterator<Item = &'static str> {
    let list = ROUTE_MAP
        .split_once("APP_ROUTE_PATTERNS = [")
        .and_then(|(_, rest)| rest.split_once("];"))
        .map_or("", |(list, _)| list);
    list.split('\'').skip(1).step_by(2)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_routes_of_the_app_come_from_its_route_map() {
        assert!(route_patterns().count() > 20);
        assert!(route_patterns().all(|pattern| pattern.starts_with('/')));
        for path in ["/", "/login", "/o/acme/", "/o/acme/p/web/documents/PRD-1"] {
            assert!(is_app_route(path), "{path}");
        }
        for path in ["/nope", "/o", "/o//p/web", "/login//", "/o/acme/p/web/x"] {
            assert!(!is_app_route(path), "{path}");
        }
    }

    #[test]
    fn a_separator_stays_escaped() {
        assert_eq!(decode_uri("/a%20b%2F..%2f").unwrap(), "/a b%2F..%2f");
        assert_eq!(decode_uri("/%C3%B1").unwrap(), "/ñ");
        for bad in ["/%", "/%zz", "/%ff"] {
            assert!(decode_uri(bad).is_none(), "{bad}");
        }
    }
}
