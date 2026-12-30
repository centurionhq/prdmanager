//! The signed cookies of better-auth, as `buildAuth` of `packages/server` names and writes them.
//!
//! ```
//! use prdm_server::auth::{Cookie, CookieMode, Cookies};
//! let cookies = Cookies::new("a secret of thirty two bytes, ok", CookieMode::Production);
//! assert_eq!(cookies.name(Cookie::TwoFactor), "__Host-prdm.two_factor");
//! let line = cookies.set(Cookie::SessionToken, "token", Some(60));
//! assert!(line.ends_with("; Max-Age=60; Path=/; HttpOnly; Secure; SameSite=Lax"));
//! ```

use axum::http::HeaderMap;
use base64::{engine::general_purpose::STANDARD, Engine};
use hmac::{Hmac, Mac};
use percent_encoding::{utf8_percent_encode, AsciiSet, NON_ALPHANUMERIC};
use sha2::Sha256;

use super::sessions::SESSION_SECONDS;

/// The cookies the app sets, and how long each one lasts.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Cookie {
    SessionToken,
    SessionData,
    DontRemember,
    TwoFactor,
    TrustDevice,
}

impl Cookie {
    fn suffix(self) -> &'static str {
        match self {
            Self::SessionToken => "session_token",
            Self::SessionData => "session_data",
            Self::DontRemember => "dont_remember",
            Self::TwoFactor => "two_factor",
            Self::TrustDevice => "trust_device",
        }
    }
}

/// Which names and attributes a deployment uses.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CookieMode {
    /// An `http://` public URL.
    Http,
    /// An `https://` public URL outside production.
    Https,
    /// `NODE_ENV=production`.
    Production,
}

impl CookieMode {
    /// From the server's `NODE_ENV` and `PRDM_PUBLIC_URL`.
    #[must_use]
    pub fn new(node_env: Option<&str>, public_url: &str) -> Self {
        if node_env == Some("production") {
            Self::Production
        } else if public_url.starts_with("https://") {
            Self::Https
        } else {
            Self::Http
        }
    }
}

/// `encodeURIComponent`.
pub(crate) const COMPONENT: &AsciiSet = &NON_ALPHANUMERIC
    .remove(b'-')
    .remove(b'_')
    .remove(b'.')
    .remove(b'!')
    .remove(b'~')
    .remove(b'*')
    .remove(b'\'')
    .remove(b'(')
    .remove(b')');

fn mac(secret: &[u8], value: &str) -> Hmac<Sha256> {
    let mut mac = Hmac::<Sha256>::new_from_slice(secret).expect("HMAC takes any key length");
    mac.update(value.as_bytes());
    mac
}

/// The value inside an already percent-decoded signed cookie, only if the signature is ours.
pub(super) fn verified(secret: &[u8], cookie_value: &str) -> Option<String> {
    // better-call quotes nothing, but reads a quoted value.
    let value = cookie_value
        .strip_prefix('"')
        .map_or(cookie_value, |quoted| {
            quoted.strip_suffix('"').unwrap_or(quoted)
        });
    let (value, signature) = value.rsplit_once('.')?;
    mac(secret, value)
        .verify_slice(&STANDARD.decode(signature).ok()?)
        .ok()?;
    (!value.is_empty()).then(|| value.to_owned())
}

/// Writes and reads the signed cookies. Its `secret` is `BETTER_AUTH_SECRET`.
#[derive(Clone)]
pub struct Cookies {
    secret: Vec<u8>,
    mode: CookieMode,
}

impl Cookies {
    #[must_use]
    pub fn new(secret: &str, mode: CookieMode) -> Self {
        Self {
            secret: secret.as_bytes().to_vec(),
            mode,
        }
    }

    /// The full name, with the prefix of the mode.
    #[must_use]
    pub fn name(&self, cookie: Cookie) -> String {
        let prefix = match self.mode {
            CookieMode::Http => "better-auth.",
            CookieMode::Https => "__Secure-better-auth.",
            CookieMode::Production => "__Host-prdm.",
        };
        format!("{prefix}{}", cookie.suffix())
    }

    /// The value of the request's cookie, only if its signature is ours.
    #[must_use]
    pub fn read(&self, headers: &HeaderMap, cookie: Cookie) -> Option<String> {
        verified(&self.secret, &super::cookie(headers, &self.name(cookie))?)
    }

