//! A JavaScript string can hold half of a surrogate pair, and the provider may send an emoji as two escapes
//! in two chunks. `serde_json` refuses a lone half, so each is read as a marker and joined afterwards.

use std::borrow::Cow;

use serde_json::Value;

/// A noncharacter no model writes, followed by the half as a private-use character.
const MARK: char = '\u{fdd0}';
const BASE: u32 = 0x10_0000;

fn escape_at(bytes: &[u8], at: usize) -> Option<u16> {
    let escape = bytes.get(at..at + 6)?;
    if &escape[..2] != b"\\u" || !escape[2..].iter().all(u8::is_ascii_hexdigit) {
        return None;
    }
    u16::from_str_radix(std::str::from_utf8(&escape[2..]).ok()?, 16).ok()
}

/// `json` with each unpaired surrogate escape replaced by what `replacement` writes for it.
fn replace_lone(json: &str, replacement: impl Fn(u16, &mut String)) -> Cow<'_, str> {
    let bytes = json.as_bytes();
    let mut out = String::new();
    let (mut copied, mut at) = (0, 0);
    while at < bytes.len() {
        if bytes[at] != b'\\' {
            at += 1;
            continue;
        }
        match escape_at(bytes, at) {
            Some(0xd800..=0xdbff) if matches!(escape_at(bytes, at + 6), Some(0xdc00..=0xdfff)) => {
                at += 12;
            }
            Some(half @ 0xd800..=0xdfff) => {
                out.push_str(&json[copied..at]);
                replacement(half, &mut out);
                at += 6;
                copied = at;
            }
            // Any other escape, `\\` included, is skipped whole.
            _ => at += 2,
        }
    }
    if copied == 0 {
        return Cow::Borrowed(json);
    }
    out.push_str(&json[copied..]);
    Cow::Owned(out)
}

pub(crate) fn mark(json: &str) -> Cow<'_, str> {
    replace_lone(json, |half, out| {
        out.push(MARK);
        out.extend(char::from_u32(BASE + u32::from(half - 0xd800)));
    })
}

/// `JSON.parse` for the arguments a model writes: a lone half becomes U+FFFD instead of an error.
pub(crate) fn parse_js(json: &str) -> Option<Value> {
    serde_json::from_str(&replace_lone(json, |_, out| out.push('\u{fffd}'))).ok()
}

/// The deltas of one string of a stream, put back together.
#[derive(Default)]
pub(crate) struct Joiner {
    /// A first half waiting for the second.
    held: Option<u16>,
}

impl Joiner {
    /// What of the string can be handed on, and the `.length` the delta had.
    pub(crate) fn push(&mut self, delta: &str) -> (String, u64) {
        let mut units: Vec<u16> = self.held.take().into_iter().collect();
        let carried = units.len();
        let mut chars = delta.chars().peekable();
        while let Some(c) = chars.next() {
            let half = (c == MARK)
                .then(|| chars.peek().map(|&next| u32::from(next).wrapping_sub(BASE)))
                .flatten()
                .filter(|&offset| offset < 0x800);
            if let Some(offset) = half {
                chars.next();
                units.extend(u16::try_from(0xd800 + offset));
            } else {
                units.extend_from_slice(c.encode_utf16(&mut [0; 2]));
            }
        }
        let length = (units.len() - carried) as u64;
        if let Some(&last @ 0xd800..=0xdbff) = units.last() {
            units.pop();
            self.held = Some(last);
        }
        (String::from_utf16_lossy(&units), length)
    }

    /// What was left without its other half.
    pub(crate) fn flush(&mut self) -> &'static str {
        if self.held.take().is_some() {
            "\u{fffd}"
        } else {
            ""
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn read(json: &str) -> String {
        serde_json::from_str(&mark(json)).expect("the marked text parses")
    }

    #[test]
    fn two_halves_of_an_emoji_join_and_a_lone_one_is_replaced() {
        let mut joiner = Joiner::default();
        assert_eq!(joiner.push(&read(r#""a\ud83d""#)), ("a".into(), 2));
        assert_eq!(joiner.push(&read(r#""\ude00b""#)), ("😀b".into(), 2));
        assert_eq!(
            joiner.push(&read(r#""\ude00 \\ud83d""#)).0,
            "\u{fffd} \\ud83d"
        );
        assert_eq!(joiner.push(&read(r#""\ud83d""#)), (String::new(), 1));
        assert_eq!(joiner.flush(), "\u{fffd}");
    }

    #[test]
    fn arguments_with_a_lone_half_still_parse() {
        let parsed = parse_js(r#"{"a":"\ud83d","b":"\ud83d\ude00"}"#).expect("parses");
        assert_eq!(parsed["a"], "\u{fffd}");
        assert_eq!(parsed["b"], "😀");
        assert_eq!(parse_js("{\"a"), None);
    }
}
