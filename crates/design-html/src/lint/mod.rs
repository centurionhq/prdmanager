//! Deterministic design linter (`lint.ts`): cheap checks over a design's files for the tropes of generated
//! design. P0 findings go back to the model. The input is model output, so every scan is linear.
//!
//! portado de apps/daemon/src/lint-artifact.ts@43b970b4769fb848cb8e551e2b03a8d587cf3cfb (Apache-2.0),
//! rewritten.

mod color;
mod rules;

use std::collections::HashSet;
use std::sync::LazyLock;

use regex::Regex;

use crate::js::{self, regex};
use color::{literals, parse_color, parse_float, Color};
use rules::{inline_rules, rules_of, style_blocks, without, Rule};

pub use color::colors_in;

pub const MAX_CORRECTIONS: usize = 2;

/// Without a design system, this many hand-written colors in one file means there are no tokens.
const RAW_COLOR_LIMIT: usize = 12;
const SNIPPET_LENGTH: usize = 200;

#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub enum Severity {
    P0,
    P1,
}

impl Severity {
    #[must_use]
    pub fn as_str(self) -> &'static str {
        match self {
            Severity::P0 => "P0",
            Severity::P1 => "P1",
        }
    }
}

#[derive(Clone, Debug)]
pub struct Finding {
    pub severity: Severity,
    pub id: &'static str,
    pub path: String,
    pub message: String,
    pub fix: &'static str,
    pub snippet: String,
}

fn set(hexes: &str) -> HashSet<String> {
    colors_in(hexes).into_iter().collect()
}

macro_rules! colors {
    ($name:ident, $hexes:expr) => {
        static $name: LazyLock<HashSet<String>> = LazyLock::new(|| set($hexes));
    };
}

colors!(PURPLES, "#a855f7 #9333ea #7c3aed #6d28d9 #581c87 #8b5cf6 #a78bfa #c4b5fd #ddd6fe #ede9fe #6366f1 #4f46e5 #4338ca #3730a3 #312e81 #818cf8 #a5b4fc #c7d2fe #e0e7ff #eef2ff");
colors!(BLUES, "#3b82f6 #2563eb #1d4ed8 #1e40af #1e3a8a #60a5fa #93c5fd #bfdbfe #0ea5e9 #0284c7 #0369a1 #38bdf8 #7dd3fc");
colors!(
    CYANS,
    "#06b6d4 #0891b2 #0e7490 #155e75 #164e63 #22d3ee #67e8f9 #a5f3fc"
);
colors!(
    DEFAULT_INDIGOS,
    "#6366f1 #4f46e5 #4338ca #3730a3 #8b5cf6 #7c3aed #a855f7"
);
// Translucent black and white are how shadows and scrims are written.
colors!(NEUTRALS, "#000 #fff");

regex!(GRADIENT, r"(?i-u:gradient)\(");
regex!(PURPLE_WORD, r"(?i-u:\b(purple|violet)\b)");
regex!(BLUE_WORD, r"(?i-u:\bblue\b)");
regex!(CYAN_WORD, r"(?i-u:\bcyan\b)");
regex!(STRIPE, r"\A([2-9]|[0-9]{2,})(?i-u:px)\s+(?i-u:solid\b)");
regex!(NO_RADIUS, r"\A0(px)?\z");
regex!(UPPERCASE, r"\A(?i-u:uppercase\b)");
regex!(EM_UNIT, r"(?i-u:em\b)");
// The name is taken whole: what follows it cannot be `_`, the one name character it does not take.
regex!(
    TAG,
    r"<([A-Za-z][A-Za-z0-9-]*)((?:[^<>_A-Za-z0-9-][^<>]*)?)>([^<]*)"
);
regex!(
    EMOJI,
    r"\p{Emoji_Presentation}|\p{Extended_Pictographic}\x{FE0F}"
);
regex!(ICON_TAG, r"\A(?i-u:h[1-6]|button|li|a)\z");
regex!(ICON, r"(?i-u:icon)");
regex!(ANY_TAG, r"<[^<>]*>");
regex!(
    PLACEHOLDER_IMAGE,
    r#"(?i-u:<img\b)[^<>]*\s(?i-u:src)\s*=\s*["'](?i-u:https?://(images\.unsplash\.com|placehold\.co|placekitten\.com|via\.placeholder\.com|picsum\.photos|loremflickr\.com))"#
);

