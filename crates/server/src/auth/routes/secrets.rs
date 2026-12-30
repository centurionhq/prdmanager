//! The formats of the two-factor plugin: the encrypted columns, TOTP and the backup codes.

use chacha20poly1305::{aead::Aead, KeyInit, XChaCha20Poly1305, XNonce};
use hmac::{Hmac, Mac};
use percent_encoding::utf8_percent_encode;
use sha1::Sha1;
use sha2::{Digest, Sha256};
use subtle::ConstantTimeEq;

use crate::auth::{cookies::COMPONENT, hex, random_bytes, random_id, random_string};

/// `generateRandomString` of the plugin: TOTP secrets and challenge ids.
pub(super) const SECRET_ALPHABET: &[u8] =
    b"abcdefghijklmnopqrstuvwxyz0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ-_";
/// The default `appName` of better-auth.
pub(super) const ISSUER: &str = "Better Auth";
const PERIOD_SECONDS: i64 = 30;

fn cipher(secret: &str) -> XChaCha20Poly1305 {
    XChaCha20Poly1305::new(&Sha256::digest(secret))
}

/// `symmetricEncrypt`: hex of a 24 byte nonce, the text and its tag; the key is the SHA-256 of
/// the secret.
pub(super) fn encrypt(secret: &str, plain: &str) -> Option<String> {
    let nonce = random_bytes::<24>();
    let sealed = cipher(secret)
        .encrypt(XNonce::from_slice(&nonce), plain.as_bytes())
        .ok()?;
    Some(hex(&[nonce.as_slice(), &sealed].concat()))
}

fn unhex(text: &str) -> Option<Vec<u8>> {
    if text.len() % 2 != 0 || !text.bytes().all(|byte| byte.is_ascii_hexdigit()) {
        return None;
    }
    (0..text.len())
        .step_by(2)
        .map(|at| u8::from_str_radix(&text[at..at + 2], 16).ok())
        .collect()
}

/// The bare hex form: the `$ba$` envelope only exists with `BETTER_AUTH_SECRETS`, which the app
/// does not use.
pub(super) fn decrypt(secret: &str, stored: &str) -> Option<String> {
    let bytes = unhex(stored)?;
    if bytes.len() < 24 {
        return None;
    }
    let (nonce, sealed) = bytes.split_at(24);
    let plain = cipher(secret)
        .decrypt(XNonce::from_slice(nonce), sealed)
        .ok()?;
    String::from_utf8(plain).ok()
}

/// The key is the text of the stored secret, not its base32 decoding.
fn code_at(secret: &str, counter: u64) -> String {
    let mut mac = <Hmac<Sha1> as Mac>::new_from_slice(secret.as_bytes()).expect("any key length");
    mac.update(&counter.to_be_bytes());
    let digest = mac.finalize().into_bytes();
    let offset = usize::from(digest[19] & 15);
    let word = [0, 1, 2, 3].map(|at| digest[offset + at]);
    format!(
        "{:06}",
        (u32::from_be_bytes(word) & 0x7fff_ffff) % 1_000_000
    )
}

/// Whether `code` is that of the 30 seconds around `unix_seconds`, or of the period before or after.
pub(super) fn totp_matches(secret: &str, code: &str, unix_seconds: i64) -> bool {
    let now = u64::try_from(unix_seconds / PERIOD_SECONDS).unwrap_or_default();
    (now.saturating_sub(1)..=now + 1).fold(false, |found, counter| {
        found | bool::from(code_at(secret, counter).as_bytes().ct_eq(code.as_bytes()))
    })
}

fn base32(data: &[u8]) -> String {
    const ALPHABET: &[u8] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
    let (mut out, mut buffer, mut bits) = (String::new(), 0_usize, 0_u32);
    for byte in data {
        buffer = (buffer << 8 | usize::from(*byte)) & 0xffff;
        bits += 8;
        while bits >= 5 {
            bits -= 5;
            out.push(char::from(ALPHABET[buffer >> bits & 31]));
        }
    }
    if bits > 0 {
        out.push(char::from(ALPHABET[buffer << (5 - bits) & 31]));
    }
    out
}

/// The `otpauth://` URI of an authenticator app.
pub(super) fn totp_uri(secret: &str, issuer: &str, account: &str) -> String {
    let encoded = |text| utf8_percent_encode(text, COMPONENT).to_string();
    let query = form_urlencoded::Serializer::new(String::new())
        .append_pair("secret", &base32(secret.as_bytes()))
        .append_pair("issuer", issuer)
        .append_pair("digits", "6")
        .append_pair("period", "30")
        .finish();
    format!(
        "otpauth://totp/{}:{}?{query}",
        encoded(issuer),
        encoded(account)
    )
}

pub(super) fn new_secret() -> String {
    random_string(32, SECRET_ALPHABET)
}

/// Ten `xxxxx-xxxxx` codes.
pub(super) fn new_backup_codes() -> Vec<String> {
    (0..10)
        .map(|_| {
            let code = random_id();
            format!("{}-{}", &code[..5], &code[5..10])
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn totp_is_that_of_rfc_6238_with_one_period_of_slack() {
        // Appendix B, at 59 seconds, truncated to six digits.
        let secret = "12345678901234567890";
        assert!(totp_matches(secret, "287082", 59));
        assert!(totp_matches(secret, "287082", 89));
        assert!(!totp_matches(secret, "287082", 120));
        assert!(!totp_matches(secret, "", 59));
    }

    #[test]
    fn only_the_secret_opens_what_it_encrypted() {
        let sealed = encrypt("one secret", "text").unwrap();
        assert_eq!(decrypt("one secret", &sealed).as_deref(), Some("text"));
        assert_eq!(decrypt("another", &sealed), None);
        assert_eq!(decrypt("one secret", "zz"), None);
    }
}
