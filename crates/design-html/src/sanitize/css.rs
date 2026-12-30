//! The CSS a preview may carry. It is a filter over the text, not a rewrite of the sheet.

use crate::js::{self, regex};

regex!(ESCAPE, r"\\(?:([0-9a-fA-F]{1,6})[ \t\n]?|([^\n]))");
regex!(IMPORT, r"(?i-u:@import\b)[^;]*;?");
regex!(IMAGE_SET, r"(?i-u:image-set\()");
regex!(OPENING, r"(?i-u:url\()");
regex!(
    URL_FUNCTION,
    r#"\A(?i-u:url\()[ \t\n\r\x0C]{0,16}(?:"([^"\\\n\r\x0C]*)"|'([^'\\\n\r\x0C]*)'|([^"'()\\ \t\n\r\x0C]*))[ \t\n\r\x0C]{0,16}\)"#
);
regex!(
    pub(super) SAFE_DATA_URL,
    r"\A(?i-u:data:(image/(png|jpeg|gif|webp|svg\+xml|avif)|font/(woff2?|ttf|otf))[;,])"
);
regex!(pub(super) FRAGMENT, r"\A#[A-Za-z0-9_\-.:]*\z");

/// An escaped letter or hyphen is that letter, written out.
pub(crate) fn unescape_names(css: &str) -> String {
    ESCAPE
        .replace_all(css, |found: &regex::Captures<'_>| {
            let character = match found.get(1) {
                Some(hex) => char::from_u32(
                    u32::from_str_radix(hex.as_str(), 16)
                        .unwrap_or(0)
                        .min(0x10_ffff),
                ),
                None => found.get(2).and_then(|l| l.as_str().chars().next()),
            };
            match character {
                Some(c) if c.is_ascii_alphabetic() || c == '-' => c.to_string(),
                _ => found[0].to_owned(),
            }
        })
        .into_owned()
}

/// Keeps only `url()`s that are written out whole and stay inside the document.
#[must_use]
pub fn sanitize_css(css: &str) -> String {
    let unescaped = unescape_names(css);
    let named = IMPORT.replace_all(&unescaped, " ");
    let named = IMAGE_SET.replace_all(&named, "removed(");
    let mut result = String::new();
    let mut copied = 0;
    let mut from = 0;
    while let Some(found) = OPENING.find_at(&named, from) {
        let whole = URL_FUNCTION.captures(&named[found.start()..]);
        let target = whole
            .as_ref()
            .and_then(|w| w.get(1).or(w.get(2)).or(w.get(3)))
            .map_or("", |m| js::trim(m.as_str()));
        let end = whole
            .as_ref()
            .map(|w| found.start() + w.get(0).map_or(0, |m| m.end()));
        match end {
            Some(end) if SAFE_DATA_URL.is_match(target) || FRAGMENT.is_match(target) => from = end,
            _ => {
                result.push_str(&named[copied..found.start()]);
                result.push_str(if end.is_some() {
                    "url(\"\")"
                } else {
                    "removed("
                });
                copied = end.unwrap_or(found.end());
                from = copied;
            }
        }
    }
    result.push_str(&named[copied..]);
    result.replace("</", "<\\/")
}
