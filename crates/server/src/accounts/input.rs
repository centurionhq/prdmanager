//! The body of a request that writes, read as Fastify reads it, and the checks of its zod schemas.

use axum::{
    body::{to_bytes, Body},
    extract::{FromRequestParts, Request, State},
    http::{header, request::Parts, Method},
    middleware::Next,
    response::{IntoResponse, Response},
};
use serde_json::{Map, Value};

use crate::{auth::SessionAuth, error::ApiError, state::AppState};

/// Fastify's default `bodyLimit`.
const BODY_LIMIT: usize = 1_048_576;

/// `request.body`: `None` without one.
#[derive(Clone)]
pub(super) struct Payload(pub(super) Option<Value>);

/// The CSRF check and then the parser, both before the session is looked at.
pub(super) async fn gate(State(state): State<AppState>, request: Request, next: Next) -> Response {
    let (mut parts, body) = request.into_parts();
    if matches!(parts.method, Method::GET | Method::HEAD) {
        return next.run(Request::from_parts(parts, body)).await;
    }
    if let Err(refused) = SessionAuth::from_ref_state(&state).check_csrf(&parts.headers) {
        return refused.into_response();
    }
    let Ok(bytes) = to_bytes(body, BODY_LIMIT).await else {
        let why = "request body exceeds the allowed limit for this endpoint";
        return ApiError::payload_too_large(why).into_response();
    };
    let kind = parts
        .headers
        .get(header::CONTENT_TYPE)
        .and_then(|value| value.to_str().ok())
        .map(|value| {
            value
                .split(';')
                .next()
                .unwrap_or_default()
                .trim()
                .to_ascii_lowercase()
        });
    let payload = match kind.as_deref() {
        None if bytes.is_empty() => Ok(None),
        Some("application/json") => serde_json::from_slice(&bytes).map(Some),
        Some("text/plain") => Ok(Some(Value::String(String::new()))),
        _ => return ApiError::internal("the body has no parser").into_response(),
    };
    let Ok(payload) = payload else {
        return ApiError::internal("the body is not JSON").into_response();
    };
    parts.extensions.insert(Payload(payload));
    next.run(Request::from_parts(parts, Body::empty())).await
}

impl<S: Send + Sync> FromRequestParts<S> for Payload {
    type Rejection = ApiError;

    async fn from_request_parts(parts: &mut Parts, _: &S) -> Result<Self, Self::Rejection> {
        parts
            .extensions
            .get::<Self>()
            .cloned()
            .ok_or_else(|| ApiError::internal("the route lacks its gate"))
    }
}

pub(super) fn invalid() -> ApiError {
    ApiError::validation("invalid body")
}

impl Payload {
    /// The object `z.object` takes.
    pub(super) fn object(&self) -> Result<&Map<String, Value>, ApiError> {
        self.0
            .as_ref()
            .and_then(Value::as_object)
            .ok_or_else(invalid)
    }
}

/// The length JavaScript gives.
pub(super) fn length(text: &str) -> usize {
    text.encode_utf16().count()
}

/// A required string of at least one character.
pub(super) fn string<'a>(body: &'a Map<String, Value>, name: &str) -> Result<&'a str, ApiError> {
    body.get(name)
        .and_then(Value::as_str)
        .filter(|text| !text.is_empty())
        .ok_or_else(invalid)
}

/// An optional string whose length, once `clean` has had it, is within `min..=max`.
pub(super) fn optional(
    body: &Map<String, Value>,
    name: &str,
    clean: fn(&str) -> &str,
    min: usize,
    max: usize,
) -> Result<Option<String>, ApiError> {
    let Some(value) = body.get(name) else {
        return Ok(None);
    };
    let text = clean(value.as_str().ok_or_else(invalid)?);
    if (min..=max).contains(&length(text)) {
        Ok(Some(text.to_owned()))
    } else {
        Err(invalid())
    }
}

/// `String.prototype.trim`.
pub(super) fn trim(text: &str) -> &str {
    text.trim_matches(|c: char| c.is_whitespace() || c == '\u{feff}')
}
