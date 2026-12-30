//! The CSRF double submit and the origin check of every mutating request (`packages/server/src/csrf`
//! and `@fastify/csrf` in Node). Node still issues the token and its `_csrf` cookie to the routes;
//! [`issue`] does the same and is not wired yet.

use axum::http::{header, HeaderMap};
use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine};
use sha2::{Digest, Sha256};
use subtle::ConstantTimeEq;

use super::{cookie, random_bytes, random_id};
use crate::error::ApiError;

/// A token for the page and, if the request had no secret, the cookie that goes with it.
#[derive(Debug, Clone)]
pub struct Csrf {
    pub token: String,
    /// The `Set-Cookie` line.
    pub set_cookie: Option<String>,
}

fn token_for(salt: &str, secret: &str) -> String {
    let digest = Sha256::digest(format!("{salt}-{secret}"));
    format!("{salt}-{}", URL_SAFE_NO_PAD.encode(digest))
}

/// `reply.generateCsrf()` of `@fastify/csrf-protection`: a token for the secret of the `_csrf`
/// cookie, or for a new one. `production` marks the cookie `Secure`.
///
/// ```
/// use prdm_server::auth::issue_csrf;
/// let issued = issue_csrf(&axum::http::HeaderMap::new(), true);
/// assert!(issued.set_cookie.unwrap().ends_with("; Path=/; HttpOnly; Secure; SameSite=Lax"));
/// ```
///
/// # Panics
/// If the system gives no randomness.
#[must_use]
pub fn issue(headers: &HeaderMap, production: bool) -> Csrf {
    let existing = cookie(headers, "_csrf").filter(|secret| !secret.is_empty());
    let (secret, set_cookie) = if let Some(secret) = existing {
        (secret, None)
    } else {
        let secret = URL_SAFE_NO_PAD.encode(random_bytes::<18>());
        let secure = if production { "; Secure" } else { "" };
        let line = format!("_csrf={secret}; Path=/; HttpOnly{secure}; SameSite=Lax");
        (secret, Some(line))
    };
    let token = token_for(&random_id()[..8], &secret);
    Csrf { token, set_cookie }
}

/// `isTrustedRequestOrigin`, then the token of `x-csrf-token` against the secret of the cookie.
///
/// # Errors
/// 403 with the message Node gives for each of the two.
pub(super) fn check(headers: &HeaderMap, trusted_origins: &[String]) -> Result<(), ApiError> {
    let trusted = match joined(headers, "sec-fetch-site") {
        Some(site) => site.eq_ignore_ascii_case("same-origin"),
        None => joined(headers, header::ORIGIN.as_str())
            .is_some_and(|origin| trusted_origins.contains(&origin)),
    };
    if !trusted {
        return Err(ApiError::forbidden_because("cross-site request blocked"));
    }
    let valid = cookie(headers, "_csrf")
        .zip(joined(headers, "x-csrf-token"))
        .is_some_and(|(secret, token)| verify(&secret, &token));
    if valid {
        Ok(())
    } else {
        Err(ApiError::forbidden_because("invalid csrf token"))
    }
}

/// A repeated header reaches a Node handler as one value, joined with commas.
pub(super) fn joined(headers: &HeaderMap, name: &str) -> Option<String> {
    let values: Vec<_> = headers
        .get_all(name)
        .iter()
        .map(|value| String::from_utf8_lossy(value.as_bytes()))
        .collect();
    (!values.is_empty()).then(|| values.join(", "))
}

/// A token is `salt-base64url(sha256(salt-secret))`.
fn verify(secret: &str, token: &str) -> bool {
    let Some((salt, _)) = token.split_once('-') else {
        return false;
    };
    let expected = token_for(salt, secret);
    !secret.is_empty() && expected.as_bytes().ct_eq(token.as_bytes()).into()
}

#[cfg(test)]
mod tests {
    use axum::http::{HeaderName, HeaderValue};

    use super::*;

    /// `secretSync()` and `create(secret)` of `@fastify/csrf`, the library Node uses.
    const SECRET: &str = "fKD4-uuK_fjs07idkqhYERAO";
    const TOKEN: &str = "4oboBt9J-wERJbZfULl9ZOwL3qLdOcWjyBuKZRbNqBLlGnb6e0HQ";

    fn refusal(extra: &[(&str, &str)], secret: &str, token: &str) -> Option<String> {
        let mut headers = HeaderMap::new();
        headers.insert(
            header::COOKIE,
            format!("a=1; _csrf={secret}").parse().unwrap(),
        );
        headers.insert("x-csrf-token", token.parse().unwrap());
        for (name, value) in extra {
            headers.append(
                name.parse::<HeaderName>().unwrap(),
                HeaderValue::from_str(value).unwrap(),
            );
        }
        let trusted = ["http://localhost:4601".to_owned()];
        check(&headers, &trusted)
            .err()
            .map(|error| error.message().to_owned())
    }

    #[test]
    fn takes_a_token_of_node_and_nothing_else() {
        let same = &[("sec-fetch-site", "Same-Origin")];
        assert_eq!(refusal(same, SECRET, TOKEN), None);
        let other = TOKEN.replace("wERJ", "wERK");
        for (secret, token) in [
            (SECRET, other.as_str()),
            ("another-secret", TOKEN),
            ("", TOKEN),
            (SECRET, "no dash"),
        ] {
            assert_eq!(
                refusal(same, secret, token).as_deref(),
                Some("invalid csrf token")
            );
        }
    }

    #[test]
    fn an_issued_token_passes_and_keeps_the_secret_the_browser_has() {
        let first = issue(&HeaderMap::new(), false);
        let line = first.set_cookie.unwrap();
        let secret = line.split(['=', ';']).nth(1).unwrap();
        let same = &[("sec-fetch-site", "same-origin")];
        assert_eq!(refusal(same, secret, &first.token), None);

        let mut headers = HeaderMap::new();
        headers.insert(header::COOKIE, format!("_csrf={secret}").parse().unwrap());
        let again = issue(&headers, false);
        assert!(again.set_cookie.is_none());
        assert_eq!(refusal(same, secret, &again.token), None);
    }

    #[test]
    fn the_origin_is_checked_as_node_does() {
        let ok = &[("origin", "http://localhost:4601")];
        assert_eq!(refusal(ok, SECRET, TOKEN), None);
        for headers in [
            &[][..],
            &[("origin", "http://evil.test")],
            &[
                ("sec-fetch-site", "same-site"),
                ("origin", "http://localhost:4601"),
            ],
            &[
                ("sec-fetch-site", "same-origin"),
                ("sec-fetch-site", "same-origin"),
            ],
        ] {
            assert_eq!(
                refusal(headers, SECRET, TOKEN).as_deref(),
                Some("cross-site request blocked"),
                "{headers:?}"
            );
        }
    }
}
