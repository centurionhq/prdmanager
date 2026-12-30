//! Query strings, validated like the zod schemas of the Node routes. Every refusal is the same 400,
//! `invalid query`.
//!
//! Take [`Query`] after the access extractor and read it after the permission check: Node answers 401,
//! 404 and 403 before it looks at the query. A parameter given twice is an array for Node, which no
//! schema takes, so it is refused; one that no method asks for is ignored unless [`Query::only`] is
//! used (`z.strictObject`).

use std::{convert::Infallible, sync::LazyLock};

use axum::{extract::FromRequestParts, http::request::Parts};
use regex::Regex;

use crate::error::ApiError;

/// `Number.MAX_SAFE_INTEGER`, the largest integer zod takes.
const MAX_SAFE_INTEGER: i64 = 9_007_199_254_740_991;

static UUID: LazyLock<Option<Regex>> = LazyLock::new(|| {
    // `z.uuid()`.
    Regex::new(
        "^([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[1-8][0-9a-fA-F]{3}-[89abAB][0-9a-fA-F]{3}-[0-9a-fA-F]{12}\
         |00000000-0000-0000-0000-000000000000|ffffffff-ffff-ffff-ffff-ffffffffffff)$",
    )
    .ok()
});

/// The 400 of a query that does not fit the schema of its route.
#[must_use]
pub fn invalid() -> ApiError {
    ApiError::validation("invalid query")
}

/// The parameters of the request's query string, decoded.
#[derive(Debug, Clone, Default)]
pub struct Query(Vec<(String, String)>);

impl Query {
    /// The parameters of `query`, without the leading `?`.
    #[must_use]
    pub fn parse(query: &str) -> Self {
        Self(
            form_urlencoded::parse(query.as_bytes())
                .into_owned()
                .collect(),
        )
    }

    /// Refuses any parameter not named here: `z.strictObject`.
    ///
    /// # Errors
    /// [`invalid`].
    pub fn only(&self, names: &[&str]) -> Result<(), ApiError> {
        let known = |(name, _): &(String, String)| names.contains(&name.as_str());
        self.0.iter().all(known).then_some(()).ok_or_else(invalid)
    }

    fn values<'a>(&'a self, name: &'a str) -> impl Iterator<Item = &'a str> {
        self.0
            .iter()
            .filter(move |(key, _)| key == name)
            .map(|(_, value)| value.as_str())
    }

    /// `z.string().optional()`.
    ///
    /// # Errors
    /// [`invalid`] if it is given twice.
    pub fn text<'a>(&'a self, name: &'a str) -> Result<Option<&'a str>, ApiError> {
        let mut values = self.values(name);
        match (values.next(), values.next()) {
            (value, None) => Ok(value),
            _ => Err(invalid()),
        }
    }

    /// `z.string().min(min).max(max).optional()`, counting as JavaScript does.
    ///
    /// # Errors
    /// [`invalid`].
    pub fn string<'a>(
        &'a self,
        name: &'a str,
        min: usize,
        max: usize,
    ) -> Result<Option<&'a str>, ApiError> {
        let value = self.text(name)?;
        let fits = |value: &str| (min..=max).contains(&value.encode_utf16().count());
        if value.is_some_and(|value| !fits(value)) {
            return Err(invalid());
        }
        Ok(value)
    }

    /// `z.enum(choices).optional()`.
    ///
    /// # Errors
    /// [`invalid`].
    pub fn choice<'a>(
        &'a self,
        name: &'a str,
        choices: &[&str],
    ) -> Result<Option<&'a str>, ApiError> {
        let value = self.text(name)?;
        if value.is_some_and(|value| !choices.contains(&value)) {
            return Err(invalid());
        }
        Ok(value)
    }

    /// `z.uuid().optional()`.
    ///
    /// # Errors
    /// [`invalid`].
    pub fn uuid<'a>(&'a self, name: &'a str) -> Result<Option<&'a str>, ApiError> {
        let value = self.text(name)?;
        let is_uuid = |value: &str| UUID.as_ref().is_some_and(|uuid| uuid.is_match(value));
        if value.is_some_and(|value| !is_uuid(value)) {
            return Err(invalid());
        }
        Ok(value)
    }

    /// `z.coerce.number().int().min(min).max(max).optional()`. Without a `max` in the schema, pass
    /// `i64::MAX`. As in JavaScript, an empty value is 0.
    ///
    /// # Errors
    /// [`invalid`].
    pub fn int(&self, name: &str, min: i64, max: i64) -> Result<Option<i64>, ApiError> {
        let Some(text) = self.text(name)? else {
            return Ok(None);
        };
        js_integer(text)
            .filter(|value| (min..=max.min(MAX_SAFE_INTEGER)).contains(value))
            .map(Some)
            .ok_or_else(invalid)
    }

    /// `Number.parseInt(value, 10)`, for the routes that never refuse: `None` when it is absent or
    /// does not start with a number.
    #[must_use]
    pub fn parse_int(&self, name: &str) -> Option<i64> {
        let text = self.values(name).next()?.trim_start();
        let (negative, digits) = match text.strip_prefix('-') {
            Some(rest) => (true, rest),
            None => (false, text.strip_prefix('+').unwrap_or(text)),
        };
        let end = digits
            .find(|c: char| !c.is_ascii_digit())
            .unwrap_or(digits.len());
        if end == 0 {
            return None;
        }
        let value = digits[..end].parse().unwrap_or(i64::MAX);
        Some(if negative { -value } else { value })
    }
}

