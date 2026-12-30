//! `scanContents` of `parser/scan.ts`: the documents of a set of files, and every id they claim.

use std::collections::HashMap;
use std::sync::LazyLock;

use regex::Regex;

use super::frontmatter_document::{parse_document, ParseError, ParsedDoc};
use super::frontmatter_hash::js_regex;

static ID_LINE: LazyLock<Regex> =
    LazyLock::new(|| js_regex(r#"^id:[{s}]*"?'?([^"'{s}]+)"?'?[{s}]*$"#));
static ID: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"^(MRD|PRD|FR|BC|SDD|ADR|WO|ART|FB)-[0-9]{3,9}$").expect("fixed"));

#[derive(Debug, Clone, Default)]
pub struct ScanResult {
    pub docs: Vec<ParsedDoc>,
    pub errors: Vec<ParseError>,
    /// Also those of documents that do not hold: their ids stay taken.
    pub ids: Vec<String>,
}

/// The `id:` line of the block, whether or not the YAML holds.
fn frontmatter_id(content: &str) -> Option<String> {
    let normalized = content.replace("\r\n", "\n").replace('\r', "\n");
    let rest = normalized.strip_prefix("---\n")?;
    let block = rest.find("\n---").map_or(rest, |end| &rest[..end]);
    block.split('\n').find_map(|line| {
        let id = ID_LINE.captures(line)?.get(1)?.as_str();
        ID.is_match(id).then(|| id.to_owned())
    })
}

/// The documents in the order of `files`; a repeated id is an error of the later file.
pub fn scan_contents<'a>(files: impl IntoIterator<Item = (&'a str, &'a str)>) -> ScanResult {
    let mut scan = ScanResult::default();
    let mut seen: HashMap<String, &str> = HashMap::new();
    for (path, content) in files {
        scan.ids.extend(frontmatter_id(content));
        match parse_document(content, path) {
            None => {}
            Some(Err(error)) => scan.errors.push(error),
            Some(Ok(doc)) => {
                if let Some(first) = seen.get(&doc.node.id) {
                    let error =
                        format!("duplicate id {} (already defined in {first})", doc.node.id);
                    scan.errors.push(ParseError {
                        path: path.to_owned(),
                        error,
                    });
                } else {
                    seen.insert(doc.node.id.clone(), path);
                    scan.docs.push(doc);
                }
            }
        }
    }
    scan
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn keeps_the_ids_of_what_does_not_parse_and_reports_the_repeated_one() {
        let doc = "---\nid: BC-001\ntype: BC\ntitle: x\n---\n";
        let broken = "---\nid: 'BC-002'\ntype: [BC\n---\n";
        let scan = scan_contents([("a.md", doc), ("b.md", doc), ("c.md", broken)]);
        assert_eq!(scan.docs.len(), 1);
        assert_eq!(scan.ids, ["BC-001", "BC-001", "BC-002"]);
        assert_eq!(
            scan.errors[0].error,
            "duplicate id BC-001 (already defined in a.md)"
        );
        assert_eq!(scan.errors.len(), 2);
    }
}
