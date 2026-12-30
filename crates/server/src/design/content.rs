//! What `@prdm/design-content` ships, embedded by `build.rs`: the skills with their craft references,
//! the templates and the cards of the catalog (`catalog.ts`, `skill.ts`, `templates.ts`, `prompts.ts`,
//! `inventory.ts`).

use std::{collections::BTreeMap, sync::LazyLock};

use regex::Regex;
use serde::Deserialize;
use serde_json::Value;

/// `(path inside the package, text)`, folder by folder.
const FILES: &[(&str, &str)] = include!(concat!(env!("OUT_DIR"), "/design_content.rs"));

const PAGE_MAX_BYTES: usize = 12 * 1024;
const REQUIRED: [&str; 4] = [
    "seed.html",
    "references/layouts.md",
    "references/checklist.md",
    "craft/anti-generic.md",
];

pub(super) struct Skill {
    pub id: String,
    pub name: String,
    pub when: String,
    pub kinds: Vec<String>,
    pub tools: Vec<String>,
    /// `own`, `adapted` or `user`.
    pub origin: String,
    pub status: String,
    pub reason: Option<String>,
    pub instructions: String,
    /// Every file but `SKILL.md`, by path inside the skill.
    pub files: BTreeMap<String, String>,
    pub required: &'static [&'static str],
}

pub(super) struct Template {
    pub id: String,
    pub name: String,
    pub when: String,
    pub kinds: Vec<String>,
    pub html: &'static str,
}

/// A skill of the upstream that is not offered, as the inventory keeps it.
#[derive(Deserialize)]
pub(super) struct Inventory {
    pub upstream: String,
    pub status: String,
    pub reason: Option<String>,
}

#[derive(Deserialize)]
pub(super) struct Prompt {
    pub id: String,
    pub surface: String,
    pub name: String,
    pub author: String,
    pub license: String,
    pub source: String,
}

/// The `key: value` header and the trimmed body; `None` without a header.
pub(super) fn frontmatter(text: &str) -> Option<(BTreeMap<String, String>, String)> {
    static HEADER: LazyLock<Option<Regex>> =
        LazyLock::new(|| Regex::new(r"(?s)\A---\n(.*?)\n---\n?(.*)\z").ok());
    let text = text.replace("\r\n", "\n");
    let found = HEADER.as_ref()?.captures(&text)?;
    let fields = found[1]
        .split('\n')
        .filter_map(|line| line.split_once(':'))
        .filter(|(key, _)| !key.is_empty())
        .map(|(key, value)| (key.trim().to_owned(), value.trim().to_owned()))
        .collect();
    Some((fields, found[2].trim().to_owned()))
}

/// The files of `root` by folder.
fn folders(root: &str) -> BTreeMap<&'static str, BTreeMap<&'static str, &'static str>> {
    let mut folders: BTreeMap<&str, BTreeMap<&str, &str>> = BTreeMap::new();
    for &(path, content) in FILES {
        let inside = path
            .strip_prefix(root)
            .and_then(|rest| rest.strip_prefix('/'));
        if let Some((folder, rest)) = inside.and_then(|path| path.split_once('/')) {
            folders.entry(folder).or_default().insert(rest, content);
        }
    }
    folders
}

fn list(value: Option<&String>) -> Vec<String> {
    value
        .map_or("", String::as_str)
        .split(',')
        .map(str::trim)
        .filter(|part| !part.is_empty())
        .map(str::to_owned)
        .collect()
}

fn skill(id: &str, files: &BTreeMap<&str, &str>) -> Option<Skill> {
    let (mut fields, body) = frontmatter(files.get("SKILL.md")?)?;
    let status = fields.remove("status")?;
    let ready = status == "ready";
    Some(Skill {
        id: id.to_owned(),
        kinds: list(fields.get("kinds")),
        tools: list(fields.get("tools")),
        name: fields.remove("name")?,
        when: fields.remove("when")?,
        origin: fields
            .remove("origin")
            .filter(|origin| !origin.is_empty())
            .unwrap_or_else(|| "own".to_owned()),
        reason: fields.remove("reason").filter(|_| !ready),
        required: if ready { &REQUIRED } else { &[] },
        status,
        instructions: body,
        files: files
            .iter()
            .filter(|(path, _)| **path != "SKILL.md")
            .map(|(path, content)| ((*path).to_owned(), (*content).to_owned()))
            .collect(),
    })
}

