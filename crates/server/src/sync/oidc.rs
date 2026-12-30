//! The OIDC token of GitHub Actions (`auth/github-oidc.ts`): the only proof a report comes from a
//! push to the default branch of the project's repository. Any doubt is a refusal.

use std::time::{Duration, Instant};

use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine};
use chrono::{DateTime, Utc};
use jsonwebtoken::{
    decode, decode_header,
    jwk::{AlgorithmParameters, Jwk, JwkSet, KeyAlgorithm, PublicKeyUse},
    Algorithm, DecodingKey, Validation,
};
use serde_json::{Map, Value};
use tokio::sync::Mutex;

const ISSUER: &str = "https://token.actions.githubusercontent.com";
const JWKS_URL: &str = "https://token.actions.githubusercontent.com/.well-known/jwks";
/// `OIDC_CLOCK_SKEW_TOLERANCE_SECONDS`.
const SKEW: i64 = 60;
/// The cache times of `jose`: how long the keys are kept, and how soon an unknown one asks again.
const MAX_AGE: Duration = Duration::from_secs(600);
const COOLDOWN: Duration = Duration::from_secs(30);

/// The keys of GitHub, fetched when a token first needs them.
pub(super) struct Jwks {
    cache: Mutex<Option<(Instant, JwkSet)>>,
    /// Keys of a test instead of GitHub's. Release builds have no way to set them.
    fixed: Option<JwkSet>,
}

fn test_keys() -> Option<JwkSet> {
    #[cfg(debug_assertions)]
    let keys = std::env::var("PRDM_TEST_GITHUB_OIDC_JWKS")
        .ok()
        .and_then(|keys| serde_json::from_str(&keys).ok());
    #[cfg(not(debug_assertions))]
    let keys = None;
    keys
}

impl Jwks {
    pub(super) fn new() -> Self {
        Self {
            cache: Mutex::default(),
            fixed: test_keys(),
        }
    }

    async fn key(&self, kid: &str) -> Option<Jwk> {
        if let Some(keys) = &self.fixed {
            return keys.find(kid).cloned();
        }
        let mut cache = self.cache.lock().await;
        if let Some((fetched, keys)) = cache.as_ref() {
            let age = fetched.elapsed();
            match keys.find(kid) {
                Some(key) if age < MAX_AGE => return Some(key.clone()),
                None if age < COOLDOWN => return None,
                _ => {}
            }
        }
        match fetch().await {
            Ok(keys) => {
                let found = keys.find(kid).cloned();
                *cache = Some((Instant::now(), keys));
                found
            }
            Err(error) => {
                tracing::warn!(%error, "could not fetch the keys of GitHub");
                None
            }
        }
    }
}

async fn fetch() -> Result<JwkSet, Box<dyn std::error::Error + Send + Sync>> {
    let body = reqwest::Client::builder()
        .no_proxy()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(Duration::from_secs(5))
        .build()?
        .get(JWKS_URL)
        .send()
        .await?
        .error_for_status()?
        .bytes()
        .await?;
    Ok(serde_json::from_slice(&body)?)
}

/// What the token has to say.
pub(super) struct Expected<'a> {
    pub audience: &'a str,
    pub repository_id: u64,
    pub owner_id: u64,
    pub branch: &'a str,
    pub head_sha: &'a str,
}

/// A token that holds. Its `jti` still has to be claimed: it is good once.
pub(super) struct Verified {
    pub jti: String,
    pub expires: DateTime<Utc>,
}

pub(super) async fn verify(jwks: &Jwks, token: &str, expected: &Expected<'_>) -> Option<Verified> {
    let header = decode_header(token).ok()?;
    let raw = URL_SAFE_NO_PAD.decode(token.split('.').next()?).ok()?;
    let raw: Map<String, Value> = serde_json::from_slice(&raw).ok()?;
    // No extension of the header is understood here.
    if header.alg != Algorithm::RS256 || raw.contains_key("crit") || raw.contains_key("b64") {
        return None;
    }
    let jwk = jwks.key(header.kid.as_deref()?).await?;
    let common = &jwk.common;
    let signs = common
        .public_key_use
        .as_ref()
        .is_none_or(|use_| *use_ == PublicKeyUse::Signature)
        && common
            .key_algorithm
            .is_none_or(|alg| alg == KeyAlgorithm::RS256);
    if !signs || !matches!(jwk.algorithm, AlgorithmParameters::RSA(_)) {
        return None;
    }
    let mut validation = Validation::new(Algorithm::RS256);
    validation.set_issuer(&[ISSUER]);
    validation.set_audience(&[expected.audience]);
    validation.set_required_spec_claims(&["exp", "iss", "aud"]);
    validation.validate_nbf = true;
    validation.leeway = SKEW.unsigned_abs();
    let key = DecodingKey::from_jwk(&jwk).ok()?;
    let claims = decode::<Map<String, Value>>(token, &key, &validation)
        .ok()?
        .claims;
    claimed(&claims, expected, Utc::now().timestamp())
}

/// The claims, as strictly as Node reads them.
fn claimed(claims: &Map<String, Value>, expected: &Expected<'_>, now: i64) -> Option<Verified> {
    let text = |name: &str| claims.get(name)?.as_str().filter(|text| !text.is_empty());
    let time = |name: &str| claims.get(name)?.as_f64();
    #[allow(clippy::cast_precision_loss)] // seconds since 1970
    let (past, future) = ((now - SKEW) as f64, (now + SKEW) as f64);
    let exp = time("exp").filter(|exp| *exp > past)?;
    time("iat").filter(|iat| *iat <= future)?;
    if claims.contains_key("nbf") {
        time("nbf").filter(|nbf| *nbf <= future)?;
    }
    let holds = text("iss")? == ISSUER
        && text("repository_id")? == expected.repository_id.to_string()
        && text("repository_owner_id")? == expected.owner_id.to_string()
        && text("ref")?.strip_prefix("refs/heads/") == Some(expected.branch)
        && text("event_name")? == "push"
        && text("sha")? == expected.head_sha;
    if !holds {
        return None;
    }
    #[allow(clippy::cast_possible_truncation)]
    let expires = DateTime::from_timestamp(exp as i64, 0)?;
    Some(Verified {
        jti: text("jti")?.to_owned(),
        expires,
    })
}
