//! `account.password` as better-auth stores it: `salt_hex:key_hex`, scrypt N=16384 r=16 p=1 over the
//! NFKC form of the password.
//!
//! One hash takes 32 MiB and a good part of a CPU, so only [`AT_ONCE`] run at a time, off the
//! async threads.

use scrypt::Params;
use subtle::ConstantTimeEq;
use tokio::sync::Semaphore;
use unicode_normalization::UnicodeNormalization;

use super::{hex, random_bytes};
use crate::error::ApiError;

/// How many hashes run at the same time.
const AT_ONCE: usize = 2;
static HASHING: Semaphore = Semaphore::const_new(AT_ONCE);

/// `minPasswordLength: 12` and the default maximum of 128, counted as JavaScript does.
#[must_use]
pub fn length_ok(password: &str) -> bool {
    (12..=128).contains(&password.encode_utf16().count())
}

/// Over the `maxPasswordLength` of 128.
#[must_use]
pub fn too_long(password: &str) -> bool {
    password.encode_utf16().count() > 128
}

fn key(password: &str, salt: &str) -> String {
    let params = Params::new(14, 16, 1, 64).expect("the parameters are valid");
    let password: String = password.nfkc().collect();
    let mut key = [0; 64];
    // The salt is the hex *text*, not the bytes it spells.
    scrypt::scrypt(password.as_bytes(), salt.as_bytes(), &params, &mut key)
        .expect("64 bytes is a valid length");
    hex(&key)
}

async fn off_thread<T: Send + 'static>(
    work: impl FnOnce() -> T + Send + 'static,
) -> Result<T, ApiError> {
    let permit = HASHING.acquire().await.map_err(ApiError::internal)?;
    tokio::task::spawn_blocking(move || {
        // Held by the hash itself: a caller that gives up does not free its place early.
        let _permit = permit;
        work()
    })
    .await
    .map_err(ApiError::internal)
}

/// The value to store for a new password. Check [`length_ok`] first.
///
/// # Errors
/// If the hashing task dies.
///
/// # Panics
/// If the system gives no randomness.
pub async fn hash(password: &str) -> Result<String, ApiError> {
    let password = password.to_owned();
    off_thread(move || {
        let salt = hex(&random_bytes::<16>());
        let key = key(&password, &salt);
        format!("{salt}:{key}")
    })
    .await
}

/// Whether `password` is the one of `stored`. Without a stored value (nobody has that email) a hash
/// is computed anyway, so that the time taken does not tell.
///
/// # Errors
/// If the hashing task dies.
pub async fn verify(stored: Option<&str>, password: &str) -> Result<bool, ApiError> {
    let (stored, password) = (stored.map(str::to_owned), password.to_owned());
    off_thread(move || {
        let parts = stored
            .as_deref()
            .and_then(|stored| stored.split_once(':'))
            .filter(|(salt, expected)| !salt.is_empty() && !expected.is_empty());
        let (salt, expected) = parts.unwrap_or(("0", ""));
        let right = key(&password, salt).as_bytes().ct_eq(expected.as_bytes());
        parts.is_some() && bool::from(right)
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn only_the_password_of_the_hash_verifies() {
        let stored = hash("Am\u{e9}lie-password").await.unwrap();
        let (salt, key) = stored.split_once(':').unwrap();
        assert_eq!((salt.len(), key.len()), (32, 128));
        // Composed or decomposed, NFKC makes them one.
        assert!(verify(Some(&stored), "Ame\u{301}lie-password")
            .await
            .unwrap());
        for (stored, password) in [
            (Some(stored.as_str()), "another password"),
            (Some("no colon"), "Am\u{e9}lie-password"),
            (Some(":"), ""),
            (None, "Am\u{e9}lie-password"),
        ] {
            assert!(!verify(stored, password).await.unwrap(), "{stored:?}");
        }
    }

    #[test]
    fn lengths_are_those_of_javascript() {
        assert!(!length_ok(&"x".repeat(11)));
        assert!(length_ok(&"x".repeat(128)));
        assert!(!length_ok(&"x".repeat(129)));
        // Two UTF-16 units each.
        assert!(length_ok(&"🔐".repeat(6)));
    }
}