static FILLER: LazyLock<[Regex; 6]> = LazyLock::new(|| {
    [
        r"(?i-u:\blorem)\s+(?i-u:ipsum\b)",
        r"(?i-u:\bdolor)\s+(?i-u:sit)\s+(?i-u:amet\b)",
        r"(?i-u:\bfeature)\s+(?i-u:(one|two|three|[123])\b)",
        r"(?i-u:\b(placeholder|sample))\s+(?i-u:(text|content)\b)",
        r"(?i-u:\btexto)\s+(?i-u:de)\s+(?i-u:(ejemplo|relleno)\b)",
        r"(?i-u:\bcaracter)[iíÍ](?i-u:stica)\s+(?i-u:(uno|dos|tres|[123])\b)",
    ]
    .map(js::pattern)
});

static INVENTED_METRIC: LazyLock<[Regex; 4]> = LazyLock::new(|| {
    [
        r"(?i-u:\b(3|10|100))\s?(?:×|(?i-u:x))\s+(?i-u:faster|better|easier|more|m[a]s|mejor)|(?i-u:\b(3|10|100))\s?(?:×|(?i-u:x))\s+(?i-u:m)[áÁ](?i-u:s)",
        r"(?i-u:\b(3|10|100))\s+(?i-u:veces)\s+(?:(?i-u:m)[aáÁ](?i-u:s)|(?i-u:mejor))",
        r"(?i-u:\b99)[.,][0-9]+\s?%\s+(?:(?i-u:de)\s+)?(?i-u:uptime|disponibilidad)",
        r"(?i-u:\bzero[- ]downtime\b)",
    ]
    .map(js::pattern)
});

struct Report<'p> {
    path: &'p str,
    findings: Vec<Finding>,
}

impl Report<'_> {
    /// One finding per rule and file.
    fn add(
        &mut self,
        severity: Severity,
        id: &'static str,
        // Only written when the rule has no finding yet: it can be as long as the file.
        snippet: impl FnOnce() -> String,
        message: &str,
        fix: &'static str,
    ) {
        if self.findings.iter().any(|f| f.id == id) {
            return;
        }
        let collapsed = js::collapse(&snippet());
        let clean = js::trim(&collapsed);
        let snippet = if js::units(clean) > SNIPPET_LENGTH {
            format!("{}…", js::head(clean, SNIPPET_LENGTH - 1))
        } else {
            clean.to_owned()
        };
        self.findings.push(Finding {
            severity,
            id,
            path: self.path.to_owned(),
            message: message.to_owned(),
            fix,
            snippet,
        });
    }
}

fn colors_of(value: &str) -> Vec<Color> {
    literals(value)
        .iter()
        .filter_map(|l| parse_color(l))
        .collect()
}

fn gradients(rules: &[Rule], allowed: &HashSet<&str>, report: &mut Report<'_>) {
    for rule in rules {
        for declaration in &rule.declarations {
            gradient(rule, declaration, allowed, report);
            hand_written_indigo(rule, declaration, allowed, report);
        }
    }
}

fn gradient(
    rule: &Rule,
    declaration: &rules::Declaration,
    allowed: &HashSet<&str>,
    report: &mut Report<'_>,
) {
    let value = &declaration.value;
    if !GRADIENT.is_match(value) {
        return;
    }
    let colors: Vec<String> = colors_of(value)
        .into_iter()
        .map(|c| c.rgb)
        .filter(|rgb| !allowed.contains(rgb.as_str()))
        .collect();
    if colors.iter().any(|rgb| PURPLES.contains(rgb)) || PURPLE_WORD.is_match(value) {
        report.add(
            Severity::P0,
            "purple-gradient",
            || rule.written(declaration),
            "A violet or purple gradient, the most common trope of generated design.",
            "Use a flat surface from the design system, or its accent at a single intensity.",
        );
        return;
    }
    let blue = colors.iter().any(|rgb| BLUES.contains(rgb)) || BLUE_WORD.is_match(value);
    let cyan = colors.iter().any(|rgb| CYANS.contains(rgb)) || CYAN_WORD.is_match(value);
    if blue && cyan {
        report.add(
            Severity::P0,
            "trust-gradient",
            || rule.written(declaration),
            "A blue to cyan two-stop gradient, a stock hero background.",
            "Use a flat surface or one design system color.",
        );
    }
}

