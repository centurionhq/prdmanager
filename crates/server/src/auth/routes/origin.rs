//! The origin rules of better-auth (`origin-check.mjs`): who may post, and where it may send
//! the browser afterwards.

use axum::http::{header, HeaderMap};
use reqwest::Url;
use serde_json::Value;

use super::reply::{codes, Failure};
use crate::auth::csrf::joined;

/// The origins of `trustedOrigins`: the public URL, `PRDM_TRUSTED_ORIGINS` and
/// `BETTER_AUTH_TRUSTED_ORIGINS`.
pub(crate) struct Origins(Vec<String>);

/// `new URL(value).origin` of an http(s) URL.
fn origin_of(value: &str) -> Option<String> {
    let url = Url::parse(value).ok()?;
    matches!(url.scheme(), "http" | "https").then(|| url.origin().ascii_serialization())
}

/// `isSafeRelativeURL`: a path that cannot leave this origin.
fn safe_path(value: &str) -> bool {
    let path = value.split(['?', '#']).next().unwrap_or_default();
    let path = path.to_ascii_lowercase();
    value.starts_with('/')
        && !value.starts_with("//")
        && !value.contains('\\')
        && !value.chars().any(char::is_control)
        && !path.contains("%2f")
        && !path.contains("%5c")
}

fn present(headers: &HeaderMap, name: &str) -> Option<String> {
    joined(headers, name).filter(|value| !value.is_empty())
}

impl Origins {
    pub(crate) fn new(public_url: &Url, trusted: impl IntoIterator<Item = String>) -> Self {
        let mut all = vec![public_url.origin().ascii_serialization()];
        all.extend(trusted);
        Self(all)
    }

    fn trusts(&self, url: &str) -> bool {
        origin_of(url).is_some_and(|origin| self.0.contains(&origin))
    }

    /// A `redirectTo` or `callbackURL`.
    pub(super) fn allows_redirect(&self, url: &str) -> bool {
        if url.starts_with('/') {
            safe_path(url)
        } else {
            self.trusts(url)
        }
    }

    /// `validateOrigin`, over `Origin` or else `Referer`.
    fn check(&self, headers: &HeaderMap) -> Result<(), Failure> {
        let origin = present(headers, header::ORIGIN.as_str());
        // A `no-referrer` page of our own says `null`; better-auth then believes Fetch Metadata.
        if origin.as_deref() == Some("null")
            && joined(headers, "sec-fetch-site").as_deref() == Some("same-origin")
        {
            return Ok(());
        }
        match origin.or_else(|| present(headers, header::REFERER.as_str())) {
            None => Err(codes::MISSING_OR_NULL_ORIGIN.into()),
            Some(value) if value == "null" => Err(codes::MISSING_OR_NULL_ORIGIN.into()),
            Some(value) if self.trusts(&value) => Ok(()),
            Some(_) => Err(codes::INVALID_ORIGIN.into()),
        }
    }

    /// The middleware every `POST` passes, before its body is looked at.
    pub(super) fn guard_post(&self, headers: &HeaderMap, body: &Value) -> Result<(), Failure> {
        if headers.contains_key(header::COOKIE) {
            self.check(headers)?;
        }
        for (field, label, refusal) in [
            ("callbackURL", "callbackURL", codes::INVALID_CALLBACK_URL),
            ("redirectTo", "redirectURL", codes::INVALID_REDIRECT_URL),
            (
                "errorCallbackURL",
                "errorCallbackURL",
                codes::INVALID_ERROR_CALLBACK_URL,
            ),
            (
                "newUserCallbackURL",
                "newUserCallbackURL",
                codes::INVALID_NEW_USER_CALLBACK_URL,
            ),
        ] {
            match body.get(field) {
                // What JavaScript takes for false is not looked at.
                None | Some(Value::Null | Value::Bool(false)) => {}
                Some(Value::Number(number)) if number.as_f64() == Some(0.0) => {}
                Some(Value::String(url)) if url.is_empty() || self.allows_redirect(url) => {}
                Some(Value::String(_)) => return Err(refusal.into()),
                Some(_) => {
                    let message = format!("Invalid {label}: expected a string");
                    return Err(Failure::NotAString(message));
                }
            }
        }
        Ok(())
    }

    /// `formCsrfMiddleware` of the sign-in, for a request without cookies: a browser must come
    /// from a trusted origin.
    pub(super) fn guard_first_login(&self, headers: &HeaderMap) -> Result<(), Failure> {
        if headers.contains_key(header::COOKIE) {
            return Ok(());
        }
        let value = |name| joined(headers, name).unwrap_or_default();
        let (site, mode) = (value("sec-fetch-site"), value("sec-fetch-mode"));
        let metadata = [&site, &mode, &value("sec-fetch-dest")]
            .iter()
            .any(|value| !value.trim().is_empty());
        if metadata {
            if site == "cross-site" && mode == "navigate" {
                return Err(codes::CROSS_SITE_NAVIGATION_LOGIN_BLOCKED.into());
            }
            return self.check(headers);
        }
        if present(headers, header::ORIGIN.as_str()).is_some()
            || present(headers, header::REFERER.as_str()).is_some()
        {
            return self.check(headers);
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_redirect_stays_on_a_trusted_origin() {
        let public = Url::parse("https://app.test/").unwrap();
        let origins = Origins::new(&public, ["https://other.test".to_owned()]);
        for good in [
            "/reset-password",
            "/a?b=%2F",
            "https://app.test/x",
            "https://other.test",
        ] {
            assert!(origins.allows_redirect(good), "{good}");
        }
        for bad in [
            "//evil.test",
            "/\\evil.test",
            "/%2f%2fevil.test",
            "https://evil.test",
            "https://app.test.evil.test",
            "javascript:alert(1)",
            "reset-password",
        ] {
            assert!(!origins.allows_redirect(bad), "{bad}");
        }
    }
}
