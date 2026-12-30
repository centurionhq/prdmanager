//! What the import takes from `.prdm.yaml`: the folders and the grandfathered documents. It accepts a
//! strict part of what `parseProjectFile` of `@prdm/core` accepts; the rest is left to Node, which
//! has the last word on what is invalid.

use std::{collections::BTreeMap, sync::LazyLock};

use regex::Regex;
use serde_json::{json, Value};

use crate::rules::frontmatter_yaml::{load, Yaml};

/// `MAX_PROJECT_FILE_BYTES`.
const MAX_BYTES: usize = 64 * 1024;
/// `DEFAULT_FOLDERS`, below `docs_dir`.
const FOLDERS: [(&str, &str); 9] = [
    ("MRD", "mrd"),
    ("PRD", "prd"),
    ("FR", "fr"),
    ("BC", "business-case"),
    ("SDD", "sdd"),
    ("ADR", "adr"),
    ("WO", "work-orders"),
    ("FB", "feedback"),
    ("ART", "artifacts"),
];

/// An anchor or a tag, which Node refuses.
static MARKED: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(?m)(^|[\s\[{,])[&!]").expect("fixed"));
static DOC_ID: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"^(MRD|PRD|FR|BC|SDD|ADR|WO|ART|FB)-[0-9]{3,9}$").expect("fixed"));
static HASH: LazyLock<Regex> = LazyLock::new(|| Regex::new("^[0-9a-f]{64}$").expect("fixed"));
static SHA: LazyLock<Regex> = LazyLock::new(|| Regex::new("^[0-9a-f]{7,40}$").expect("fixed"));
static PROJECT_ID: LazyLock<Regex> =
    LazyLock::new(|| Regex::new("^prj_[0-9a-f]{16}$").expect("fixed"));

pub(super) struct ProjectFile {
    /// The folder of each kind of document.
    pub folders: BTreeMap<&'static str, String>,
    /// `[{id, hash}]`, as the settings of a project keep them.
    pub grandfathered: Vec<Value>,
}

/// No NUL, no backslash, relative and without `.`, `..` or empty segments.
pub(super) fn safe_path(path: &str) -> bool {
    !path.contains(['\0', '\\']) && path.split('/').all(|part| !matches!(part, "" | "." | ".."))
}

type Entries<'a> = &'a [(String, Yaml)];

/// The entries of a mapping whose keys are all among `keys`.
fn map<'a>(value: &'a Yaml, keys: &[&str]) -> Option<Entries<'a>> {
    match value {
        Yaml::Map(entries) if entries.iter().all(|(k, _)| keys.contains(&k.as_str())) => {
            Some(entries)
        }
        _ => None,
    }
}

fn get<'a>(entries: Entries<'a>, key: &str) -> Option<&'a Yaml> {
    entries.iter().find(|(k, _)| k == key).map(|(_, v)| v)
}

/// An absent key is fine; a present one has to hold.
fn optional(entries: Entries<'_>, key: &str, holds: impl Fn(&Yaml) -> bool) -> bool {
    get(entries, key).is_none_or(holds)
}

fn integer(min: f64, max: f64) -> impl Fn(&Yaml) -> bool {
    move |value| matches!(value, Yaml::Number(n) if n.fract() == 0.0 && (min..=max).contains(n))
}

fn number_over(holds: fn(f64) -> bool) -> impl Fn(&Yaml) -> bool {
    move |value| matches!(value, Yaml::Number(n) if n.is_finite() && holds(*n))
}

fn text(pattern: &'static Regex) -> impl Fn(&Yaml) -> bool {
    move |value| value.as_str().is_some_and(|text| pattern.is_match(text))
}

fn filled(value: &Yaml) -> bool {
    value.as_str().is_some_and(|text| !text.is_empty())
}

/// A field and what it has to be.
type Field<'a> = (&'a str, &'a dyn Fn(&Yaml) -> bool);

/// An optional mapping with these fields and no other.
fn section(root: Entries<'_>, name: &str, fields: &[Field<'_>]) -> bool {
    let keys: Vec<&str> = fields.iter().map(|(key, _)| *key).collect();
    optional(root, name, |value| {
        map(value, &keys).is_some_and(|entries| {
            fields
                .iter()
                .all(|(key, holds)| optional(entries, key, holds))
        })
    })
}

fn identity(value: &Yaml) -> bool {
    let Some(entries) = map(value, &["id", "name"]) else {
        return false;
    };
    let printable = |name: &str| {
        (1..=100).contains(&name.encode_utf16().count())
            && name.chars().all(|c| c >= ' ' && c != '\u{7f}')
    };
    get(entries, "id").is_some_and(text(&PROJECT_ID))
        && get(entries, "name")
            .and_then(Yaml::as_str)
            .is_some_and(printable)
}

