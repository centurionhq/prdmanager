//! A design system from and to files (`system-from-files.ts`, `token-export.ts`, `system-archive.ts`,
//! `convertTokens` and `plainProse` of `@prdm/design-content`). What comes in is untrusted: it is only
//! read, links and markup are dropped from the prose, and a token outside the grammar is left out and
//! reported. `None` is what Node refuses.

use std::{
    io::{Cursor, Read as _, Write as _},
    sync::LazyLock,
};

use prdm_design_html::system::{is_token_value, tokens_to_css, SystemDocument, TokenKind, Tokens};
use regex::Regex;
use serde_json::{json, Map, Value};

/// `MAX_ARCHIVE_BYTES`.
pub(super) const MAX_ARCHIVE_BYTES: usize = 1024 * 1024;
const MAX_ENTRY_BYTES: u64 = 3 * 40 * 20_000;
const TEXT_CHARS: usize = 20_000;
const NOTES_CHARS: usize = 5_000;
const MAX_REPORTED: usize = 100;
const MAX_NESTING: usize = 4;
const FORMAT: &str = "centurion.design-system";
const TOKENS_FORMAT: &str = "centurion.design-tokens";
const DOCUMENT: &str = "design-system.json";
const NAMES: [&str; 3] = [DOCUMENT, "tokens.json", "tokens.css"];

fn pattern(source: &str) -> Regex {
    #[allow(clippy::unwrap_used)] // constants, covered by the tests
    Regex::new(source).unwrap()
}

static GROUPS: LazyLock<[(TokenKind, Regex); 4]> = LazyLock::new(|| {
    [
        (
            TokenKind::Typography,
            "font|text|leading|tracking|weight|stretch",
        ),
        (TokenKind::Spacing, "space|section|container"),
        (TokenKind::Radius, "radius"),
        (TokenKind::Shadow, "elev|shadow|sombra|focus-ring"),
    ]
    .map(|(kind, names)| (kind, pattern(&format!("^--(?:{names})(?:-|$)"))))
});
static DECLARATION: LazyLock<Regex> =
    LazyLock::new(|| pattern(r"(?:^|[^0-9A-Za-z_-])(--[0-9A-Za-z_-]{1,64})\s*:\s*"));
