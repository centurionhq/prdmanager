//! Work orders from the `## Tareas`/`## Tasks` checklist of a blueprint (`workorders/generator.ts`),
//! and the status a document takes on publishing. Pure: whoever calls writes the documents, gives the
//! date and holds the lock.

use std::collections::HashSet;
use std::sync::LazyLock;

use regex::Regex;
use serde::Serialize;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};

use super::drift::Severity;
use super::frontmatter_document::ParsedDoc;
use super::frontmatter_hash::{js_regex, normalize_text, tasks_section};
use super::frontmatter_ids::{next_id, slugify};
use super::frontmatter_js::js_trim;
use super::frontmatter_render::render_document;
use super::lifecycle::{check_lifecycle, Grandfathered, Mode};

const MAX_TITLE: usize = 300;
const INHERITED_PATHS_DECLARATION: &str = "heredados del blueprint (el ítem no nombra archivos)";

static TASK_LINE: LazyLock<Regex> =
    LazyLock::new(|| js_regex(r"^[-*][{s}]*\[[ xX]\][{s}]*([^\n\r\x{2028}\x{2029}]+)$"));
static PATHS_LINE: LazyLock<Regex> =
    LazyLock::new(|| js_regex(r"^(?i-u:paths):[{s}]*([^\n\r\x{2028}\x{2029}]+)$"));

/// The status a document takes on publishing; Feedback keeps the one it had.
#[must_use]
pub fn published_status(kind: &str, current: Option<&Value>) -> Value {
    match kind {
        "MRD" | "PRD" | "FR" | "BC" => json!("approved"),
        "SDD" | "ADR" | "ART" => json!("active"),
        _ => current
            .filter(|value| !value.is_null())
            .cloned()
            .unwrap_or_else(|| json!("new")),
    }
}

/// A work order to create, `pending`.
#[derive(Debug, Clone, Serialize)]
pub struct PlannedWorkOrder {
    pub id: String,
    pub path: String,
    pub title: String,
    pub status: &'static str,
    pub content: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct Generation {
    pub created: Vec<PlannedWorkOrder>,
    /// Tasks that already had a work order, or repeat another one.
    pub skipped: usize,
}

struct Task<'a> {
    text: &'a str,
    /// The `paths:` line right under the item; wins over what the text names.
    paths: Vec<&'a str>,
}

fn tasks_of(body: &str) -> Vec<Task<'_>> {
    let Some(tasks) = tasks_section(body) else {
        return Vec::new();
    };
    let lines: Vec<&str> = tasks.split('\n').map(js_trim).collect();
    let capture = |regex: &Regex, line| Some(regex.captures(line)?.get(1)?.as_str());
    lines
        .iter()
        .enumerate()
        .filter_map(|(i, line)| {
            let text = js_trim(capture(&TASK_LINE, line)?);
            let paths = lines
                .get(i + 1)
                .and_then(|next| capture(&PATHS_LINE, next))
                .map(|list| {
                    list.split(',')
                        .map(js_trim)
                        .filter(|p| !p.is_empty())
                        .collect()
                })
                .unwrap_or_default();
            Some(Task { text, paths })
        })
        .collect()
}

fn contains_token(haystack: &str, needle: &str) -> bool {
    let is_word = |c: Option<char>| c.is_some_and(|c| c.is_ascii_alphanumeric() || c == '_');
    !needle.is_empty()
        && haystack.char_indices().any(|(at, _)| {
            haystack[at..].starts_with(needle)
                && !is_word(haystack[..at].chars().next_back())
                && !is_word(haystack[at + needle.len()..].chars().next())
        })
}

fn path_matches_text(path: &str, text: &str) -> bool {
    let base = path.rsplit('/').next().unwrap_or(path);
    if text.contains(path) {
        return true;
    }
    if base.contains(['*', '?']) {
        return false;
    }
    contains_token(text, base)
        || base
            .rfind('.')
            .is_some_and(|dot| dot > 0 && contains_token(text, &base[..dot]))
}

/// The `impacts_paths` of one task, and whether it inherited the whole list of the blueprint.
fn impact_paths(task: &Task, blueprint: &[String]) -> (Vec<String>, bool) {
    if !task.paths.is_empty() {
        return (task.paths.iter().map(|p| (*p).to_owned()).collect(), false);
    }
    let text = task.text.to_lowercase();
    let mut seen = HashSet::new();
    let matched: Vec<String> = blueprint
        .iter()
        .map(|p| {
            let p = js_trim(p);
            p.strip_prefix("./").unwrap_or(p)
        })
        .filter(|p| seen.insert(*p) && path_matches_text(&p.to_lowercase(), &text))
        .map(str::to_owned)
        .collect();
    if matched.is_empty() {
        (blueprint.to_vec(), true)
    } else {
        (matched, false)
    }
}

