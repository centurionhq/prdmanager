//! The shared styles of a design (`tokens.ts`): the CSS custom properties declared in its stylesheets and in
//! the `<style>` blocks of its screens. Replacing one rewrites the value of its declarations and not a byte
//! besides.

mod scan;
mod value;

use std::collections::{BTreeMap, HashMap, HashSet};

use serde::Deserialize;

use crate::dom::{attribute, HTML, ROOT};
use crate::js::{self, regex};
use crate::parse::parse_document;
use crate::paths::resolve_design_reference;
use scan::declarations;
use value::{kinds_of, MAX_LENGTH};

const MAX_VALUES: usize = 10;
const MAX_LISTED: usize = 100;
/// Each one is searched for through the whole design.
const MAX_LITERALS: usize = 40;
const PAINT_ATTRIBUTES: [&str; 5] = ["fill", "stroke", "stop-color", "flood-color", "color"];

regex!(VARIABLE_NAME, r"\A--[A-Za-z0-9_-]{1,64}\z");

#[derive(Clone, Debug, Deserialize, PartialEq, Eq)]
pub struct SourceFile {
    pub path: String,
    pub content: String,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Change {
    pub name: String,
    pub value: String,
}

#[derive(Debug)]
pub struct Variable {
    pub name: String,
    /// Distinct, in the order they are written.
    pub values: Vec<String>,
    pub screens: Vec<String>,
}

#[derive(Debug)]
pub struct Listed {
    /// The first hundred by name.
    pub variables: Vec<Variable>,
    pub omitted: usize,
}

#[derive(Debug)]
pub struct Replaced {
    pub name: String,
    pub value: String,
    pub previous: Vec<String>,
}

#[derive(Debug)]
pub struct Replacement {
    /// Only the files that changed.
    pub files: Vec<SourceFile>,
    pub variables: Vec<Replaced>,
    /// Where a previous value is written out instead of through a variable, and how often.
    pub literals: Vec<(String, usize)>,
    pub screens: Vec<String>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Code {
    UnknownVariable,
    InvalidValue,
}

impl Code {
    #[must_use]
    pub fn as_str(self) -> &'static str {
        match self {
            Code::UnknownVariable => "unknown_variable",
            Code::InvalidValue => "invalid_value",
        }
    }
}

#[derive(Debug, PartialEq, Eq)]
pub struct VariableError {
    pub code: Code,
    pub message: String,
}

impl std::fmt::Display for VariableError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.message)
    }
}

impl std::error::Error for VariableError {}

/// A file with the pieces of CSS in it: all of a stylesheet, or the `<style>` blocks of a screen.
struct ReadFile<'f> {
    file: &'f SourceFile,
    sheets: Vec<(usize, usize)>,
    /// CSS written in attributes, which holds no variables but may repeat their values.
    inline: Vec<String>,
    links: Vec<String>,
}

fn read_screen(file: &SourceFile) -> ReadFile<'_> {
    let mut read = ReadFile {
        file,
        sheets: Vec::new(),
        inline: Vec::new(),
        links: Vec::new(),
    };
    // Such a screen is not shown either.
    let Ok(document) = parse_document(&file.content) else {
        return read;
    };
    let mut seen = HashSet::new();
    let mut links = HashSet::new();
    for at in document.descendants(ROOT) {
        let Some(element) = document.element(at) else {
            continue;
        };
        let loc = document.nodes[at].loc.as_ref();
        if let Some(loc) = loc.filter(|loc| seen.insert(loc.start)) {
            debug_assert!(loc.start <= file.content.len());
            if let Some(style) = attribute(element.attrs, "style") {
                for found in declarations(style, 1) {
                    read.inline.push(style[found.start..found.end].to_owned());
                }
            }
            read.inline.extend(
                element
                    .attrs
                    .iter()
                    .filter(|a| PAINT_ATTRIBUTES.contains(&a.name.as_str()))
                    .map(|a| a.value.clone()),
            );
        }
        if element.ns != HTML {
            continue;
        }
        let stylesheet = element.tag == "link"
            && attribute(element.attrs, "rel")
                .is_some_and(|rel| js::trim(rel).to_lowercase() == "stylesheet");
        if stylesheet {
            let href = attribute(element.attrs, "href").unwrap_or("");
            if let Some(target) = resolve_design_reference(&file.path, href) {
                if target.ends_with(".css") && links.insert(target.clone()) {
                    read.links.push(target);
                }
            }
        }
        if element.tag == "style" {
            if let Some(loc) = loc {
                let to = loc.end_tag.map_or(loc.end, |(start, _)| start);
                read.sheets.push((loc.start_end, to.max(loc.start_end)));
            }
        }
    }
    read
}

