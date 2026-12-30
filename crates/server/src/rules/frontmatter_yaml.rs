//! YAML as `js-yaml` 3 reads it for `gray-matter`: the types of its safe schema, resolved over the
//! events of `yaml-rust2`. Aliases are refused: expanding them lets a few lines take all the memory.

use std::collections::HashSet;
use std::sync::LazyLock;

use chrono::{Duration, NaiveDate};
use regex::Regex;
use yaml_rust2::parser::{Event, Parser, Tag};
use yaml_rust2::scanner::TScalarStyle;

/// Deeper than any frontmatter, shallow enough for the stack.
const MAX_DEPTH: usize = 64;
const CORE_TAG: &str = "tag:yaml.org,2002:";

#[derive(Debug, Clone, PartialEq)]
pub enum Yaml {
    Null,
    Bool(bool),
    Number(f64),
    String(String),
    /// A timestamp, as `Date.prototype.toISOString` writes it.
    Date(String),
    Seq(Vec<Yaml>),
    /// In the order it was written, without repeated keys.
    Map(Vec<(String, Yaml)>),
}

impl Yaml {
    #[must_use]
    pub fn get(&self, key: &str) -> Option<&Yaml> {
        match self {
            Yaml::Map(entries) => entries.iter().find(|(k, _)| k == key).map(|(_, v)| v),
            _ => None,
        }
    }

    #[must_use]
    pub fn as_str(&self) -> Option<&str> {
        match self {
            Yaml::String(text) => Some(text),
            _ => None,
        }
    }
}

fn regex(pattern: &str) -> Regex {
    Regex::new(pattern).expect("a fixed pattern")
}

// The patterns of js-yaml's `int`, `float` and `timestamp` types.
static INT: LazyLock<Regex> = LazyLock::new(|| {
    regex(
        r"^[-+]?(0|0b_*[01]([_01]*[01])?|0x_*[0-9a-fA-F]([_0-9a-fA-F]*[0-9a-fA-F])?|0[0-7_]*[0-7]|[1-9]([0-9_]*[0-9])?|[1-9][0-9_]*(:[0-5]?[0-9])+)$",
    )
});
static FLOAT: LazyLock<Regex> = LazyLock::new(|| {
    regex(
        r"^([-+]?(0|[1-9][0-9_]*)(\.[0-9_]*)?([eE][-+]?[0-9]+)?|\.[0-9_]+([eE][-+]?[0-9]+)?|[-+]?[0-9][0-9_]*(:[0-5]?[0-9])+\.[0-9_]*|[-+]?\.(inf|Inf|INF)|\.(nan|NaN|NAN))$",
    )
});
static DATE: LazyLock<Regex> = LazyLock::new(|| {
    regex(
        r"^([0-9]{4})-([0-9]{2})-([0-9]{2})$|^([0-9]{4})-([0-9]{1,2})-([0-9]{1,2})(?:[Tt]|[ \t]+)([0-9]{1,2}):([0-9]{2}):([0-9]{2})(?:\.([0-9]*))?(?:[ \t]*(?:Z|([-+])([0-9]{1,2})(?::([0-9]{2}))?))?$",
    )
});

/// The value of an `int` or a `float`.
fn number(text: &str) -> f64 {
    let plain = text.replace('_', "").to_ascii_lowercase();
    let (sign, digits) = match plain.strip_prefix('-') {
        Some(rest) => (-1.0, rest),
        None => (1.0, plain.strip_prefix('+').unwrap_or(&plain)),
    };
    let in_base = |digits: &str, base: u32| {
        digits.chars().fold(0.0, |total, c| {
            total * f64::from(base) + f64::from(c.to_digit(base).unwrap_or(0))
        })
    };
    let value = if digits == ".inf" {
        f64::INFINITY
    } else if digits == ".nan" {
        f64::NAN
    } else if digits.contains(':') {
        digits.split(':').fold(0.0, |total, part| {
            total * 60.0 + part.parse::<f64>().unwrap_or(0.0)
        })
    } else if let Some(binary) = digits.strip_prefix("0b") {
        in_base(binary, 2)
    } else if let Some(hex) = digits.strip_prefix("0x") {
        in_base(hex, 16)
    } else if digits.len() > 1 && digits.bytes().all(|b| b.is_ascii_digit()) && &digits[..1] == "0"
    {
        in_base(digits, 8)
    } else {
        digits.parse().unwrap_or(0.0)
    };
    sign * value
}