/// The indigo and outside-tokens checks of one declaration, color by color.
fn hand_written_indigo(
    rule: &Rule,
    declaration: &rules::Declaration,
    allowed: &HashSet<&str>,
    report: &mut Report<'_>,
) {
    for color in colors_of(&declaration.value) {
        let known = allowed.contains(color.rgb.as_str());
        if !known && !declaration.is_token && DEFAULT_INDIGOS.contains(&color.rgb) {
            report.add(
                Severity::P0,
                "ai-default-indigo",
                || rule.written(declaration),
                "The default indigo accent of generated design.",
                "Use var(--accent), or another color of the design system.",
            );
        }
        if outside_tokens(&color, allowed) {
            report.add(
                Severity::P0,
                "color-outside-tokens",
                || rule.written(declaration),
                "A color the design system does not define.",
                "Use a token of the design system through var(--name).",
            );
        }
    }
}

fn outside_tokens(color: &Color, allowed: &HashSet<&str>) -> bool {
    !allowed.is_empty()
        && !allowed.contains(color.rgb.as_str())
        && (color.opaque || !NEUTRALS.contains(&color.rgb))
}

fn raw_colors(rules: &[Rule], allowed: &HashSet<&str>, report: &mut Report<'_>) {
    let mut first = None;
    let mut count = 0;
    for rule in rules {
        for declaration in &rule.declarations {
            for color in colors_of(&declaration.value) {
                if !outside_tokens(&color, allowed) && !declaration.is_token && color.opaque {
                    count += 1;
                    first.get_or_insert_with(|| rule.written(declaration));
                }
            }
        }
    }
    let limit = if allowed.is_empty() {
        RAW_COLOR_LIMIT
    } else {
        0
    };
    if let Some(first) = first.filter(|_| count > limit) {
        report.add(
            Severity::P1,
            "raw-color",
            || first,
            &format!("{count} color(s) written by hand outside the token block."),
            "Declare each color once as a token in :root and use var(--name).",
        );
    }
}

fn accent_card(rule: &Rule, report: &mut Report<'_>) {
    let stripe = rule
        .declarations
        .iter()
        .find(|d| d.property == "border-left" && STRIPE.is_match(&d.value));
    let rounded = rule
        .declarations
        .iter()
        .any(|d| d.property == "border-radius" && !NO_RADIUS.is_match(&d.value));
    if let Some(stripe) = stripe.filter(|_| rounded) {
        report.add(
            Severity::P0,
            "left-accent-card",
            || rule.written(stripe),
            "A rounded card with a colored left border, a stock generated card.",
            "Drop the left stripe or the radius; use a hairline border all round.",
        );
    }
}

fn uppercase(rules: &[Rule], report: &mut Report<'_>) {
    for rule in rules {
        let Some(found) = rule
            .declarations
            .iter()
            .find(|d| d.property == "text-transform" && UPPERCASE.is_match(&d.value))
        else {
            continue;
        };
        let spacing = rule
            .declarations
            .iter()
            .rfind(|d| d.property == "letter-spacing")
            .map_or("", |d| d.value.as_str());
        let tracked = spacing.starts_with("var(")
            || parse_float(spacing) >= if EM_UNIT.is_match(spacing) { 0.06 } else { 1.0 };
        if !tracked {
            report.add(
                Severity::P1,
                "all-caps-no-tracking",
                || rule.written(found),
                "Uppercase text without letter spacing looks cramped.",
                "Add letter-spacing: 0.08em to the same rule.",
            );
        }
    }
}

