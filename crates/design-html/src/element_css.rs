//! The CSS of a screen that reaches one element (`element-css.ts`): the rules whose selector can match it, what
//! holds it or what it holds, and the ones that hold for the whole screen. Every scan goes forward once.

use std::collections::HashSet;

use crate::js::{self, regex};

/// What a selector can name of the elements looked at.
#[derive(Debug, Default)]
pub struct Subjects {
    pub tags: HashSet<String>,
    pub classes: HashSet<String>,
    pub ids: HashSet<String>,
}

/// `@media`, `@supports`, `@container` and `@layer` hold rules; deeper than this they are left out.
const MAX_NESTING: usize = 4;

regex!(GROUPING, r"\A@(?i-u:(media|supports|container|layer)\b)");
regex!(ALWAYS, r"\A(\*|(?i-u::root|html))");
regex!(
    NOT_A_SIMPLE_PART,
    r"\[[^\]\[]*\]|::?[A-Za-z0-9_-]+(\([^()]*\))?"
);
regex!(TAG, r"\A[A-Za-z][A-Za-z0-9-]*");
regex!(NAMED, r"([.#])([A-Za-z0-9_-]+)");

fn without_comments(css: &str) -> String {
    let mut result = String::new();
    let mut copied = 0;
    while let Some(start) = css[copied..].find("/*").map(|at| at + copied) {
        result.push_str(&css[copied..start]);
        result.push(' ');
        copied = css[start + 2..]
            .find("*/")
            .map_or(css.len(), |end| start + 2 + end + 2);
    }
    result.push_str(&css[copied..]);
    result
}

/// Where the next of `stops` is, outside of strings; the length when there is none.
fn next(css: &[u8], from: usize, stops: &[u8]) -> usize {
    let mut quote = None;
    let mut at = from;
    while at < css.len() {
        let byte = css[at];
        match quote {
            Some(_) if byte == b'\\' => at += 1,
            Some(q) if q == byte => quote = None,
            None if byte == b'"' || byte == b'\'' => quote = Some(byte),
            None if stops.contains(&byte) => return at,
            Some(_) | None => {}
        }
        at += 1;
    }
    css.len()
}

/// The blocks of a stylesheet: what is before each `{` and what is inside it. Statements are skipped.
fn blocks(css: &str) -> Vec<(&str, &str)> {
    let bytes = css.as_bytes();
    let mut found = Vec::new();
    let mut at = 0;
    while at < bytes.len() {
        let open = next(bytes, at, b"{;}");
        if bytes.get(open) != Some(&b'{') {
            at = open + 1;
            continue;
        }
        let mut depth = 1usize;
        let mut end = open;
        while depth > 0 && end < bytes.len() {
            end = next(bytes, end + 1, b"{}");
            if bytes.get(end) == Some(&b'{') {
                depth += 1;
            } else {
                depth -= 1;
            }
        }
        let end = end.min(bytes.len());
        found.push((js::trim(&css[at..open]), &css[open + 1..end]));
        at = end + 1;
    }
    found
}

/// Whether the last part of one selector can be one of the subjects.
fn reaches(selector: &str, subjects: &Subjects) -> bool {
    let compound = js::trim(selector)
        .rsplit(|c| js::space(c) || matches!(c, '>' | '+' | '~'))
        .next()
        .unwrap_or("");
    let always = ALWAYS.find(compound).is_some_and(|found| {
        !compound[found.end()..]
            .starts_with(|c: char| c.is_ascii_alphanumeric() || c == '_' || c == '-')
    });
    if always {
        return true;
    }
    let bare = NOT_A_SIMPLE_PART.replace_all(compound, "");
    if let Some(tag) = TAG.find(&bare) {
        if !subjects.tags.contains(&tag.as_str().to_ascii_lowercase()) {
            return false;
        }
    }
    NAMED.captures_iter(&bare).all(|named| {
        let set = if &named[1] == "." {
            &subjects.classes
        } else {
            &subjects.ids
        };
        set.contains(&named[2])
    })
}

fn rules_that_reach(css: &str, subjects: &Subjects, depth: usize) -> Vec<String> {
    let mut rules = Vec::new();
    for (prelude, body) in blocks(css) {
        if prelude.starts_with('@') {
            if GROUPING.is_match(prelude) && depth < MAX_NESTING {
                let inner = rules_that_reach(body, subjects, depth + 1);
                if !inner.is_empty() {
                    rules.push(format!("{prelude} {{\n{}\n}}", inner.join("\n")));
                }
            }
        } else if prelude.split(',').any(|s| reaches(s, subjects)) {
            rules.push(format!("{prelude} {{{body}}}"));
        }
    }
    rules
}

#[must_use]
pub fn css_reaching(sheets: &[String], subjects: &Subjects) -> String {
    sheets
        .iter()
        .flat_map(|sheet| rules_that_reach(&without_comments(sheet), subjects, 0))
        .collect::<Vec<_>>()
        .join("\n")
}