    /// A `Set-Cookie` line with a signed value, as better-call writes it.
    #[must_use]
    pub fn set(&self, cookie: Cookie, value: &str, max_age: Option<i64>) -> String {
        let signature = STANDARD.encode(mac(&self.secret, value).finalize().into_bytes());
        let signed = format!("{value}.{signature}");
        self.line(
            cookie,
            &utf8_percent_encode(&signed, COMPONENT).to_string(),
            max_age,
        )
    }

    /// The `Set-Cookie` line that removes a cookie.
    #[must_use]
    pub fn expire(&self, cookie: Cookie) -> String {
        self.line(cookie, "", Some(0))
    }

    /// What a sign-in or a renewal sends. Without `remember` the cookies end with the browser.
    #[must_use]
    pub fn signed_in(&self, token: &str, remember: bool) -> Vec<String> {
        let max_age = remember.then_some(SESSION_SECONDS);
        let mut lines = vec![self.set(Cookie::SessionToken, token, max_age)];
        if !remember {
            lines.push(self.set(Cookie::DontRemember, "true", None));
        }
        lines
    }

    /// What a sign-out sends.
    #[must_use]
    pub fn signed_out(&self) -> Vec<String> {
        [
            Cookie::SessionToken,
            Cookie::SessionData,
            Cookie::DontRemember,
        ]
        .map(|cookie| self.expire(cookie))
        .to_vec()
    }

    fn line(&self, cookie: Cookie, value: &str, max_age: Option<i64>) -> String {
        let name = self.name(cookie);
        let max_age = max_age.map_or(String::new(), |age| format!("; Max-Age={age}"));
        let secure = if self.mode == CookieMode::Http {
            ""
        } else {
            "; Secure"
        };
        format!("{name}={value}{max_age}; Path=/; HttpOnly{secure}; SameSite=Lax")
    }
}

impl std::fmt::Debug for Cookies {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "Cookies({:?})", self.mode)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Made with `signCookieValue` of `better-call`, the library Node signs with.
    const SIGNED: &str =
        "tok3nABCdefGHIjklMNOpqrSTUvwx012.Apq0mfeZ4PfDO6Qsc3KRGilq2fNzqw%2FEL7Fg3uoe58M%3D";
    const SECRET: &str = "test-secret-test-secret-test-secret-0001";
    const TOKEN: &str = "tok3nABCdefGHIjklMNOpqrSTUvwx012";

    #[test]
    fn signs_as_node_does_and_reads_it_back() {
        let cookies = Cookies::new(SECRET, CookieMode::Http);
        let line = cookies.set(Cookie::SessionToken, TOKEN, None);
        assert_eq!(
            line,
            format!("better-auth.session_token={SIGNED}; Path=/; HttpOnly; SameSite=Lax")
        );
        let mut headers = HeaderMap::new();
        headers.insert("cookie", line.parse().unwrap());
        assert_eq!(
            cookies.read(&headers, Cookie::SessionToken).as_deref(),
            Some(TOKEN)
        );
        let other = Cookies::new("another-secret", CookieMode::Http);
        assert_eq!(other.read(&headers, Cookie::SessionToken), None);
    }

    #[test]
    fn every_cookie_is_host_prefixed_and_secure_in_production() {
        let cookies = Cookies::new(
            SECRET,
            CookieMode::new(Some("production"), "https://x.test"),
        );
        for cookie in [
            Cookie::SessionToken,
            Cookie::SessionData,
            Cookie::DontRemember,
            Cookie::TwoFactor,
            Cookie::TrustDevice,
        ] {
            let line = cookies.expire(cookie);
            assert!(line.starts_with("__Host-prdm."), "{line}");
            assert!(line.contains("; Secure"), "{line}");
        }
    }

    #[test]
    fn a_session_that_is_not_remembered_ends_with_the_browser() {
        let cookies = Cookies::new(SECRET, CookieMode::Http);
        assert!(cookies.signed_in(TOKEN, true)[0].contains("; Max-Age=604800;"));
        let lines = cookies.signed_in(TOKEN, false);
        assert_eq!(lines.len(), 2);
        assert!(lines.iter().all(|line| !line.contains("Max-Age")));
    }
}