/// What tells that a task already has its work order.
fn source_task(blueprint: &str, text: &str) -> String {
    let digest = Sha256::digest(format!("{blueprint}\n{}", normalize_text(text)));
    let head: [u8; 8] = std::array::from_fn(|i| digest[i]);
    format!("{:016x}", u64::from_be_bytes(head))
}

/// The title limit counts UTF-16 units, as `slice` does.
fn title_of(text: &str) -> &str {
    let mut units = 0;
    let end = text.char_indices().find(|(_, c)| {
        units += c.len_utf16();
        units > MAX_TITLE
    });
    end.map_or(text, |(at, _)| &text[..at])
}

fn content(
    blueprint: &ParsedDoc,
    task: &Task,
    id: &str,
    source_task: &str,
    today: &str,
) -> Result<String, String> {
    let (paths, inherited) = impact_paths(task, &blueprint.impacts_paths);
    let declaration = if inherited {
        INHERITED_PATHS_DECLARATION.to_owned()
    } else {
        paths.join(", ")
    };
    let node = &blueprint.node;
    let fields = [
        ("id", json!(id)),
        ("type", json!("WO")),
        ("title", json!(title_of(task.text))),
        ("status", json!("pending")),
        ("created_at", json!(today)),
        ("implements", json!([node.id])),
        ("impacts_paths", json!(paths)),
        ("source_task", json!(source_task)),
        ("tags", json!(node.tags)),
    ];
    let body = format!(
        "## Objetivo\n{}\n\n## Contexto\n{} — {}; features: {}\n\npaths: {declaration}\n\n## Criterios de aceptación\n- [ ] Implementación realizada dentro del código gobernado por {}\n- [ ] Tests que cubren el cambio\n- [ ] Commit realizado con el trailer `Refs: {id}`",
        task.text,
        node.id,
        node.title,
        blueprint.list("architects").collect::<Vec<_>>().join(", "),
        node.id,
    );
    let fields = fields
        .into_iter()
        .map(|(key, value)| (key.to_owned(), value))
        .collect();
    render_document(&fields, &body)
}

/// The work orders still missing for a blueprint. `reserved_ids` are ids taken by documents that are
/// not in `docs`, `folder` is where work orders live and `today` the current UTC date (`YYYY-MM-DD`).
///
/// # Errors
/// With Node's message, when the blueprint is missing, is not one or fails its lifecycle design rule.
pub fn generate_work_orders(
    docs: &[ParsedDoc],
    blueprint_id: &str,
    grandfathered: &[Grandfathered],
    reserved_ids: &[String],
    folder: &str,
    today: &str,
) -> Result<Generation, String> {
    let blueprint = docs
        .iter()
        .find(|d| d.node.id == blueprint_id)
        .ok_or_else(|| format!("blueprint {blueprint_id} not found"))?;
    if !matches!(blueprint.kind(), "SDD" | "ADR") {
        return Err(format!("{blueprint_id} is not a blueprint"));
    }
    let errors: Vec<String> = check_lifecycle(docs, grandfathered, Mode::Edit)
        .into_iter()
        .filter(|i| i.node_id == blueprint_id && i.severity == Severity::Error)
        .map(|i| i.message)
        .collect();
    if !errors.is_empty() {
        return Err(format!(
            "{blueprint_id} fails its lifecycle design rule and cannot generate work orders: {}",
            errors.join("; ")
        ));
    }

    let tasks = tasks_of(&blueprint.node.body);
    let mut known: HashSet<String> = docs
        .iter()
        .filter(|d| d.kind() == "WO")
        .filter_map(|d| d.text("source_task"))
        .map(str::to_owned)
        .collect();
    let ids = docs.iter().map(|d| d.node.id.as_str());
    let mut taken: Vec<String> = ids
        .map(str::to_owned)
        .chain(reserved_ids.iter().cloned())
        .collect();

    let mut created = Vec::new();
    for task in &tasks {
        let source = source_task(&blueprint.node.id, task.text);
        if !known.insert(source.clone()) {
            continue;
        }
        let id = next_id("WO", taken.iter().map(String::as_str));
        taken.push(id.clone());
        created.push(PlannedWorkOrder {
            path: format!("{folder}/{id}-{}.md", slugify(task.text)),
            title: title_of(task.text).to_owned(),
            status: "pending",
            content: content(blueprint, task, &id, &source, today)?,
            id,
        });
    }
    Ok(Generation {
        skipped: tasks.len() - created.len(),
        created,
    })
}