/// `Number(text)`, only when that is a whole number zod would take.
fn js_integer(text: &str) -> Option<i64> {
    let text = text.trim_matches(|c: char| c.is_whitespace() || c == '\u{feff}');
    if text.is_empty() {
        return Some(0);
    }
    let radix = match text.get(..2) {
        Some("0x" | "0X") => Some(16),
        Some("0o" | "0O") => Some(8),
        Some("0b" | "0B") => Some(2),
        _ => None,
    };
    if let Some(radix) = radix {
        let digits = &text[2..];
        let value = (!digits.starts_with('+'))
            .then(|| i64::from_str_radix(digits, radix).ok())
            .flatten()?;
        return (0..=MAX_SAFE_INTEGER).contains(&value).then_some(value);
    }
    // Keeps out the `inf` and `nan` that Rust reads and JavaScript does not.
    if !text.chars().all(|c| "0123456789.eE+-".contains(c)) {
        return None;
    }
    let number: f64 = text.parse().ok()?;
    #[allow(clippy::cast_precision_loss, clippy::cast_possible_truncation)]
    (number.fract() == 0.0 && number.abs() <= MAX_SAFE_INTEGER as f64).then_some(number as i64)
}

impl<S: Send + Sync> FromRequestParts<S> for Query {
    type Rejection = Infallible;

    #[allow(clippy::unused_async_trait_impl)] // the trait asks for a future
    async fn from_request_parts(parts: &mut Parts, _: &S) -> Result<Self, Self::Rejection> {
        Ok(Self::parse(parts.uri.query().unwrap_or_default()))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn integers_are_read_as_zod_reads_them() {
        // Checked against `z.coerce.number().int().min(0).max(200)` of zod 4.6.7.
        for (text, expected) in [
            ("", Some(0)),
            (" 7 ", Some(7)),
            ("0x10", Some(16)),
            ("0b11", Some(3)),
            ("1e2", Some(100)),
            ("5.", Some(5)),
            ("-0", Some(0)),
            ("+3", Some(3)),
            (".5", None),
            ("-1", None),
            ("201", None),
            ("Infinity", None),
            ("nan", None),
            ("1_0", None),
            ("0x", None),
            ("+0x10", None),
            ("12px", None),
        ] {
            let query = Query(vec![("n".into(), text.into())]);
            assert_eq!(query.int("n", 0, 200).ok().flatten(), expected, "{text:?}");
        }
    }

    #[test]
    fn what_a_node_schema_refuses_is_refused() {
        let query = Query::parse("q=x+y&q2=%C3%B1&two=1&two=2&empty&id=nope&n=12px");
        assert_eq!(query.string("q", 1, 3).unwrap(), Some("x y"));
        assert_eq!(query.text("q2").unwrap(), Some("ñ"));
        assert_eq!(query.text("absent").unwrap(), None);
        assert_eq!(query.parse_int("n"), Some(12));
        assert_eq!(query.parse_int("two"), Some(1));
        assert_eq!(query.parse_int("q"), None);
        assert!(query.text("two").is_err());
        assert!(query.string("empty", 1, 3).is_err());
        assert!(query.choice("q", &["a"]).is_err());
        assert!(query.uuid("id").is_err());
        assert!(query.only(&["q"]).is_err());
        assert!(Query::parse("id=6F1B2C3D-1111-4222-8333-444455556666")
            .uuid("id")
            .is_ok());
    }
}