fn emoji(html: &str, report: &mut Report<'_>) {
    for found in TAG.captures_iter(html) {
        if (ICON_TAG.is_match(&found[1]) || ICON.is_match(&found[2])) && EMOJI.is_match(&found[3]) {
            report.add(
                Severity::P0,
                "emoji-icon",
                || found[0].to_owned(),
                "An emoji used as an interface icon.",
                "Use a small inline SVG (stroke 1.6px, currentColor) or no icon.",
            );
        }
    }
}

fn copy(html: &str, report: &mut Report<'_>) {
    let text = without(&without(html, "<style", "</style>"), "<script", "</script>");
    let text = ANY_TAG.replace_all(&text, " ");
    for pattern in FILLER.iter() {
        if let Some(found) = pattern.find(&text) {
            report.add(
                Severity::P0,
                "filler-copy",
                || found.as_str().to_owned(),
                "Filler copy.",
                "Write copy from the brief, or remove the section.",
            );
        }
    }
    for pattern in INVENTED_METRIC.iter() {
        if let Some(found) = pattern.find(&text) {
            report.add(
                Severity::P0,
                "invented-metric",
                || found.as_str().to_owned(),
                "A number with no source.",
                "Remove the claim, or show a labelled gap until the person gives the real figure.",
            );
        }
    }
}

fn lint_file(path: &str, content: &str, allowed: &HashSet<&str>) -> Vec<Finding> {
    let mut report = Report {
        path,
        findings: Vec::new(),
    };
    let is_css = path.ends_with(".css");
    let html = if is_css {
        String::new()
    } else {
        without(content, "<!--", "-->")
    };
    let rules = if is_css {
        rules_of(content)
    } else {
        style_blocks(&html)
            .into_iter()
            .flat_map(rules_of)
            .chain(inline_rules(&html))
            .collect()
    };
    gradients(&rules, allowed, &mut report);
    raw_colors(&rules, allowed, &mut report);
    for rule in &rules {
        accent_card(rule, &mut report);
    }
    emoji(&html, &mut report);
    copy(&html, &mut report);
    uppercase(&rules, &mut report);
    if let Some(image) = PLACEHOLDER_IMAGE.find(&html) {
        report.add(
            Severity::P1,
            "external-image",
            || image.as_str().to_owned(),
            "A placeholder image from an external service.",
            "Draw it with inline SVG or a plain block with a caption.",
        );
    }
    // An indigo gradient is one mistake, not two.
    let mut findings = report.findings;
    if findings.iter().any(|f| f.id == "purple-gradient") {
        findings.retain(|f| f.id != "ai-default-indigo");
    }
    findings
}

/// One finding per rule and file. Only HTML, CSS and SVG files are looked at. `allowed_colors` are those of
/// the active design system, as [`colors_in`] returns them.
#[must_use]
pub fn lint_design(files: &[(&str, &str)], allowed_colors: &[String]) -> Vec<Finding> {
    let allowed: HashSet<&str> = allowed_colors.iter().map(String::as_str).collect();
    files
        .iter()
        .filter(|(path, _)| [".html", ".css", ".svg"].iter().any(|e| path.ends_with(e)))
        .flat_map(|(path, content)| lint_file(path, content, &allowed))
        .collect()
}

#[must_use]
pub fn render_findings_for_model(findings: &[Finding]) -> String {
    if findings.is_empty() {
        return String::new();
    }
    let mut sorted: Vec<&Finding> = findings.iter().collect();
    sorted.sort_by_key(|f| f.severity);
    let mut lines = vec![
        "<design-lint>".to_owned(),
        "The design checker found these problems. Fix every P0 by editing the files; fix P1 where it is cheap.".to_owned(),
    ];
    lines.extend(sorted.iter().map(|f| {
        format!(
            "[{}] {} in {}: {}\n  Fix: {}\n  Snippet: {}",
            f.severity.as_str(),
            f.id,
            f.path,
            f.message,
            f.fix,
            f.snippet
        )
    }));
    lines.push("</design-lint>".to_owned());
    lines.join("\n")
}