/// By id. A folder with no `SKILL.md` groups the skills inside it.
pub(super) fn skills() -> &'static [Skill] {
    static SKILLS: LazyLock<Vec<Skill>> = LazyLock::new(|| {
        let mut found: BTreeMap<String, Skill> = BTreeMap::new();
        for (folder, files) in folders("skills") {
            if files.contains_key("SKILL.md") {
                found.extend(skill(folder, &files).map(|skill| (folder.to_owned(), skill)));
                continue;
            }
            let mut inner: BTreeMap<&str, BTreeMap<&str, &str>> = BTreeMap::new();
            for (path, content) in files {
                if let Some((id, rest)) = path.split_once('/') {
                    inner.entry(id).or_default().insert(rest, content);
                }
            }
            for (id, files) in inner {
                found.extend(skill(id, &files).map(|skill| (id.to_owned(), skill)));
            }
        }
        found.into_values().collect()
    });
    &SKILLS
}

/// The references every skill shares, as `craft/...`.
pub(super) fn craft() -> impl Iterator<Item = (&'static str, &'static str)> {
    FILES
        .iter()
        .copied()
        .filter(|(path, _)| path.starts_with("craft/"))
}

pub(super) fn templates() -> &'static [Template] {
    static TEMPLATES: LazyLock<Vec<Template>> = LazyLock::new(|| {
        folders("templates")
            .into_iter()
            .filter_map(|(id, files)| {
                let manifest: Value = serde_json::from_str(files.get("template.json")?).ok()?;
                Some(Template {
                    id: id.to_owned(),
                    name: manifest["name"].as_str()?.to_owned(),
                    when: manifest["when"].as_str()?.to_owned(),
                    kinds: serde_json::from_value(manifest["kinds"].clone()).ok()?,
                    html: files.get("index.html")?,
                })
            })
            .collect()
    });
    &TEMPLATES
}

fn index<T: for<'de> Deserialize<'de>>(file: &str, key: &str) -> Vec<T> {
    let found = FILES.iter().find(|(path, _)| *path == file);
    let value: Option<Value> = found.and_then(|(_, text)| serde_json::from_str(text).ok());
    value
        .and_then(|mut value| serde_json::from_value(value[key].take()).ok())
        .unwrap_or_default()
}

pub(super) fn inventory() -> Vec<Inventory> {
    index("skills/index.json", "skills")
}

pub(super) fn prompts() -> Vec<Prompt> {
    index("prompts/index.json", "prompts")
}

/// Page `number` (from 1) of `content` and how many there are; cut at line ends where it can.
pub(super) fn page_of(content: &str, number: u64) -> Option<(String, usize)> {
    fn add(pages: &mut Vec<String>, size: &mut usize, piece: &str) {
        if *size + piece.len() > PAGE_MAX_BYTES && *size > 0 {
            pages.push(String::new());
            *size = 0;
        }
        if let Some(last) = pages.last_mut() {
            last.push_str(piece);
        }
        *size += piece.len();
    }
    let (mut pages, mut size) = (vec![String::new()], 0);
    for line in content.split_inclusive('\n') {
        if line.len() <= PAGE_MAX_BYTES {
            add(&mut pages, &mut size, line);
        } else {
            // A single line longer than a page; a code point is at most four bytes.
            let points: Vec<char> = line.chars().collect();
            for piece in points.chunks(PAGE_MAX_BYTES / 4) {
                add(&mut pages, &mut size, &piece.iter().collect::<String>());
            }
        }
    }
    let total = pages.len();
    let at = usize::try_from(number.checked_sub(1)?).ok()?;
    (at < total).then(|| (pages.swap_remove(at), total))
}

#[cfg(test)]
mod tests {
    use super::{page_of, skills, templates, PAGE_MAX_BYTES};

    #[test]
    fn what_ships_is_read() {
        assert!(skills().iter().any(|skill| skill.status == "ready"));
        assert!(!templates().is_empty());
    }

    #[test]
    fn the_pages_of_a_file_are_the_file() {
        let text = format!(
            "{}\n{}",
            "a".repeat(PAGE_MAX_BYTES),
            "é".repeat(PAGE_MAX_BYTES)
        );
        let (first, pages) = page_of(&text, 1).unwrap();
        let rest: String = (2..=pages as u64)
            .map(|at| page_of(&text, at).unwrap().0)
            .collect();
        assert_eq!(first + &rest, text);
        assert!(page_of(&text, pages as u64 + 1).is_none() && page_of(&text, 0).is_none());
    }
}
