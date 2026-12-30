//! What is checked before a design is delivered, and what a hand edit may not bring in (`validate.ts`): every
//! screen is a whole HTML document, with no broken or external references and nothing that would be removed to
//! serve it.

use std::collections::HashSet;

use crate::deck::check_deck;
use crate::dom::{Data, Document, ElementRef, ROOT};
use crate::js::{self, regex};
use crate::parse::parse_document;
use crate::paths::{resolve_design_reference, resolve_image_reference};
use crate::sanitize::{has, unescape_names, HTML_ELEMENTS, SVG_ELEMENTS};

const REFERENCE_ATTRIBUTES: &str = "href src srcset poster data action formaction ping background";
/// SVG attributes that take `url()` as CSS does.
const PAINT_ATTRIBUTES: &str =
    "fill stroke filter mask clip-path marker-start marker-mid marker-end";

regex!(EXTERNAL, r"\A\s*(?:(?i-u:[a-z][a-z0-9+.\-]*):|/)");
regex!(HARMLESS_DATA, r"\A(?i-u:data:(image|font)/)");
regex!(
    CSS_URL,
    r#"(?:(?i-u:url)\(\s*["']?|(?i-u:@import)\s+["'])([^"')\s]+)"#
);
regex!(IMAGE_SET, r"(?i-u:image-set)\(((?:[^()]|\([^()]*\))*)");
regex!(URL_CALLS, r"(?i-u:url)\([^)]*\)");
regex!(FORMAT_BEFORE, r"(?i-u:type)\(\s*\z");
regex!(DOCTYPE, r"\A(?i-u:<!doctype html>)");
regex!(HEAD, r"(?i-u:<head)[\s>]");
regex!(BODY, r"(?i-u:<body)[\s>]");
regex!(END, r"(?i-u:</body>)\s*(?i-u:</html>)\z");

#[derive(Clone, Debug, PartialEq, Eq, serde::Serialize)]
pub struct Issue {
    pub path: String,
    pub code: &'static str,
    pub message: String,
}

type Report<'a> = dyn FnMut(&'static str, String) + 'a;

fn check_reference(reference: &str, path: &str, files: &HashSet<&str>, report: &mut Report<'_>) {
    let value = js::trim(reference);
    if value.is_empty() || value.starts_with('#') || HARMLESS_DATA.is_match(value) {
        return;
    }
    let shown = js::head(value, 80);
    if EXTERNAL.is_match(value) {
        let message = format!("\"{shown}\" points outside the design");
        return report("external_reference", message);
    }
    if !resolve_design_reference(path, value).is_some_and(|t| files.contains(t.as_str())) {
        let message = format!("\"{shown}\" is not a file of the design");
        report("broken_reference", message);
    }
}

/// The quoted strings that are not a `type("…")`, which names a format rather than an address.
fn bare_strings(css: &str) -> Vec<&str> {
    let quote = |c: char| c == '"' || c == '\'';
    let mut found = Vec::new();
    let mut from = 0;
    while let Some(open) = css[from..].find(quote).map(|at| from + at) {
        let Some(close) = css[open + 1..].find(quote).map(|at| open + 1 + at) else {
            break;
        };
        if FORMAT_BEFORE.is_match(&css[..open]) {
            from = open + 1;
        } else {
            found.push(&css[open + 1..close]);
            from = close + 1;
        }
    }
    found
}

fn check_css(css: &str, path: &str, files: &HashSet<&str>, report: &mut Report<'_>) {
    // Read as the preview reads it: an escaped letter is that letter.
    let named = unescape_names(css);
    for found in CSS_URL.captures_iter(&named) {
        check_reference(&found[1], path, files, report);
    }
    for set in IMAGE_SET.captures_iter(&named) {
        // What is written with `url()` was read above.
        let rest = URL_CALLS.replace_all(&set[1], "");
        for reference in bare_strings(&rest) {
            check_reference(reference, path, files, report);
        }
    }
}