fn other_sections(root: Entries<'_>) -> bool {
    let flag = |v: &Yaml| matches!(v, Yaml::Bool(_));
    let since = |v: &Yaml| *v == Yaml::Null || text(&SHA)(v);
    section(
        root,
        "git",
        &[
            ("max_commits", &integer(1.0, 100_000.0)),
            ("enforce_refs", &flag),
            ("enforce_refs_since", &since),
        ],
    ) && section(
        root,
        "triage",
        &[
            ("auto_link_min_score", &number_over(|n| n > 0.0)),
            ("auto_link_margin", &number_over(|n| n >= 1.0)),
            ("max_candidates", &integer(1.0, 50.0)),
            ("min_matched_terms", &integer(0.0, 9e15)),
        ],
    ) && section(
        root,
        "authoring",
        &[
            ("draft_ttl_minutes", &integer(1.0, 1440.0)),
            ("max_drafts", &integer(1.0, 200.0)),
            ("max_draft_bytes", &integer(1024.0, 1_048_576.0)),
        ],
    )
}

fn grandfathered(root: Entries<'_>) -> Option<Vec<Value>> {
    let Some(lifecycle) = get(root, "lifecycle") else {
        return Some(Vec::new());
    };
    let Some(list) = get(map(lifecycle, &["grandfathered"])?, "grandfathered") else {
        return Some(Vec::new());
    };
    let Yaml::Seq(list) = list else {
        return None;
    };
    list.iter()
        .map(|entry| {
            let entry = map(entry, &["id", "hash"])?;
            let id = get(entry, "id").filter(|v| text(&DOC_ID)(v))?.as_str()?;
            let hash = get(entry, "hash").filter(|v| text(&HASH)(v))?.as_str()?;
            Some(json!({ "id": id, "hash": hash }))
        })
        .collect()
}

fn folders(root: Entries<'_>) -> Option<BTreeMap<&'static str, String>> {
    let docs_dir = match get(root, "docs_dir") {
        Some(value) => value.as_str().filter(|dir| safe_path(dir))?,
        None => "docs",
    };
    let kinds: Vec<&str> = FOLDERS.iter().map(|(kind, _)| *kind).collect();
    let given = match get(root, "folders") {
        Some(value) => map(value, &kinds)?,
        None => &[],
    };
    let inside = format!("{docs_dir}/");
    FOLDERS
        .iter()
        .map(|(kind, folder)| {
            let path = match get(given, kind) {
                Some(value) => value.as_str()?.to_owned(),
                None => format!("{inside}{folder}"),
            };
            (safe_path(&path) && path.starts_with(&inside)).then_some((*kind, path))
        })
        .collect()
}

/// `None`: Node has to judge the file.
pub(super) fn parse(source: &str) -> Option<ProjectFile> {
    if source.len() > MAX_BYTES || MARKED.is_match(source) {
        return None;
    }
    let value = load(source).ok()?;
    let root = map(
        &value,
        &[
            "version",
            "project",
            "docs_dir",
            "folders",
            "ignore",
            "git",
            "triage",
            "lifecycle",
            "authoring",
        ],
    )?;
    let ignore = |v: &Yaml| matches!(v, Yaml::Seq(list) if list.iter().all(filled));
    if get(root, "version") != Some(&Yaml::Number(1.0))
        || !get(root, "project").is_some_and(identity)
        || !optional(root, "ignore", ignore)
        || !other_sections(root)
    {
        return None;
    }
    Some(ProjectFile {
        folders: folders(root)?,
        grandfathered: grandfathered(root)?,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    const HEAD: &str = "version: 1\nproject: { id: prj_0000000000000001, name: P }\n";

    #[test]
    fn takes_the_folders_of_a_valid_file_and_nothing_of_a_doubtful_one() {
        let file = parse(&format!("{HEAD}docs_dir: d\nignore: [\"**/x\"]\n")).unwrap();
        assert_eq!(file.folders["WO"], "d/work-orders");
        assert!(file.grandfathered.is_empty());
        for bad in [
            "password: x",
            "git: null",
            "git: { max_commits: 0 }",
            "folders: { FR: other/fr }",
            "ignore: &a [x]",
            "docs_dir: ../d",
            "lifecycle: { grandfathered: [{ id: FR-001, hash: x }] }",
        ] {
            assert!(parse(&format!("{HEAD}{bad}\n")).is_none(), "{bad}");
        }
        assert!(parse("version: 2\n").is_none());
    }
}