fn read_files(files: &[SourceFile]) -> Vec<ReadFile<'_>> {
    files
        .iter()
        .filter_map(|file| {
            if file.path.ends_with(".html") {
                return Some(read_screen(file));
            }
            file.path.ends_with(".css").then(|| ReadFile {
                file,
                sheets: vec![(0, file.content.len())],
                inline: Vec::new(),
                links: Vec::new(),
            })
        })
        .collect()
}

struct Found<'f> {
    /// Index into the files read.
    file: usize,
    name: &'f str,
    start: usize,
    end: usize,
    value: &'f str,
}

fn find_all<'f>(read: &[ReadFile<'f>]) -> Vec<Found<'f>> {
    let mut all = Vec::new();
    for (index, file) in read.iter().enumerate() {
        for &(from, to) in &file.sheets {
            let content: &'f str = &file.file.content;
            for found in declarations(&content[from..to], 0) {
                let (start, end) = (from + found.start, from + found.end);
                all.push(Found {
                    file: index,
                    name: found.name,
                    start,
                    end,
                    value: &content[start..end],
                });
            }
        }
    }
    all
}

/// For what the files at some positions declare, the screens that show it.
fn screens_of(read: &[ReadFile<'_>], declaring: &HashSet<usize>) -> Vec<String> {
    let mut showing: HashMap<&str, Vec<&str>> = HashMap::new();
    for file in read {
        let screen = file.file.path.as_str();
        if !screen.ends_with(".html") {
            continue;
        }
        for path in std::iter::once(screen).chain(file.links.iter().map(String::as_str)) {
            showing.entry(path).or_default().push(screen);
        }
    }
    let mut screens: Vec<String> = declaring
        .iter()
        .filter_map(|&index| showing.get(read[index].file.path.as_str()))
        .flatten()
        .map(|&s| s.to_owned())
        .collect();
    screens.sort();
    screens.dedup();
    screens
}

/// A stored value can be as long as its file.
fn shown(value: &str) -> String {
    if js::units(value) > MAX_LENGTH {
        format!("{}…", js::head(value, MAX_LENGTH))
    } else {
        value.to_owned()
    }
}

fn distinct<'v>(values: impl Iterator<Item = &'v str>) -> Vec<&'v str> {
    let mut seen = HashSet::new();
    values.filter(|v| seen.insert(*v)).collect()
}

fn by_name<'a, 'f>(found: &'a [Found<'f>]) -> BTreeMap<&'f str, Vec<&'a Found<'f>>> {
    let mut grouped: BTreeMap<&str, Vec<&Found>> = BTreeMap::new();
    for declaration in found {
        if VARIABLE_NAME.is_match(declaration.name) {
            grouped
                .entry(declaration.name)
                .or_default()
                .push(declaration);
        }
    }
    grouped
}

#[must_use]
pub fn list_variables(files: &[SourceFile]) -> Listed {
    let read = read_files(files);
    let all = find_all(&read);
    let grouped = by_name(&all);
    let total = grouped.len();
    let variables: Vec<Variable> = grouped
        .into_iter()
        .take(MAX_LISTED)
        .map(|(name, found)| Variable {
            name: name.to_owned(),
            values: distinct(found.iter().map(|d| d.value))
                .into_iter()
                .take(MAX_VALUES)
                .map(shown)
                .collect(),
            screens: screens_of(&read, &found.iter().map(|d| d.file).collect()),
        })
        .collect();
    Listed {
        omitted: total - variables.len(),
        variables,
    }
}

