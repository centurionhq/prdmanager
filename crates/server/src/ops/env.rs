//! The variables of the commands: those of the process and, with `--env-file`, those of a file for the
//! ones it does not set, as `node --env-file` does.

use std::collections::HashMap;

/// `KEY=value` lines. Nothing is interpolated: a `$` of a password stays. Quotes around a value are
/// taken off; without them, what follows ` #` is a comment.
pub(super) fn parse(content: &str) -> HashMap<String, String> {
    content
        .lines()
        .filter_map(|line| {
            let line = line.trim_start();
            let line = line.strip_prefix("export ").unwrap_or(line);
            let (key, value) = line.split_once('=')?;
            let key = key.trim();
            if key.is_empty() || key.starts_with('#') {
                return None;
            }
            Some((key.to_owned(), value_of(value.trim())))
        })
        .collect()
}

fn value_of(value: &str) -> String {
    let quoted = ['"', '\'', '`'].into_iter().find_map(|quote| {
        let inner = value.strip_prefix(quote)?;
        inner.split_once(quote).map(|(inner, _)| inner)
    });
    let unquoted = || value.split_once('#').map_or(value, |(value, _)| value);
    quoted.unwrap_or_else(|| unquoted().trim_end()).to_owned()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_lines_without_interpolating() {
        let parsed = parse("# a\nA=p$HOME #c\nexport B=\"x # y\"\n C = 'z'\nD=\nnot a line\n");
        let value = |key: &str| parsed.get(key).map(String::as_str);
        assert_eq!(value("A"), Some("p$HOME"));
        assert_eq!(value("B"), Some("x # y"));
        assert_eq!(value("C"), Some("z"));
        assert_eq!(value("D"), Some(""));
        assert_eq!(parsed.len(), 4);
    }
}
