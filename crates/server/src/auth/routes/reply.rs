//! Answers and refusals in the shape of better-auth: `{"message":..,"code":..}`.

use std::borrow::Cow;

use axum::{
    http::{header, HeaderName, HeaderValue, StatusCode},
    response::{IntoResponse, Response},
};
use serde_json::{json, Value};

use crate::{
    auth::{Cookie, Cookies},
    error::ApiError,
};

/// The `Set-Cookie` lines of one answer. Like better-call, a later line replaces an earlier one of
/// the same cookie, and the lines go out whether the request succeeds or not.
pub(super) struct Jar {
    cookies: Cookies,
    lines: Vec<(Cookie, String)>,
}

impl Jar {
    pub(super) fn new(cookies: Cookies) -> Self {
        Self {
            cookies,
            lines: Vec::new(),
        }
    }

    pub(super) fn set(&mut self, cookie: Cookie, value: &str, max_age: Option<i64>) {
        let line = self.cookies.set(cookie, value, max_age);
        self.lines.push((cookie, line));
    }

    pub(super) fn expire(&mut self, cookie: Cookie) {
        self.lines.retain(|(kept, _)| *kept != cookie);
        self.lines.push((cookie, self.cookies.expire(cookie)));
    }

    pub(super) fn cookies(&self) -> &Cookies {
        &self.cookies
    }

    pub(super) fn attach(self, mut response: Response) -> Response {
        for (_, line) in self.lines {
            if let Ok(line) = HeaderValue::from_str(&line) {
                response.headers_mut().append(header::SET_COOKIE, line);
            }
        }
        response
    }
}

/// A successful answer.
pub(super) struct Reply {
    status: StatusCode,
    body: Option<Value>,
    headers: Vec<(HeaderName, String)>,
}

impl Reply {
    pub(super) fn json(body: Value) -> Self {
        Self {
            status: StatusCode::OK,
            body: Some(body),
            headers: Vec::new(),
        }
    }

    /// A 302, which better-call also labels as JSON.
    pub(super) fn redirect(location: String) -> Self {
        Self {
            status: StatusCode::FOUND,
            body: None,
            headers: vec![(header::LOCATION, location)],
        }
    }

    pub(super) fn header(mut self, name: HeaderName, value: impl Into<String>) -> Self {
        self.headers.push((name, value.into()));
        self
    }
}

pub(super) fn json_response(status: StatusCode, body: Vec<u8>) -> Response {
    (status, [(header::CONTENT_TYPE, "application/json")], body).into_response()
}

impl IntoResponse for Reply {
    fn into_response(self) -> Response {
        let body = self
            .body
            .map_or_else(Vec::new, |body| body.to_string().into_bytes());
        let mut response = json_response(self.status, body);
        for (name, value) in self.headers {
            if let Ok(value) = HeaderValue::from_str(&value) {
                response.headers_mut().insert(name, value);
            }
        }
        response
    }
}

/// Why a request was not served.
#[derive(Debug)]
pub(super) enum Failure {
    /// An `APIError` of better-auth.
    Auth {
        status: StatusCode,
        code: &'static str,
        message: Cow<'static, str>,
    },
    /// A 400 with a message and no code.
    NotAString(String),
    /// What the app itself answers, in its own envelope.
    App(ApiError),
}

impl From<ApiError> for Failure {
    fn from(error: ApiError) -> Self {
        Self::App(error)
    }
}

impl From<sqlx::Error> for Failure {
    fn from(error: sqlx::Error) -> Self {
        Self::App(error.into())
    }
}

impl IntoResponse for Failure {
    fn into_response(self) -> Response {
        match self {
            Self::Auth {
                status,
                code,
                message,
            } => {
                let body = json!({ "message": message, "code": code });
                json_response(status, body.to_string().into_bytes())
            }
            Self::NotAString(message) => {
                let body = json!({ "message": message });
                json_response(StatusCode::BAD_REQUEST, body.to_string().into_bytes())
            }
            Self::App(error) => error.into_response(),
        }
    }
}

