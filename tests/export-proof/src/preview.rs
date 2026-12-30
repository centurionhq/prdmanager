//! The part of `preview/{token,listener,bridge,design-tokens}.ts` a signed preview request goes through.

use std::sync::LazyLock;

use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine};
use hmac::{Hmac, Mac};
use regex::Regex;
use serde::Deserialize;
use sha2::Sha256;

#[derive(Deserialize, Debug)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Claims {
    pub org: String,
    pub project: String,
    pub design: String,
    pub revision: u32,
    pub user: String,
    pub pinned: Option<bool>,
    pub expires_at: u64,
}

fn mac(key: &[u8], data: &[u8]) -> Hmac<Sha256> {
    let mut mac = Hmac::<Sha256>::new_from_slice(key).expect("hmac takes any key");
    mac.update(data);
    mac
}

/// `None` for anything that is not an unexpired token the server signed.
#[must_use]
pub fn verify(token: &str, secret: &str, now: u64) -> Option<Claims> {
    let (payload, signature) = token.split_once('.')?;
    let key = mac(secret.as_bytes(), b"prdm:design-preview:v1")
        .finalize()
        .into_bytes();
    mac(&key, payload.as_bytes())
        .verify_slice(&URL_SAFE_NO_PAD.decode(signature).ok()?)
        .ok()?;
    let claims: Claims = serde_json::from_slice(&URL_SAFE_NO_PAD.decode(payload).ok()?).ok()?;
    (claims.expires_at > now).then_some(claims)
}

#[must_use]
pub fn content_security_policy(nonce: &str, app_origin: &str) -> String {
    format!("sandbox allow-scripts; default-src 'none'; script-src 'nonce-{nonce}'; style-src 'unsafe-inline'; img-src data:; font-src data:; media-src data:; connect-src 'none'; form-action 'none'; base-uri 'none'; frame-ancestors {app_origin}")
}

/// `bridge` is the script and outline of `bridge.ts`, a shared asset with `{nonce}` where the nonce goes.
#[must_use]
pub fn page(sanitized: &str, bridge: &str, nonce: &str) -> Option<String> {
    static HEAD: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r#"^(<!DOCTYPE html>)?<html(?:"[^"]*"|[^">])*><head(?:"[^"]*"|[^">])*>"#)
            .expect("constant")
    });
    let at = HEAD.find(sanitized)?.end();
    Some(format!(
        "{}{}{}",
        &sanitized[..at],
        bridge.replace("{nonce}", nonce),
        &sanitized[at..]
    ))
}
