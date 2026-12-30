//! The body of a request as Node reads it: first the parser of Fastify, then better-call, then the
//! schema of the route. The messages are those of zod.

use std::sync::LazyLock;

use axum::http::{header, HeaderMap, StatusCode};
use regex::Regex;
use serde_json::{Map, Value};

use super::reply::{validation, Failure};
use crate::{auth::csrf::joined, error::ApiError};

/// What Fastify hands to the route.
pub(super) enum Body {
    /// No body and no `content-type`.
    Absent,
    Json(Value),
    Text,
}

impl Body {
    /// `request.body`, for those who read it before the route does.
    pub(super) fn value(&self) -> Option<&Value> {
        match self {
            Self::Json(value) => Some(value),
            _ => None,
        }
    }
}

/// The parsers Fastify has by default: JSON and plain text. What they refuse is a 500 in Node.
pub(super) fn parse(headers: &HeaderMap, bytes: &[u8]) -> Result<Body, Failure> {
    let refused = |why| Failure::App(ApiError::internal(why));
    let Some(kind) = headers.get(header::CONTENT_TYPE) else {
        return if bytes.is_empty() {
            Ok(Body::Absent)
        } else {
            Err(refused("a body without a content type"))
        };
    };
    let kind = kind.to_str().unwrap_or_default();
    match essence(kind).as_str() {
        "application/json" => serde_json::from_slice(bytes)
            .map(Body::Json)
            .map_err(|_| refused("the body is not JSON")),
        "text/plain" => Ok(Body::Text),
        _ => Err(refused("the content type has no parser")),
    }
}

fn essence(content_type: &str) -> String {
    let kind = content_type.split(';').next().unwrap_or_default();
    kind.trim().to_ascii_lowercase()
}

/// The `allowedMediaTypes` of better-auth, over the request Node builds: a body that is not JSON
/// reaches it as text, labelled as the client labelled it.
pub(super) fn json_body(headers: &HeaderMap, body: &Body, allowed: &str) -> Result<Value, Failure> {
    let kind = joined(headers, header::CONTENT_TYPE.as_str())
        .unwrap_or_else(|| "text/plain;charset=UTF-8".to_owned());
    if let (Body::Json(value), "application/json") = (body, essence(&kind).as_str()) {
        // `JSON.stringify(request.body ?? {})`.
        return Ok(match value {
            Value::Null => Value::Object(Map::new()),
            other => other.clone(),
        });
    }
    Err(Failure::Auth {
        status: StatusCode::UNSUPPORTED_MEDIA_TYPE,
        code: "UNSUPPORTED_MEDIA_TYPE",
        message: format!("Content-Type \"{kind}\" is not allowed. Allowed types: {allowed}").into(),
    })
}

/// A field of a schema.
#[derive(Clone, Copy)]
pub(super) enum Kind {
    Str,
    Email,
    OptStr,
    OptBool,
    /// The `method` of `/two-factor/enable`.
    OptMethod,
}

fn type_name(value: Option<&Value>) -> &'static str {
    match value {
        None => "undefined",
        Some(Value::Null) => "null",
        Some(Value::Bool(_)) => "boolean",
        Some(Value::Number(_)) => "number",
        Some(Value::String(_)) => "string",
        Some(Value::Array(_)) => "array",
        Some(Value::Object(_)) => "object",
    }
}

/// `z.email()`; it refuses a leading dot and two dots in a row as well.
pub(super) fn is_email(value: &str) -> bool {
    static EMAIL: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(
            r"^[A-Za-z0-9_'+\-.]*[A-Za-z0-9_+\-]@([A-Za-z0-9][A-Za-z0-9\-]*\.)+[A-Za-z]{2,}$",
        )
        .expect("the pattern is valid")
    });
    !value.starts_with('.') && !value.contains("..") && EMAIL.is_match(value)
}

fn issue(kind: Kind, value: Option<&Value>) -> Option<String> {
    let expected = |what| {
        let got = type_name(value);
        Some(format!("Invalid input: expected {what}, received {got}"))
    };
    match (kind, value) {
        (Kind::OptStr | Kind::OptBool | Kind::OptMethod, None)
        | (Kind::Str | Kind::OptStr, Some(Value::String(_)))
        | (Kind::OptBool, Some(Value::Bool(_))) => None,
        (Kind::Email, Some(Value::String(text))) => {
            (!is_email(text)).then(|| "Invalid email address".to_owned())
        }
        (Kind::OptMethod, Some(value)) => (!matches!(value.as_str(), Some("otp" | "totp")))
            .then(|| "Invalid option: expected one of \"otp\"|\"totp\"".to_owned()),
        (Kind::OptBool, _) => expected("boolean"),
        _ => expected("string"),
    }
}

/// Checks an object against its fields, in the order of the schema. `source` is `body` or `query`.
pub(super) fn check(source: &str, value: &Value, fields: &[(&str, Kind)]) -> Result<(), Failure> {
    let Value::Object(object) = value else {
        let got = type_name(Some(value));
        return Err(validation(format!(
            "[{source}] Invalid input: expected object, received {got}"
        )));
    };
    let issues: Vec<String> = fields
        .iter()
        .filter_map(|(name, kind)| {
            issue(*kind, object.get(*name)).map(|why| format!("[{source}.{name}] {why}"))
        })
        .collect();
    if issues.is_empty() {
        Ok(())
    } else {
        Err(validation(issues.join("; ")))
    }
}

/// A string field of a checked body.
pub(super) fn text<'a>(body: &'a Value, name: &str) -> Option<&'a str> {
    body.get(name).and_then(Value::as_str)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn emails_are_those_of_zod() {
        for good in ["a@x.test", "A.b+c'd@sub.x-y.io"] {
            assert!(is_email(good), "{good}");
        }
        for bad in ["a@x", ".a@x.test", "a..b@x.test", "a.@x.test", "a b@x.test"] {
            assert!(!is_email(bad), "{bad}");
        }
    }
}
