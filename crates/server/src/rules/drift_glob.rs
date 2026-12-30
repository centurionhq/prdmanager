//! `impacts_paths` globs as `picomatch` reads them with its default options (SDD-178): `*`, `?` and
//! classes never cross `/`, wildcards never match a leading dot, `**` stands for any number of
//! directories (none included, so `src/**` matches `src`), and `{a,b}` or `(a|b)` are alternatives.
//! Not ported: extglobs (`+(a)`, `@(a)`), brace ranges (`{1..3}`) and POSIX classes. As in picomatch,
//! a pattern equal to the path matches it, `[!a]` is not a negation and a leading `!` negates it all.

use regex::Regex;

pub struct Glob {
    pattern: String,
    negated: bool,
    alternatives: Vec<Vec<Segment>>,
}

enum Segment {
    Globstar,
    One { regex: Regex, takes_dot: bool },
}

impl Glob {
    #[must_use]
    pub fn new(pattern: &str) -> Self {
        let body = pattern.strip_prefix('!');
        let alternatives = expand(body.unwrap_or(pattern))
            .iter()
            .filter_map(|alternative| alternative.split('/').map(segment).collect())
            .collect();
        Self {
            pattern: pattern.to_owned(),
            negated: body.is_some(),
            alternatives,
        }
    }

    #[must_use]
    pub fn is_match(&self, path: &str) -> bool {
        if path.is_empty() {
            return false;
        }
        if path == self.pattern {
            return true;
        }
        let parts: Vec<&str> = path.split('/').collect();
        self.alternatives.iter().any(|a| matches(a, &parts)) != self.negated
    }
}

/// Whether one of the `impacts_paths` governs `path`; a `#symbol` suffix is not part of the glob.
pub fn is_governed_path<'a>(path: &str, impacts_paths: impl IntoIterator<Item = &'a str>) -> bool {
    impacts_paths.into_iter().any(|pattern| {
        let glob = pattern
            .split_once('#')
            .map_or(pattern, |(before, _)| before);
        Glob::new(glob).is_match(path)
    })
}

/// `reached[i]`: the segments read so far can consume exactly the first `i` parts of the path.
fn matches(segments: &[Segment], parts: &[&str]) -> bool {
    let mut reached = vec![false; parts.len() + 1];
    reached[0] = true;
    for segment in segments {
        let mut next = vec![false; parts.len() + 1];
        match segment {
            Segment::Globstar => {
                for i in 0..=parts.len() {
                    next[i] =
                        reached[i] || (i > 0 && next[i - 1] && !parts[i - 1].starts_with('.'));
                }
            }
            Segment::One { regex, takes_dot } => {
                for (i, part) in parts.iter().enumerate() {
                    let hidden =
                        part.starts_with('.') && (!takes_dot || matches!(*part, "." | ".."));
                    next[i + 1] = reached[i] && !hidden && regex.is_match(part);
                }
            }
        }
        reached = next;
    }
    reached[parts.len()]
}

fn segment(text: &str) -> Option<Segment> {
    if text == "**" {
        return Some(Segment::Globstar);
    }
    let chars: Vec<char> = text.chars().collect();
    let mut out = String::from("^");
    // A segment made only of stars needs something to match: `a/*` does not match `a/`.
    if !text.is_empty() && chars.iter().all(|c| *c == '*') {
        out.push_str(".+");
    } else {
        let mut i = 0;
        while i < chars.len() {
            match chars[i] {
                '*' => out.push_str(".*"),
                '?' => out.push('.'),
                '\\' if i + 1 < chars.len() => {
                    i += 1;
                    out.push_str(&regex::escape(&chars[i].to_string()));
                }
                '[' => match class_end(&chars, i) {
                    Some(end) => {
                        push_class(&mut out, &chars[i + 1..end]);
                        i = end;
                    }
                    None => out.push_str("\\["),
                },
                c => out.push_str(&regex::escape(&c.to_string())),
            }
            i += 1;
        }
    }
    out.push('$');
    Some(Segment::One {
        regex: Regex::new(&out).ok()?,
        takes_dot: text.starts_with('.') || text.starts_with("\\."),
    })
}

/// The position of the `]` that closes the class opened at `open`.
fn class_end(chars: &[char], open: usize) -> Option<usize> {
    (open + 2..chars.len()).find(|&i| chars[i] == ']')
}

fn push_class(out: &mut String, inner: &[char]) {
    out.push('[');
    for (i, &c) in inner.iter().enumerate() {
        match c {
            // As in picomatch, `^` negates and `!` is one more character.
            '^' if i == 0 => out.push('^'),
            '-' => out.push('-'),
            c => out.push_str(&regex::escape(&c.to_string())),
        }
    }
    out.push(']');
}

/// The most alternatives one pattern expands to; past it, the rest is read literally.
const MAX_ALTERNATIVES: usize = 256;

fn expand(pattern: &str) -> Vec<String> {
    let mut pending = vec![pattern.to_owned()];
    let mut done = Vec::new();
    while let Some(current) = pending.pop() {
        match first_group(&current) {
            Some((open, close, options)) if pending.len() + done.len() < MAX_ALTERNATIVES => {
                for option in options {
                    pending.push(format!(
                        "{}{option}{}",
                        &current[..open],
                        &current[close + 1..]
                    ));
                }
            }
            _ => done.push(current),
        }
    }
    done
}

/// The first `{a,b}` or `(a|b)` of the pattern: where it opens and closes, and its options.
fn first_group(pattern: &str) -> Option<(usize, usize, Vec<&str>)> {
    let bytes = pattern.as_bytes();
    let mut i = 0;
    while i < bytes.len() {
        match bytes[i] {
            b'\\' => i += 1,
            b'{' => {
                if let Some((close, options)) = group(pattern, i, b'{', b'}', b',') {
                    if options.len() > 1 {
                        return Some((i, close, options));
                    }
                }
            }
            b'(' => {
                if let Some((close, options)) = group(pattern, i, b'(', b')', b'|') {
                    return Some((i, close, options));
                }
            }
            _ => {}
        }
        i += 1;
    }
    None
}

fn group(
    pattern: &str,
    open: usize,
    left: u8,
    right: u8,
    separator: u8,
) -> Option<(usize, Vec<&str>)> {
    let (mut depth, mut start, mut options) = (0, open + 1, Vec::new());
    for (i, &byte) in pattern.as_bytes().iter().enumerate().skip(open + 1) {
        if byte == left {
            depth += 1;
        } else if byte == right && depth > 0 {
            depth -= 1;
        } else if byte == right {
            options.push(&pattern[start..i]);
            return Some((i, options));
        } else if byte == separator && depth == 0 {
            options.push(&pattern[start..i]);
            start = i + 1;
        }
    }
    None
}