/// `new Date(Date.UTC(..))`: a day or an hour out of range rolls over into the next.
fn timestamp(text: &str) -> Option<String> {
    let found = DATE.captures(text)?;
    let group = |i: usize| found.get(i).map(|m| m.as_str());
    let int = |i: usize| group(i).and_then(|d| d.parse::<i64>().ok()).unwrap_or(0);
    let first = if group(1).is_some() { 1 } else { 4 };
    let mut year = int(first);
    if year < 100 {
        year += 1900;
    }
    let month = int(first + 1) - 1;
    let year = i32::try_from(year + month.div_euclid(12)).ok()?;
    let month = u32::try_from(month.rem_euclid(12) + 1).ok()?;
    let millis: i64 = format!("{:0<3.3}", group(10).unwrap_or("")).parse().ok()?;
    let mut offset = (int(12) * 60 + int(13)) * 60_000;
    if group(11) == Some("-") {
        offset = -offset;
    }
    let date = NaiveDate::from_ymd_opt(year, month, 1)?.and_hms_opt(0, 0, 0)?
        + Duration::days(int(first + 2) - 1)
        + Duration::hours(int(7))
        + Duration::minutes(int(8))
        + Duration::seconds(int(9))
        + Duration::milliseconds(millis - offset);
    Some(date.format("%Y-%m-%dT%H:%M:%S%.3fZ").to_string())
}

fn is_null(text: &str) -> bool {
    matches!(text, "" | "~" | "null" | "Null" | "NULL")
}

fn boolean(text: &str) -> Option<bool> {
    match text {
        "true" | "True" | "TRUE" => Some(true),
        "false" | "False" | "FALSE" => Some(false),
        _ => None,
    }
}

/// What an unquoted scalar is.
fn plain(text: String) -> Yaml {
    if is_null(&text) {
        Yaml::Null
    } else if let Some(value) = boolean(&text) {
        Yaml::Bool(value)
    } else if INT.is_match(&text) || (FLOAT.is_match(&text) && !text.ends_with('_')) {
        Yaml::Number(number(&text))
    } else if let Some(date) = timestamp(&text) {
        Yaml::Date(date)
    } else {
        Yaml::String(text)
    }
}

fn tagged(text: String, tag: &Tag) -> Result<Yaml, String> {
    if tag.handle.is_empty() && tag.suffix == "!" {
        return Ok(Yaml::String(text));
    }
    let unknown = || format!("unknown tag !<{}{}>", tag.handle, tag.suffix);
    if tag.handle != CORE_TAG {
        return Err(unknown());
    }
    if tag.suffix == "str" {
        return Ok(Yaml::String(text));
    }
    let value = plain(text);
    let fits = matches!(
        (tag.suffix.as_str(), &value),
        ("null", Yaml::Null)
            | ("bool", Yaml::Bool(_))
            | ("int" | "float", Yaml::Number(_))
            | ("timestamp", Yaml::Date(_))
    );
    if fits {
        Ok(value)
    } else {
        Err(unknown())
    }
}

/// A mapping key, as JavaScript turns it into a property name.
fn key(value: Yaml) -> Result<String, String> {
    match value {
        Yaml::String(text) | Yaml::Date(text) => Ok(text),
        Yaml::Null => Ok("null".to_string()),
        Yaml::Bool(flag) => Ok(flag.to_string()),
        Yaml::Number(n) => Ok(n.to_string()),
        Yaml::Seq(_) | Yaml::Map(_) => Err("a mapping key must be a scalar".to_string()),
    }
}

struct Events<'a>(Parser<std::str::Chars<'a>>);