/// A new value is of the grammar and of the kind the variable already holds, when that can be told.
fn check_value(change: &Change, previous: &[&str]) -> Result<(), VariableError> {
    let refuse = |message| {
        Err(VariableError {
            code: Code::InvalidValue,
            message,
        })
    };
    let kinds = kinds_of(&change.value);
    let mut held = Vec::new();
    for kind in previous.iter().flat_map(|v| kinds_of(v)) {
        if !held.contains(&kind) {
            held.push(kind);
        }
    }
    if kinds.is_empty() {
        return refuse(format!("{} takes a color, a size, a number, a duration, a font family list or a shadow, written out", change.name));
    }
    if !held.is_empty() && !kinds.iter().any(|k| held.contains(k)) {
        let held: Vec<&str> = held.iter().map(|k| k.as_str()).collect();
        return refuse(format!("{} holds a {}", change.name, held.join(" or ")));
    }
    Ok(())
}

fn is_before_a_value(c: Option<char>) -> bool {
    c.is_some_and(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || "_.#-".contains(c))
}

fn is_after_a_value(c: Option<char>) -> bool {
    c.is_some_and(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || "_.%-".contains(c))
}

/// Zero, `none` and single characters are everywhere and would say nothing.
fn count_literals(written: &[&str], previous: &[&str]) -> Vec<(String, usize)> {
    let haystack = written.join("\n").to_lowercase();
    let lower: Vec<String> = previous.iter().map(|v| v.to_lowercase()).collect();
    distinct(lower.iter().map(String::as_str))
        .into_iter()
        .filter(|v| {
            let length = js::units(v);
            length > 1 && length <= MAX_LENGTH && *v != "none"
        })
        .take(MAX_LITERALS)
        .filter_map(|needle| {
            let count = haystack
                .match_indices(needle)
                .filter(|(at, _)| {
                    !is_before_a_value(haystack[..*at].chars().next_back())
                        && !is_after_a_value(haystack[at + needle.len()..].chars().next())
                })
                .count();
            (count > 0).then(|| (needle.to_owned(), count))
        })
        .collect()
}

/// Every declaration of each variable gets its new value. All of the variables must exist, or nothing is done.
///
/// # Errors
/// [`VariableError`] for a variable the design does not declare or a value it cannot take.
pub fn replace_variables(
    files: &[SourceFile],
    changes: &[Change],
) -> Result<Replacement, VariableError> {
    let read = read_files(files);
    let all = find_all(&read);
    let grouped = by_name(&all);
    let values: HashMap<&str, &str> = changes
        .iter()
        .map(|c| (c.name.as_str(), c.value.as_str()))
        .collect();
    let mut previous_values = Vec::new();
    for change in changes {
        let Some(found) = grouped.get(change.name.as_str()) else {
            return Err(VariableError {
                code: Code::UnknownVariable,
                message: format!("the design declares no variable {}", change.name),
            });
        };
        let mut previous = distinct(found.iter().map(|d| d.value));
        check_value(change, &previous)?;
        previous.retain(|&v| v != change.value);
        previous.truncate(MAX_VALUES);
        previous_values.push(previous);
    }

    // By file, each in the order they are written.
    let mut by_file: BTreeMap<usize, Vec<(usize, usize, &str)>> = BTreeMap::new();
    for found in &all {
        if let Some(&value) = values.get(found.name).filter(|&&v| v != found.value) {
            by_file
                .entry(found.file)
                .or_default()
                .push((found.start, found.end, value));
        }
    }
    let written: Vec<&str> = all
        .iter()
        .filter(|d| !values.contains_key(d.name))
        .map(|d| d.value)
        .chain(
            read.iter()
                .flat_map(|f| f.inline.iter().map(String::as_str)),
        )
        .collect();
    let literals = count_literals(&written, &previous_values.concat());
    let files = by_file
        .iter()
        .map(|(&index, edits)| {
            let file = read[index].file;
            let mut content = String::with_capacity(file.content.len());
            let mut copied = 0;
            for &(start, end, value) in edits {
                content.push_str(&file.content[copied..start]);
                content.push_str(value);
                copied = end;
            }
            content.push_str(&file.content[copied..]);
            SourceFile {
                path: file.path.clone(),
                content,
            }
        })
        .collect();
    let screens = screens_of(&read, &by_file.keys().copied().collect());
    let variables = changes
        .iter()
        .zip(previous_values)
        .map(|(change, previous)| Replaced {
            name: change.name.clone(),
            value: change.value.clone(),
            previous: previous.into_iter().map(shown).collect(),
        })
        .collect();
    Ok(Replacement {
        files,
        variables,
        literals,
        screens,
    })
}
