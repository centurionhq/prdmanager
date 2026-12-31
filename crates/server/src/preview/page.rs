//! What goes out for a screen: the headers of `preview/listener.ts`, and Centurion's bridge, the only
//! script a preview runs. `bridge.html` and `busy.html` are what `preview/bridge.ts` writes; the test
//! `preview-rust-parity` of the Node server keeps them so.

use base64::{engine::general_purpose::STANDARD, Engine};

const BRIDGE: &str = include_str!("bridge.html");
const BUSY: &str = include_str!("busy.html");
const NONCE: &str = "__PRDM_NONCE__";
const APP_ORIGIN: &str = "http://app.prdm.invalid";

/// A design asks for none of the device: nothing it could be granted through the frame.
pub const PERMISSIONS_POLICY: &str =
    "accelerometer=(), camera=(), display-capture=(), fullscreen=(), \
geolocation=(), gyroscope=(), magnetometer=(), microphone=(), midi=(), payment=(), \
publickey-credentials-get=(), screen-wake-lock=(), serial=(), usb=()";

/// The nonce of one response's script.
///
/// # Errors
/// If the system gives no randomness.
pub fn nonce() -> Result<String, getrandom::Error> {
    let mut bytes = [0_u8; 16];
    getrandom::fill(&mut bytes)?;
    Ok(STANDARD.encode(bytes))
}

/// `sandbox` repeats the iframe's, for a preview URL opened on its own.
#[must_use]
pub fn content_security_policy(nonce: &str, app_origin: &str) -> String {
    format!(
        "sandbox allow-scripts; default-src 'none'; script-src 'nonce-{nonce}'; style-src 'unsafe-inline'; \
         img-src data:; font-src data:; media-src data:; connect-src 'none'; form-action 'none'; \
         base-uri 'none'; frame-ancestors {app_origin}"
    )
}

/// What every answer of the preview origin carries besides its type.
#[must_use]
pub fn headers(nonce: &str, app_origin: &str) -> [(&'static str, String); 6] {
    [
        (
            "content-security-policy",
            content_security_policy(nonce, app_origin),
        ),
        ("permissions-policy", PERMISSIONS_POLICY.into()),
        ("referrer-policy", "no-referrer".into()),
        ("x-content-type-options", "nosniff".into()),
        ("cache-control", "no-store".into()),
        ("x-dns-prefetch-control", "off".into()),
    ]
}

/// `html`, as the sanitizer wrote it, with the tokens at the end of its head, so that they win over
/// the ones the design declares, and the bridge as the first thing in it. `None` without a head.
#[must_use]
pub fn screen(
    html: &str,
    tokens_css: Option<&str>,
    nonce: &str,
    app_origin: &str,
) -> Option<String> {
    // The sanitizer escapes `>` in attributes, so the first one of the head's tag closes it.
    let head = html.find("<head")?;
    let at = head + html[head..].find('>')? + 1;
    let end = html.find("</head>").unwrap_or(at);
    let tokens = tokens_css
        .filter(|css| !css.is_empty())
        .map_or_default(|css| format!("<style data-cn-tokens=\"\">{css}</style>"));
    let bridge = BRIDGE
        .trim_end_matches('\n')
        .replace(NONCE, nonce)
        .replace(APP_ORIGIN, app_origin);
    Some(format!(
        "{}{bridge}{}{tokens}{}",
        &html[..at],
        &html[at..end],
        &html[end..]
    ))
}

/// What a refused request is answered with: the app cannot read the status of a frame of another
/// origin, so the page says it, and asks to be loaded again later.
#[must_use]
pub fn busy(nonce: &str, app_origin: &str, retry_after: u64) -> String {
    BUSY.trim_end_matches('\n')
        .replace(NONCE, nonce)
        .replace(APP_ORIGIN, app_origin)
        .replace(
            "retryAfter:1})",
            &format!("retryAfter:{}}})", retry_after.clamp(1, 60)),
        )
}