macro_rules! errors {
    ($($name:ident = $status:ident, $message:literal;)*) => {
        $(pub(in crate::auth::routes) const $name: crate::auth::routes::reply::Error = crate::auth::routes::reply::Error {
            status: axum::http::StatusCode::$status,
            code: stringify!($name),
            message: $message,
        };)*
    };
}

/// A refusal of better-auth's tables of error codes.
#[derive(Debug, Clone, Copy)]
pub(super) struct Error {
    pub(super) status: StatusCode,
    pub(super) code: &'static str,
    pub(super) message: &'static str,
}

impl From<Error> for Failure {
    fn from(error: Error) -> Self {
        Self::Auth {
            status: error.status,
            code: error.code,
            message: error.message.into(),
        }
    }
}

/// `[body.x] ...`, as the validator of better-call.
pub(super) fn validation(message: String) -> Failure {
    Failure::Auth {
        status: StatusCode::BAD_REQUEST,
        code: "VALIDATION_ERROR",
        message: message.into(),
    }
}

pub(super) mod codes {
    errors! {
        INVALID_EMAIL = BAD_REQUEST, "Invalid email";
        INVALID_EMAIL_OR_PASSWORD = UNAUTHORIZED, "Invalid email or password";
        INVALID_PASSWORD = BAD_REQUEST, "Invalid password";
        INVALID_TOKEN = BAD_REQUEST, "Invalid token";
        USER_NOT_FOUND = BAD_REQUEST, "User not found";
        PASSWORD_TOO_SHORT = BAD_REQUEST, "Password too short";
        PASSWORD_TOO_LONG = BAD_REQUEST, "Password too long";
        CREDENTIAL_ACCOUNT_NOT_FOUND = BAD_REQUEST, "Credential account not found";
        UNAUTHORIZED = UNAUTHORIZED, "Unauthorized";
        SESSION_NOT_FRESH = FORBIDDEN, "Session is not fresh";
        INVALID_ORIGIN = FORBIDDEN, "Invalid origin";
        INVALID_CALLBACK_URL = FORBIDDEN, "Invalid callbackURL";
        INVALID_REDIRECT_URL = FORBIDDEN, "Invalid redirectURL";
        INVALID_ERROR_CALLBACK_URL = FORBIDDEN, "Invalid errorCallbackURL";
        INVALID_NEW_USER_CALLBACK_URL = FORBIDDEN, "Invalid newUserCallbackURL";
        MISSING_OR_NULL_ORIGIN = FORBIDDEN, "Missing or null Origin";
        CROSS_SITE_NAVIGATION_LOGIN_BLOCKED = FORBIDDEN, "Cross-site navigation login blocked. This request appears to be a CSRF attack.";
        TOTP_NOT_ENABLED = BAD_REQUEST, "TOTP not enabled";
        TOTP_ALREADY_ENABLED = BAD_REQUEST, "TOTP is already enabled";
        OTP_NOT_CONFIGURED = BAD_REQUEST, "OTP is not available";
        BACKUP_CODES_NOT_ENABLED = BAD_REQUEST, "Backup codes aren't enabled";
        INVALID_BACKUP_CODE = UNAUTHORIZED, "Invalid backup code";
        INVALID_CODE = UNAUTHORIZED, "Invalid code";
        TOO_MANY_ATTEMPTS_REQUEST_NEW_CODE = BAD_REQUEST, "Too many attempts. Please request a new code.";
        ACCOUNT_TEMPORARILY_LOCKED = TOO_MANY_REQUESTS, "Too many failed verification attempts. Your account is temporarily locked. Please try again later.";
        INVALID_TWO_FACTOR_COOKIE = UNAUTHORIZED, "Invalid two factor cookie";
        METHOD_NOT_ALLOWED_DEFER_SESSION_REQUIRED = METHOD_NOT_ALLOWED, "POST method requires deferSessionRefresh to be enabled in session config";
    }
}
