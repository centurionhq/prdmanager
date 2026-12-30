//! The preview against what Node does: the files `preview-rust-parity` of the Node server writes.

use prdm_server::preview::{page, token};
use serde_json::Value;

fn golden() -> Value {
    serde_json::from_str(include_str!("fixtures/preview.json")).unwrap()
}

#[test]
fn links_are_signed_and_read_as_node_does() {
    let golden = golden();
    let secret = golden["secret"].as_str().unwrap();
    for link in golden["links"].as_array().unwrap() {
        let signed = link["token"].as_str().unwrap();
        let claims = token::verify(signed, secret, 1_001).unwrap();
        assert_eq!(token::sign(&claims, secret), signed);
        assert_eq!(claims.expires_at, link["expiresAt"].as_i64().unwrap());
        assert_eq!(claims.expires_at, token::expiry(1_000));
        assert_eq!(token::verify(signed, secret, claims.expires_at), None);
        assert_eq!(token::verify(signed, &"x".repeat(32), 1_001), None);
        assert_eq!(token::verify(&format!("e30{signed}"), secret, 1_001), None);
    }
}

#[test]
fn the_page_has_the_policy_the_bridge_and_the_tokens_where_node_puts_them() {
    let headers = &golden()["headers"];
    assert_eq!(
        headers["Content-Security-Policy"].as_str().unwrap(),
        page::content_security_policy("abcdefgh12345678", "http://app.prdm.invalid")
    );
    assert_eq!(
        headers["Permissions-Policy"].as_str().unwrap(),
        page::PERMISSIONS_POLICY
    );

    let html = "<!DOCTYPE html><html><head><title>t</title></head><body></body></html>";
    let served = page::screen(html, Some(":root{}"), "N0NCE123", "https://app.test").unwrap();
    assert!(served.starts_with("<!DOCTYPE html><html><head><script nonce=\"N0NCE123\">(() => {"));
    assert!(served.contains("https://app.test"));
    assert!(served.contains("<title>t</title><style data-cn-tokens=\"\">:root{}</style></head>"));
    assert!(!served.contains("prdm.invalid") && !served.contains("__PRDM_NONCE__"));

    let busy = page::busy("N0NCE123", "https://app.test", 7);
    assert!(busy.contains("retryAfter:7})") && busy.contains("\"https://app.test\""));
}
