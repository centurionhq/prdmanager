//! The error envelope of the Node server (`packages/server/src/errors.ts`):
//! `{"error":{"code":..,"message":..}}`, with the same codes, statuses and default messages.

use std::{borrow::Cow, fmt::Display};

use axum::{
    http::{header, StatusCode},
    response::{IntoResponse, Response},
};
use serde::Serialize;

/// A refusal or a failure, ready to be returned by a handler.
#[derive(Debug, Clone)]
pub struct ApiError {
    status: StatusCode,
    code: &'static str,
    message: Cow<'static, str>,
}

type Message = Cow<'static, str>;

impl ApiError {
    fn new(status: StatusCode, code: &'static str, message: impl Into<Message>) -> Self {
        Self {
            status,
            code,
            message: message.into(),
        }
    }

    /// The message of the envelope.
    #[must_use]
    pub fn message(&self) -> &str {
        &self.message
    }

    /// 400 `validation_error`.
    pub fn validation(message: impl Into<Message>) -> Self {
        Self::new(StatusCode::BAD_REQUEST, "validation_error", message)
    }

    /// 401: no valid session.
    #[must_use]
    pub fn unauthorized() -> Self {
        Self::new(StatusCode::UNAUTHORIZED, "unauthorized", "unauthorized")
    }

    /// 403.
    #[must_use]
    pub fn forbidden() -> Self {
        Self::forbidden_because("forbidden")
    }

    /// 403 with the message Node gives for that case.
    pub fn forbidden_because(message: impl Into<Message>) -> Self {
        Self::new(StatusCode::FORBIDDEN, "forbidden", message)
    }

    /// 404. What does not exist and what the user cannot see are never told apart.
    #[must_use]
    pub fn not_found() -> Self {
        Self::not_found_because("not found")
    }

    /// 404 with the message Node gives, such as `"PRD-009 not found"`.
    pub fn not_found_because(message: impl Into<Message>) -> Self {
        Self::new(StatusCode::NOT_FOUND, "not_found", message)
    }

    /// 409 `conflict`.
    pub fn conflict(message: impl Into<Message>) -> Self {
        Self::new(StatusCode::CONFLICT, "conflict", message)
    }

    /// 409 `element_locked`.
    pub fn element_locked(message: impl Into<Message>) -> Self {
        Self::new(StatusCode::CONFLICT, "element_locked", message)
    }

    /// 413.
    pub fn payload_too_large(message: impl Into<Message>) -> Self {
        Self::new(StatusCode::PAYLOAD_TOO_LARGE, "payload_too_large", message)
    }

    /// 408: the body did not arrive in time.
    #[must_use]
    pub fn request_timeout() -> Self {
        Self::new(
            StatusCode::REQUEST_TIMEOUT,
            "request_timeout",
            "the request body took too long",
        )
    }

    /// 429.
    #[must_use]
    pub fn rate_limited() -> Self {
        Self::new(
            StatusCode::TOO_MANY_REQUESTS,
            "rate_limited",
            "rate limited",
        )
    }

    /// 429 with the message Node gives for that limit.
    pub fn rate_limited_because(message: impl Into<Message>) -> Self {
        Self::new(StatusCode::TOO_MANY_REQUESTS, "rate_limited", message)
    }

    /// 500. `cause` is logged and never reaches the response: it can hold a connection string.
    pub fn internal(cause: impl Display) -> Self {
        tracing::error!(error = %cause, "request failed");
        Self::new(
            StatusCode::INTERNAL_SERVER_ERROR,
            "internal_error",
            "internal error",
        )
    }
}

impl From<sqlx::Error> for ApiError {
    fn from(error: sqlx::Error) -> Self {
        Self::internal(error)
    }
}

impl From<falkordb::FalkorDBError> for ApiError {
    fn from(error: falkordb::FalkorDBError) -> Self {
        Self::internal(error)
    }
}

impl IntoResponse for ApiError {
    fn into_response(self) -> Response {
        #[derive(Serialize)]
        struct Detail<'a> {
            code: &'a str,
            message: &'a str,
        }
        #[derive(Serialize)]
        struct Envelope<'a> {
            error: Detail<'a>,
        }
        let body = Envelope {
            error: Detail {
                code: self.code,
                message: &self.message,
            },
        };
        match serde_json::to_vec(&body) {
            Ok(body) => (
                self.status,
                [(header::CONTENT_TYPE, "application/json; charset=utf-8")],
                body,
            )
                .into_response(),
            Err(_) => self.status.into_response(),
        }
    }
}