static TOKEN_NAME: LazyLock<Regex> = LazyLock::new(|| pattern("^--[a-z][a-z0-9-]{0,63}$"));
static DARK: LazyLock<Regex> =
    LazyLock::new(|| pattern(r#"prefers-color-scheme:\s*dark|data-theme=["']?dark"#));
static PROSE: LazyLock<[(Regex, &str); 5]> = LazyLock::new(|| {
    [
        (r"(?s)<!--.*?-->", ""),
        (
            r"(?is)<script\b.*?(?:</script>|$)|<style\b.*?(?:</style>|$)",
            "",
        ),
        (r"(?i)</?[a-z][^<>]{0,2000}>", ""),
        (r"!?\[([^\[\]\n]{0,300})\]\([^()\n]{0,2000}\)", "$1"),
        (
            r"(?i)\b(?:[a-z][a-z0-9+.-]{0,30}://|www\.|data:|javascript:)\S*",
            "",
        ),
    ]
    .map(|(source, with)| (pattern(source), with))
});

/// Prose with no markup and no address: it ends up in prompts and in the catalog.
pub(super) fn plain_prose(text: &str) -> String {
    let mut text = text.to_owned();
    for (found, with) in PROSE.iter() {
        text = found.replace_all(&text, *with).into_owned();
    }
    text.trim().to_owned()
}

fn without_comments(css: &str) -> String {
    let mut result = String::new();
    let mut rest = css;
    while let Some(open) = rest.find("/*") {
        let Some(close) = rest[open + 2..].find("*/") else {
            break;
        };
        result.push_str(&rest[..open]);
        rest = &rest[open + 2 + close + 2..];
    }
    result + rest
}

/// The declarations of the root, light and dark apart, each name once with its last value.
fn walk(text: &str, dark: bool, nesting: usize, found: &mut [Map<String, Value>; 2]) {
    let mut at = 0;
    while let Some(open) = text[at..].find('{').map(|open| open + at) {
        let mut depth = 1;
        let mut end = open + 1;
        for byte in text.bytes().skip(open + 1) {
            if depth == 0 {
                break;
            }
            depth += i32::from(byte == b'{') - i32::from(byte == b'}');
            end += 1;
        }
        let selector = text[at..open].trim();
        let mut close = end.saturating_sub(1).max(open + 1);
        while !text.is_char_boundary(close) {
            close -= 1;
        }
        let body = &text[open + 1..close];
        let asks_dark = dark || DARK.is_match(selector);
        if selector.starts_with("@media") {
            if asks_dark && nesting < MAX_NESTING {
                walk(body, true, nesting + 1, found);
            }
        } else if selector.contains(":root") {
            for declaration in body.split(';') {
                let Some(name) = DECLARATION.captures(declaration) else {
                    continue;
                };
                let (Some(all), Some(name)) = (name.get(0), name.get(1)) else {
                    continue;
                };
                let value = &declaration[all.end()..];
                if !value.is_empty() {
                    found[usize::from(asks_dark)]
                        .insert(name.as_str().to_owned(), value.trim().into());
                }
            }
        }
        at = end;
    }
}

/// The tokens of a stylesheet and the names left out.
pub(super) fn convert_tokens(css: &str) -> (Tokens, Vec<String>) {
    let mut tokens = Tokens::default();
    let mut omitted = Vec::new();
    let mut found = [Map::new(), Map::new()];
    walk(&without_comments(css), false, 0, &mut found);
    for (dark, map) in found.into_iter().enumerate() {
        for (name, value) in map {
            let kind = GROUPS
                .iter()
                .find(|(_, names)| names.is_match(&name))
                .map_or(TokenKind::Color, |(kind, _)| *kind);
            let group = match (kind, dark == 1) {
                (TokenKind::Color, false) => Some(&mut tokens.color.light),
                (TokenKind::Color, true) => Some(&mut tokens.color.dark),
                (_, true) => None,
                (TokenKind::Typography, _) => Some(&mut tokens.typography),
                (TokenKind::Spacing, _) => Some(&mut tokens.spacing),
                (TokenKind::Radius, _) => Some(&mut tokens.radius),
                (TokenKind::Shadow, _) => Some(&mut tokens.shadow),
            };
            let valid = TOKEN_NAME.is_match(&name)
                && value.as_str().is_some_and(|v| is_token_value(kind, v));
            match group {
                Some(group) if valid => {
                    group.insert(name, value);
                }
                _ => omitted.push(name),
            }
        }
    }
    (tokens, omitted)
}

fn merge(into: &mut Tokens, from: Tokens) {
    into.color.light.extend(from.color.light);
    into.color.dark.extend(from.color.dark);
    into.typography.extend(from.typography);
    into.spacing.extend(from.spacing);
    into.radius.extend(from.radius);
    into.shadow.extend(from.shadow);
}

pub(super) fn blank(name: &str) -> SystemDocument {
    SystemDocument {
        name: name.to_owned(),
        category: String::new(),
        rules: String::new(),
        voice: String::new(),
        image_rules: String::new(),
        tokens: Tokens::default(),
        components: Vec::new(),
    }
}

/// The body of the voice section of a DESIGN.md.
fn voice(markdown: &str) -> String {
    let mut lines = markdown.split_inclusive('\n');
    let heading = lines.by_ref().find(|line| {
        line.starts_with("## ") && line.ends_with('\n') && line[3..].contains("Voice")
    });
    heading.map_or_else(String::new, |_| {
        lines.take_while(|line| !line.starts_with("## ")).collect()
    })
}

fn tokens_from_json(text: &str) -> Option<Tokens> {
    let value: Value = serde_json::from_str(text).ok()?;
    let file = value.as_object()?;
    if file.len() != 3 || file.get("format")? != TOKENS_FORMAT || file.get("version")? != 1 {
        return None;
    }
    let tokens: Tokens = serde_json::from_value(file.get("tokens")?.clone()).ok()?;
    tokens.validate().ok()?;
    Some(tokens)
}

/// The document of the files and what of them was not understood, or why they make no design system.
pub(super) fn from_files(
    name: &str,
    files: &[(String, String)],
) -> Result<(SystemDocument, Vec<String>), String> {
    let mut document = blank(name);
    let mut unrecognized = Vec::new();
    let mut used = 0;
    for (file, content) in files {
        let extension = file.rsplit('.').next().unwrap_or_default().to_lowercase();
        if extension == "css" {
            let (tokens, omitted) = convert_tokens(content);
            merge(&mut document.tokens, tokens);
            unrecognized.extend(omitted.iter().map(|token| format!("{file}: {token}")));
            used += 1;
        } else if extension == "md" {
            // Before reading it: the size is what bounds the work.
            if content.encode_utf16().count() > TEXT_CHARS {
                return Err(format!("{file} is too long"));
            }
            document.rules = plain_prose(content);
            document.voice = plain_prose(&voice(content));
            if document.voice.encode_utf16().count() > NOTES_CHARS {
                return Err(format!("the voice section of {file} is too long"));
            }
            used += 1;
        } else if let Some(tokens) = (extension == "json")
            .then(|| tokens_from_json(content))
            .flatten()
        {
            merge(&mut document.tokens, tokens);
            used += 1;
        } else {
            unrecognized.push(file.clone());
        }
    }
    unrecognized.truncate(MAX_REPORTED);
    if used == 0 {
        return Err("nothing in those files is a design system: send CSS variables, a DESIGN.md or a token JSON".to_owned());
    }
    Ok((document, unrecognized))
}

/// What each file gives, so a person can see it before anything is created.
pub(super) fn describe(files: &[(String, String)]) -> Vec<Value> {
    files
        .iter()
        .map(|file| {
            let read = from_files("x", std::slice::from_ref(file));
            let Ok((document, unrecognized)) = read else {
                return json!({ "name": file.0, "recognized": false, "colors": 0, "typography": 0,
                    "spacing": 0, "radius": 0, "shadow": 0, "prose": false, "ignored": [] });
            };
            let tokens = &document.tokens;
            let mut colors: Vec<&String> = tokens.color.light.keys().chain(tokens.color.dark.keys()).collect();
            colors.sort_unstable();
            colors.dedup();
            let ignored: Vec<String> = unrecognized
                .iter()
                .map(|entry| entry.get(file.0.len() + 2..).unwrap_or_default().to_owned())
                .collect();
            json!({ "name": file.0, "recognized": true, "colors": colors.len(),
                "typography": tokens.typography.len(), "spacing": tokens.spacing.len(),
                "radius": tokens.radius.len(), "shadow": tokens.shadow.len(),
                "prose": !document.rules.is_empty() || !document.voice.is_empty(), "ignored": ignored })
        })
        .collect()
}

/// `JSON.stringify(value, null, 2)` and a newline.
fn written(value: &Value) -> String {
    format!(
        "{}\n",
        serde_json::to_string_pretty(value).unwrap_or_default()
    )
}

pub(super) fn tokens_to_json(tokens: &Tokens) -> String {
    written(&json!({ "format": TOKENS_FORMAT, "version": 1, "tokens": tokens }))
}

/// Which theme key a token goes under, by the prefix of its name.
const KEYS: [(&str, &str); 9] = [
    ("font", "fontFamily"),
    ("text", "fontSize"),
    ("leading", "lineHeight"),
    ("tracking", "letterSpacing"),
    ("weight", "fontWeight"),
    ("space", "spacing"),
    ("radius", "borderRadius"),
    ("elev", "boxShadow"),
    ("shadow", "boxShadow"),
];

pub(super) fn tokens_to_tailwind(tokens: &Tokens) -> String {
    let mut extend: Map<String, Value> = Map::new();
    let mut add = |key: &str, name: &str, value: &Value| {
        let group = extend.entry(key).or_insert_with(|| json!({}));
        group[name] = value.clone();
    };
    for (name, value) in &tokens.color.light {
        add("colors", name.get(2..).unwrap_or_default(), value);
    }
    for (group, fallback) in [
        (&tokens.typography, "fontSize"),
        (&tokens.spacing, "spacing"),
        (&tokens.radius, "borderRadius"),
        (&tokens.shadow, "boxShadow"),
    ] {
        for (name, value) in group {
            let bare = name.get(2..).unwrap_or_default();
            let (prefix, key) = KEYS
                .into_iter()
                .find(|(prefix, _)| {
                    bare.strip_prefix(prefix)
                        .is_some_and(|rest| rest.is_empty() || rest.starts_with('-'))
                })
                .unwrap_or(("", fallback));
            let name = if bare == prefix {
                "DEFAULT"
            } else if prefix.is_empty() {
                bare
            } else {
                &bare[prefix.len() + 1..]
            };
            add(key, name, value);
        }
    }
    let config = json!({ "theme": { "extend": extend } });
    format!(
        "export default {};\n",
        serde_json::to_string_pretty(&config).unwrap_or_default()
    )
}

/// The archive of a system.
pub(super) fn pack(document: &SystemDocument) -> Option<Vec<u8>> {
    let whole = written(&json!({ "format": FORMAT, "version": 1, "document": document }));
    let entries = [
        (DOCUMENT, whole),
        ("tokens.json", tokens_to_json(&document.tokens)),
        ("tokens.css", tokens_to_css(&document.tokens)),
    ];
    let mut writer = zip::ZipWriter::new(Cursor::new(Vec::new()));
    for (name, content) in entries {
        writer
            .start_file(name, zip::write::SimpleFileOptions::default())
            .ok()?;
        writer.write_all(content.as_bytes()).ok()?;
    }
    Some(writer.finish().ok()?.into_inner())
}

/// How many entries the end of the archive says it has: a name twice would otherwise be read once.
fn declared_entries(archive: &[u8]) -> Option<usize> {
    let at = archive.windows(4).rposition(|w| w == b"PK\x05\x06")?;
    let count = archive.get(at + 10..at + 12)?;
    Some(usize::from(u16::from_le_bytes([count[0], count[1]])))
}

/// The document of an archive, still to be validated. Only the names this format has are accepted, so no
/// path can lead anywhere, and every size is bounded. A refusal is worded as `unpackSystem` words it.
pub(super) fn unpack(archive: &[u8]) -> Result<Value, &'static str> {
    const UNREADABLE: &str = "not a design system archive";
    const FOREIGN: &str = "the archive has a file that is not part of a design system";
    const HUGE: &str = "the archive has a file that is too large";
    if archive.len() > MAX_ARCHIVE_BYTES {
        return Err("the archive is too large");
    }
    let mut zip = zip::ZipArchive::new(Cursor::new(archive)).map_err(|_| UNREADABLE)?;
    let declared = declared_entries(archive).ok_or(UNREADABLE)?;
    let mut content = None;
    for at in 0..zip.len() {
        let entry = zip.by_index(at).map_err(|_| UNREADABLE)?;
        // An error is a name that is no text.
        let name = entry.name().map_err(|_| FOREIGN)?.into_owned();
        if !NAMES.contains(&name.as_str()) {
            return Err(FOREIGN);
        }
        if entry.size() > MAX_ENTRY_BYTES {
            return Err(HUGE);
        }
        if name == DOCUMENT {
            let mut bytes = Vec::new();
            // The size the archive states is not to be trusted while inflating.
            entry
                .take(MAX_ENTRY_BYTES + 1)
                .read_to_end(&mut bytes)
                .map_err(|_| UNREADABLE)?;
            if bytes.len() as u64 > MAX_ENTRY_BYTES {
                return Err(HUGE);
            }
            content = Some(bytes);
        }
    }
    // A name twice is read once.
    if declared != zip.len() {
        return Err(FOREIGN);
    }
    let content = content.ok_or("the archive has no design-system.json")?;
    let value: Value = serde_json::from_slice(&content).map_err(|_| UNREADABLE)?;
    let file = value.as_object().ok_or(UNREADABLE)?;
    let known = file.len() <= 3
        && file.get("format").is_some_and(|format| format == FORMAT)
        && file.get("version").is_some_and(|version| version == 1);
    let document = file.get("document").filter(|_| known);
    document.cloned().ok_or(UNREADABLE)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn files_become_a_system_that_goes_and_comes_back() {
        let files = [
            (
                "a.css".to_owned(),
                ":root{--bg:#ffffff;--space-1:4px;--bad:url(x)}@media (prefers-color-scheme: dark){:root{--bg:#000000}}".to_owned(),
            ),
            (
                "DESIGN.md".to_owned(),
                "# X\nSee [this](https://example.com) <b>now</b>\n## Voice\nPlain.\n## Other\n".to_owned(),
            ),
        ];
        let (document, unrecognized) = from_files("Mine", &files).unwrap();
        assert_eq!(unrecognized, ["a.css: --bad"]);
        assert_eq!(document.voice, "Plain.");
        assert!(document.rules.contains("See this now"));
        assert_eq!(document.tokens.color.dark["--bg"], "#000000");
        assert_eq!(unpack(&pack(&document).unwrap()).unwrap()["name"], "Mine");
        assert_eq!(unpack(b"no").unwrap_err(), "not a design system archive");
        assert!(
            tokens_to_tailwind(&document.tokens).contains("\"spacing\": {\n        \"1\": \"4px\"")
        );
        assert!(from_files("x", &[("a.txt".to_owned(), String::new())]).is_err());
    }
}
