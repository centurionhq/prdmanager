//! The signed link of a preview (`preview/token.ts`): who may see which revision of which design, for
//! ten minutes.

use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine};
use hmac::{Hmac, Mac};
use serde::{Deserialize, Serialize};
use sha2::Sha256;

const TTL_MS: i64 = 10 * 60 * 1000;

/// The order of the fields is the order Node writes them in.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Claims {
    pub org: String,
    pub project: String,
    pub design: String,
    pub revision: i32,
    pub user: String,
    /// The approved version of that revision: worn with the tokens kept when it was approved.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub pinned: Option<bool>,
    /// Milliseconds since the epoch.
    pub expires_at: i64,
}

/// When a link made at `now` stops working.
#[must_use]
pub fn expiry(now: i64) -> i64 {
    now + TTL_MS
}

/// A key of its own, so a preview signature never stands for anything else signed with the secret.
fn mac(secret: &str, payload: &str) -> Option<Hmac<Sha256>> {
    let mut key = Hmac::<Sha256>::new_from_slice(secret.as_bytes()).ok()?;
    key.update(b"prdm:design-preview:v1");
    let mut mac = Hmac::<Sha256>::new_from_slice(&key.finalize().into_bytes()).ok()?;
    mac.update(payload.as_bytes());
    Some(mac)
}

/// The token of `claims`.
#[must_use]
pub fn sign(claims: &Claims, secret: &str) -> String {
    let payload = URL_SAFE_NO_PAD.encode(serde_json::to_vec(claims).unwrap_or_default());
    let signature = mac(secret, &payload)
        .map(|mac| URL_SAFE_NO_PAD.encode(mac.finalize().into_bytes()))
        .unwrap_or_default();
    format!("{payload}.{signature}")
}

/// `None` for anything that is not an unexpired token a server with this secret signed.
#[must_use]
pub fn verify(token: &str, secret: &str, now: i64) -> Option<Claims> {
    let (payload, signature) = token.split_once('.')?;
    mac(secret, payload)?
        .verify_slice(&URL_SAFE_NO_PAD.decode(signature).ok()?)
        .ok()?;
    let claims: Claims = serde_json::from_slice(&URL_SAFE_NO_PAD.decode(payload).ok()?).ok()?;
    (claims.revision > 0 && claims.pinned != Some(false) && claims.expires_at > now)
        .then_some(claims)
}