impl Events<'_> {
    fn next(&mut self) -> Result<Event, String> {
        match self.0.next_token() {
            Ok((event, _)) => Ok(event),
            Err(error) => Err(error.to_string()),
        }
    }

    fn node(&mut self, event: Event, depth: usize) -> Result<Yaml, String> {
        if depth > MAX_DEPTH {
            return Err("the document is nested too deeply".to_string());
        }
        let collection = |tag: Option<Tag>, name: &str| match tag {
            Some(tag) if tag.handle != CORE_TAG || tag.suffix != name => {
                Err(format!("unknown tag !<{}{}>", tag.handle, tag.suffix))
            }
            _ => Ok(()),
        };
        match event {
            Event::Scalar(text, style, ..)
                if style != TScalarStyle::DoubleQuoted && text.contains(is_non_printable) =>
            {
                Err("the stream contains non-printable characters".to_string())
            }
            Event::Scalar(text, style, _, tag) => match tag {
                Some(tag) => tagged(text, &tag),
                None if style == TScalarStyle::Plain => Ok(plain(text)),
                None => Ok(Yaml::String(text)),
            },
            Event::SequenceStart(_, tag) => {
                collection(tag, "seq")?;
                let mut items = Vec::new();
                loop {
                    match self.next()? {
                        Event::SequenceEnd => return Ok(Yaml::Seq(items)),
                        event => items.push(self.node(event, depth + 1)?),
                    }
                }
            }
            Event::MappingStart(_, tag) => {
                collection(tag, "map")?;
                let mut entries = Vec::new();
                let mut seen = HashSet::new();
                loop {
                    let event = self.next()?;
                    if event == Event::MappingEnd {
                        return Ok(Yaml::Map(entries));
                    }
                    let merge = matches!(&event, Event::Scalar(text, TScalarStyle::Plain, _, None) if text == "<<");
                    if merge {
                        return Err("merge keys are not allowed".to_string());
                    }
                    let name = key(self.node(event, depth + 1)?)?;
                    if !seen.insert(name.clone()) {
                        return Err("duplicated mapping key".to_string());
                    }
                    let event = self.next()?;
                    entries.push((name, self.node(event, depth + 1)?));
                }
            }
            Event::Alias(_) => Err("aliases are not allowed".to_string()),
            _ => Err("unexpected end of the document".to_string()),
        }
    }
}

/// js-yaml refuses these outside double quotes and comments.
fn is_non_printable(c: char) -> bool {
    matches!(c, '\0'..='\u{8}' | '\u{b}' | '\u{c}' | '\u{e}'..='\u{1f}' | '\u{7f}'..='\u{84}' | '\u{86}'..='\u{9f}' | '\u{fffe}' | '\u{ffff}')
}

/// The single document of `text`; an empty one is null.
///
/// # Errors
/// On invalid YAML, a second document, an alias, a merge key, a repeated key or an unknown tag. The
/// wording is not that of js-yaml.
pub fn load(text: &str) -> Result<Yaml, String> {
    if text.contains('\0') {
        return Err("the stream contains non-printable characters".to_string());
    }
    let mut events = Events(Parser::new_from_str(text));
    let mut document = None;
    loop {
        match events.next()? {
            Event::StreamEnd => return Ok(document.unwrap_or(Yaml::Null)),
            Event::DocumentStart if document.is_some() => {
                return Err("expected a single document in the stream".to_string());
            }
            Event::Nothing | Event::StreamStart | Event::DocumentStart | Event::DocumentEnd => {}
            event => document = Some(events.node(event, 0)?),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn value(text: &str) -> Yaml {
        load(&format!("k: {text}"))
            .unwrap()
            .get("k")
            .unwrap()
            .clone()
    }

    #[test]
    fn resolves_scalars_as_js_yaml_does() {
        for text in [
            "yes", "on", "\"1\"", "'true'", "08", "1:30x", "+.5", "0_", "!!str 1",
        ] {
            assert!(matches!(value(text), Yaml::String(_)), "{text}");
        }
        for (text, number) in [
            ("12", 12.0),
            ("-0x1F", -31.0),
            ("017", 15.0),
            ("0b1_0", 2.0),
            ("1:30", 90.0),
            ("1_000.5", 1000.5),
            (".5", 0.5),
        ] {
            assert_eq!(value(text), Yaml::Number(number), "{text}");
        }
        assert_eq!(value("TRUE"), Yaml::Bool(true));
        assert_eq!(value("~"), Yaml::Null);
        for (text, date) in [
            ("2026-01-02", "2026-01-02T00:00:00.000Z"),
            ("2026-13-45", "2027-02-14T00:00:00.000Z"),
            ("2026-1-2 3:04:05.6789 -03:30", "2026-01-02T06:34:05.678Z"),
            ("2026-01-02t23:00:00Z", "2026-01-02T23:00:00.000Z"),
        ] {
            assert_eq!(value(text), Yaml::Date(date.to_string()), "{text}");
        }
    }

    #[test]
    fn refuses_what_could_blow_up() {
        assert_eq!(
            load("a: &x [1]\nb: *x").unwrap_err(),
            "aliases are not allowed"
        );
        assert!(load("a: {<<: {b: 1}}").is_err());
        assert!(load("a: 1\na: 2").is_err());
        assert!(load("a: !!js/function x").is_err());
        assert!(load("a: 1\n...\nb: 2").is_err());
        assert!(load(&"[".repeat(100_000)).is_err());
    }
}