fn check_element(
    document: &Document,
    at: usize,
    element: ElementRef<'_>,
    path: &str,
    files: &HashSet<&str>,
    report: &mut Report<'_>,
) {
    let tag = element.tag;
    if tag == "script" {
        let message = "scripts do not run in a design; remove the <script>";
        return report("script", message.to_owned());
    }
    if !(has(HTML_ELEMENTS, tag) || has(SVG_ELEMENTS, tag) || tag == "link" || tag == "meta") {
        let message = format!("<{tag}> is removed when the design is shown");
        return report("forbidden_element", message);
    }
    if tag == "meta" && element.attrs.iter().any(|a| a.name == "http-equiv") {
        let message = "<meta http-equiv> is removed";
        return report("forbidden_element", message.to_owned());
    }
    for attr in element.attrs {
        let (name, value) = (attr.name.as_str(), attr.value.as_str());
        if name.starts_with("on") {
            let message = format!("the \"{name}\" handler does not run; remove it");
            report("script", message);
        } else if tag == "img" && name == "src" && resolve_image_reference(path, value).is_some() {
            // An attached image is not one of the design's files.
        } else if has(REFERENCE_ATTRIBUTES, name) {
            check_reference(value, path, files, report);
        } else if name == "style" || (has(PAINT_ATTRIBUTES, name) && has(SVG_ELEMENTS, tag)) {
            check_css(value, path, files, report);
        }
    }
    if tag == "style" {
        let css: String = document.nodes[at]
            .children
            .iter()
            .filter_map(|&c| match &document.nodes[c].data {
                Data::Text(value) => Some(value.as_str()),
                _ => None,
            })
            .collect();
        check_css(&css, path, files, report);
    }
}

/// `without(source, "<!--", "-->")`: an unterminated comment goes to the end.
fn without_comments(source: &str) -> String {
    let mut kept = String::new();
    let mut rest = source;
    while let Some(start) = rest.find("<!--") {
        kept.push_str(&rest[..start]);
        match rest[start + 4..].find("-->") {
            Some(end) => rest = &rest[start + 4 + end + 3..],
            None => return kept,
        }
    }
    kept.push_str(rest);
    kept
}

/// A document that was cut short, or never closed, parses without complaint; its source says so.
fn is_whole(source: &str) -> bool {
    let bare = without_comments(source);
    let bare = js::trim(&bare);
    [&DOCTYPE, &HEAD, &BODY, &END]
        .iter()
        .all(|pattern| pattern.is_match(bare))
}

/// The issues of the files, as `(path, content)`; `deck` also checks the slides of `index.html`.
#[must_use]
pub fn validate_design(sources: &[(&str, &str)], deck: bool) -> Vec<Issue> {
    let files: HashSet<&str> = sources.iter().map(|(path, _)| *path).collect();
    let mut issues = Vec::new();
    if !files.iter().any(|path| path.ends_with(".html")) {
        issues.push(Issue {
            path: "index.html".to_owned(),
            code: "no_screen",
            message: "the design has no HTML screen".to_owned(),
        });
    }
    for &(path, content) in sources {
        let mut report = |code, message| {
            issues.push(Issue {
                path: path.to_owned(),
                code,
                message,
            });
        };
        if path.ends_with(".css") {
            check_css(content, path, &files, &mut report);
        }
        if !path.ends_with(".html") {
            continue;
        }
        if !is_whole(content) {
            let message = "it needs <!doctype html>, <head>, <body> and to end with </body></html>";
            report("incomplete_document", message.to_owned());
        }
        let document = match parse_document(content) {
            Ok(document) => document,
            Err(error) => {
                report("too_complex", error.to_string());
                continue;
            }
        };
        for at in document.descendants(ROOT) {
            if let Some(element) = document.element(at) {
                check_element(&document, at, element, path, &files, &mut report);
            }
        }
        if deck && path == "index.html" {
            for issue in check_deck(content).unwrap_or_default() {
                report(issue.code(), issue.message());
            }
        }
    }
    issues
}

#[cfg(test)]
mod tests {
    use super::*;

    const WHOLE: &str = "<!doctype html><html><head></head><body>BODY</body></html>";

    fn codes(body: &str) -> Vec<&'static str> {
        let screen = WHOLE.replace("BODY", body);
        let files = [("index.html", screen.as_str()), ("b.html", WHOLE)];
        validate_design(&files, false)
            .into_iter()
            .map(|issue| issue.code)
            .collect()
    }

    #[test]
    fn what_would_be_removed_or_points_outside_is_told() {
        assert!(codes(r##"<a href="b.html">x</a><a href="#y">y</a>"##).is_empty());
        assert_eq!(codes("<script></script>"), ["script"]);
        assert_eq!(codes("<p onclick=x>a</p>"), ["script"]);
        assert_eq!(codes("<iframe></iframe>"), ["forbidden_element"]);
        assert_eq!(
            codes("<a href=https://x.test>a</a>"),
            ["external_reference"]
        );
        assert_eq!(codes("<img src=c.png>"), ["broken_reference"]);
        let set = r#"<p style='a: image-set("//x.test/a" 1x type("image/png"))'>a</p>"#;
        assert_eq!(codes(set), ["external_reference"]);
        let cut = validate_design(&[("index.html", "<p>a")], false);
        assert_eq!(cut[0].code, "incomplete_document");
    }
}
