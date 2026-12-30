//! The bits of JavaScript the rules depend on: what counts as white space, how a number is written and
//! what `JSON.stringify` answers.

use std::fmt::Write as _;

use serde_json::Value;

/// `\s` of a JavaScript regular expression, to be used inside brackets.
pub(crate) const JS_SPACE: &str = r"\t\n\x0B\x0C\r \x{a0}\x{1680}\x{2000}-\x{200a}\x{2028}\x{2029}\x{202f}\x{205f}\x{3000}\x{feff}";

/// What `String.prototype.trim` removes. Unlike [`char::is_whitespace`]: U+FEFF yes, U+0085 no.
pub(crate) fn is_js_space(c: char) -> bool {
    matches!(
        c,
        '\t' | '\n' | '\u{b}' | '\u{c}' | '\r' | ' ' | '\u{a0}' | '\u{1680}' | '\u{2000}'
            ..='\u{200a}'
                | '\u{2028}'
                | '\u{2029}'
                | '\u{202f}'
                | '\u{205f}'
                | '\u{3000}'
                | '\u{feff}'
    )
}

pub(crate) fn js_trim(text: &str) -> &str {
    text.trim_matches(is_js_space)
}

/// `Number.prototype.toString`.
pub(crate) fn number(value: f64) -> String {
    if value == 0.0 {
        return "0".to_string();
    }
    // The shortest digits that read back as the same number, and where the point goes.
    let scientific = format!("{:e}", value.abs());
    let (mantissa, exponent) = scientific.split_once('e').unwrap_or((&scientific, "0"));
    let digits = mantissa.replace('.', "");
    let count = i32::try_from(digits.len()).unwrap_or(i32::MAX);
    let point = exponent.parse::<i32>().unwrap_or(0) + 1;
    let zeros = |n: i32| "0".repeat(usize::try_from(n).unwrap_or(0));
    let split = usize::try_from(point).unwrap_or(0);
    let body = if (count..=21).contains(&point) {
        format!("{digits}{}", zeros(point - count))
    } else if (1..=21).contains(&point) {
        format!("{}.{}", &digits[..split], &digits[split..])
    } else if (-5..=0).contains(&point) {
        format!("0.{}{digits}", zeros(-point))
    } else {
        let rest = if count > 1 {
            format!(".{}", &digits[1..])
        } else {
            String::new()
        };
        format!("{}{rest}e{:+}", &digits[..1], point - 1)
    };
    if value < 0.0 {
        format!("-{body}")
    } else {
        body
    }
}

/// A key that JavaScript objects list first, in numeric order.
fn array_index(key: &str) -> Option<u32> {
    let index: u32 = key.parse().ok()?;
    (index != u32::MAX && index.to_string() == key).then_some(index)
}

/// The entries of an object in the order JavaScript iterates them.
pub(crate) fn js_entries<'a, T>(
    entries: impl Iterator<Item = (&'a String, T)>,
) -> Vec<(&'a String, T)> {
    let mut entries: Vec<_> = entries.collect();
    entries.sort_by_key(|(key, _)| array_index(key).map_or((1, 0), |index| (0, index)));
    entries
}

fn string(out: &mut String, text: &str) {
    // serde_json escapes exactly what JSON.stringify does.
    out.push_str(&Value::from(text).to_string());
}

pub(crate) fn object<'a>(out: &mut String, entries: impl Iterator<Item = (&'a String, &'a Value)>) {
    out.push('{');
    for (position, (key, value)) in entries.enumerate() {
        if position > 0 {
            out.push(',');
        }
        string(out, key);
        out.push(':');
        write(out, value);
    }
    out.push('}');
}

fn write(out: &mut String, value: &Value) {
    match value {
        Value::Number(n) => out.push_str(&number(n.as_f64().unwrap_or_default())),
        Value::String(text) => string(out, text),
        Value::Array(items) => {
            out.push('[');
            for (position, item) in items.iter().enumerate() {
                if position > 0 {
                    out.push(',');
                }
                write(out, item);
            }
            out.push(']');
        }
        Value::Object(map) => object(out, js_entries(map.iter()).into_iter()),
        other => {
            let _ = write!(out, "{other}");
        }
    }
}

/// `JSON.stringify(value)`.
#[must_use]
pub fn stringify(value: &Value) -> String {
    let mut out = String::new();
    write(&mut out, value);
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn writes_what_json_stringify_writes() {
        let value = json!({"b": [1.0, 1.5, -0.0, 1e21, 1e-7, 0.000_001, 123e18], "10": null, "2": "\u{2028}\u{1}\n"});
        assert_eq!(
            stringify(&value),
            "{\"2\":\"\u{2028}\\u0001\\n\",\"10\":null,\"b\":[1,1.5,0,1e+21,1e-7,0.000001,123000000000000000000]}"
        );
    }
}
