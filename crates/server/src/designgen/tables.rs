//! A rule that gives a table row or cell another display takes it out of its table: the columns no longer
//! line up. Nothing gets wider, so neither the markup checks nor the phone one sees it.

use std::{collections::BTreeSet, sync::LazyLock};

use regex::Regex;

static STYLE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(?is)<style[^>]*>(.*?)</style>").expect("a pattern"));
static TABLE_PART: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r#"(?i)<(tr|td|th)\b[^>]*?\sclass\s*=\s*"([^"]*)""#).expect("a pattern")
});
static BREAKS: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(?i)(^|;)\s*display\s*:\s*(block|inline|inline-block|flex|inline-flex|grid)\b")
        .expect("a pattern")
});
/// `.a`, `tr.a`, `td.a`: a rule that reaches whatever has the class, wherever it is.
static CLASS: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"^(?:tr|td|th)?\.([A-Za-z0-9_-]+)$").expect("a pattern"));

/// The classes that a rule outside any `@` block takes out of a table. Rules for a narrow screen, which
/// stack a whole table on purpose, are inside one.
fn breaking(css: &str, classes: &mut BTreeSet<String>) {
    let (mut depth, mut start, mut selectors) = (0, 0, "");
    for (at, c) in css.char_indices() {
        match c {
            '{' => {
                if depth == 0 {
                    selectors = css[start..at].rsplit("*/").next().unwrap_or_default();
                    start = at + 1;
                }
                depth += 1;
            }
            '}' if depth > 0 => {
                depth -= 1;
                if depth == 0 {
                    if !selectors.contains('@') && BREAKS.is_match(&css[start..at]) {
                        let named = selectors
                            .split(',')
                            .filter_map(|s| CLASS.captures(s.trim()));
                        classes.extend(named.map(|found| found[1].to_owned()));
                    }
                    start = at + 1;
                }
            }
            _ => {}
        }
    }
}

/// What is wrong with the tables of the screen at `path`.
pub(super) fn problems(path: &str, html: &str) -> Vec<String> {
    let mut classes = BTreeSet::new();
    for style in STYLE.captures_iter(html) {
        breaking(&style[1], &mut classes);
    }
    let broken: BTreeSet<String> = TABLE_PART
        .captures_iter(html)
        .flat_map(|found| {
            let tag = found[1].to_ascii_lowercase();
            found[2]
                .split_whitespace()
                .filter(|class| classes.contains(*class))
                .map(|class| {
                    format!("{path}: the class {class} gives a <{tag}> a display that takes it out of its table. Take the class off the <{tag}> and keep it on an element inside a cell")
                })
                .collect::<Vec<_>>()
        })
        .collect();
    broken.into_iter().collect()
}

#[cfg(test)]
mod tests {
    use super::problems;

    #[test]
    fn a_row_given_a_block_display_is_told() {
        let page = |css: &str| {
            format!(
                r#"<style>{css}</style><table><tr class="late row-link"><td>x</td></tr></table>"#
            )
        };
        let found = problems(
            "a.html",
            &page("/* links */ .row-link{color:red;display:block}"),
        );
        assert_eq!(found.len(), 1);
        assert!(
            found[0].contains("row-link") && found[0].contains("<tr>"),
            "{found:?}"
        );
        for fine in [
            "a.row-link{display:block}",
            ".row-link{display:table-row}",
            "@media (max-width:767px){.row-link{display:block}}",
            ".other{display:flex}",
        ] {
            assert!(problems("a.html", &page(fine)).is_empty(), "{fine}");
        }
    }
}
