//! The tools that only leave a card about designs (variants, copy, export, import, own content) and the
//! one that lists what a live board may bind to. Nothing is made until the person's click.

use prdm_agent::ToolError;
use regex::Regex;
use serde_json::{json, Map, Value};
use uuid::Uuid;

use super::{
    super::tools::{cut, failed, scan, ConstruirTools},
    refused,
};
use crate::{
    agent::store,
    design::chat,
    permissions::{can, Action},
};

const WAITING: &str = "waiting for the person to confirm";
const TITLE_MAX: usize = 200;
const COPY_SUFFIX: &str = " (copia)";
const PROJECT_SOURCE: &str = "proyecto";
const MAX_FIELDS: usize = 150;
const MAX_FIELD_DEPTH: usize = 4;
const MAX_VALUE_UNITS: usize = 2000;
const HOW_TO_BIND: &str = "In a design, write data-cn-bind=\"<source>:<field>\" on the element whose text is the value (data-cn-bind-title, -aria-label, -alt, -value, -max, -min or -datetime for those attributes). No scripts and no expressions. Write \"Sin dato\" inside the element, never a made-up number. The server writes the value when the preview is shown. Name these bindings in the brief of the design. Only an administrator adds sources, in the «Datos» tab.";

/// A design of this conversation, as these tools read it.
pub(in crate::agent::construir) struct Listed {
    pub(in crate::agent::construir) id: Uuid,
    pub(in crate::agent::construir) title: String,
    kind: String,
    revision: i32,
}

/// Without control characters, in one line.
fn one_line(text: &str) -> String {
    text.split(char::is_control)
        .collect::<Vec<_>>()
        .join(" ")
        .trim()
        .to_owned()
}

/// Every plain value in `data` with the binding that shows it.
fn fields(source: &str, data: &Value) -> Vec<Value> {
    fn visit(source: &str, value: &Value, path: &mut Vec<String>, found: &mut Vec<Value>) {
        if found.len() >= MAX_FIELDS || path.len() > MAX_FIELD_DEPTH {
            return;
        }
        let named: Vec<(String, &Value)> = match value {
            Value::Object(object) => object.iter().map(|(k, v)| (k.clone(), v)).collect(),
            Value::Array(items) => items
                .iter()
                .enumerate()
                .map(|(at, v)| (at.to_string(), v))
                .collect(),
            Value::Null => return,
            plain => {
                if !path.is_empty() {
                    let value = match plain {
                        Value::String(text) => cut(text, MAX_VALUE_UNITS).into(),
                        other => other.clone(),
                    };
                    let bind = format!("{source}:{}", path.join("."));
                    found.push(json!({ "bind": bind, "value": value }));
                }
                return;
            }
        };
        for (name, child) in named {
            let word = (1..=64).contains(&name.len())
                && name.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_');
            if word {
                path.push(name);
                visit(source, child, path, found);
                path.pop();
            }
        }
    }
    let mut found = Vec::new();
    visit(source, data, &mut Vec::new(), &mut found);
    found
}

impl ConstruirTools {
    /// Every design of this conversation, oldest first.
    pub(super) async fn listed(&self) -> Result<Vec<Listed>, ToolError> {
        let access = &self.scope.access;
        let mut tx = self
            .scope
            .state
            .tenant(&access.org_id)
            .await
            .map_err(failed)?;
        let found: Vec<(Uuid, String, String, i32)> = sqlx::query_as(
            "SELECT id, title, kind::text, revision FROM design_projects \
             WHERE project_id = $1::uuid AND conversation_id = $2 ORDER BY created_at, id",
        )
        .bind(&access.project_id)
        .bind(self.scope.conversation)
        .fetch_all(&mut *tx)
        .await
        .map_err(failed)?;
        Ok(found
            .into_iter()
            .map(|(id, title, kind, revision)| Listed {
                id,
                title,
                kind,
                revision,
            })
            .collect())
    }

    /// The design of this conversation with that id.
    pub(in crate::agent::construir) async fn listed_one(
        &self,
        id: &Value,
    ) -> Result<Listed, ToolError> {
        let wanted = id.as_str().and_then(|id| Uuid::parse_str(id).ok());
        self.listed()
            .await?
            .into_iter()
            .find(|design| Some(design.id) == wanted)
            .ok_or_else(|| {
                refused(
                    "unknown_design",
                    "this conversation has no design with that id",
                )
            })
    }

    pub(super) async fn propose_variants(&self, input: &Value) -> Result<Value, ToolError> {
        let mut card = input.clone();
        if !input["designId"].is_null() {
            card["title"] = self.listed_one(&input["designId"]).await?.title.into();
        }
        let count = card["variants"].as_array().map_or(0, Vec::len);
        self.confirm("generate_variants", card).await?;
        Ok(json!({ "proposed": count, "status": WAITING }))
    }

    pub(super) async fn propose_variant_choice(&self, input: &Value) -> Result<Value, ToolError> {
        let pattern = Regex::new(r"(?s)\A(.*) · variante ([ABC]), (.*)\z").map_err(failed)?;
        let mut seen = Vec::new();
        let mut variants = Vec::new();
        for id in input["designIds"].as_array().into_iter().flatten() {
            if seen.contains(&id) {
                continue;
            }
            seen.push(id);
            let design = self.listed_one(id).await?;
            let parsed = pattern
                .captures(&design.title)
                .ok_or_else(|| refused("not_a_variant", "that design is not a variant"))?;
            variants.push((
                parsed[2].to_owned(),
                parsed[1].to_owned(),
                json!({ "designId": design.id, "name": &parsed[3] }),
            ));
        }
        if variants.len() < 2 {
            return Err(refused("not_enough_variants", "name at least two variants"));
        }
        variants.sort_by(|a, b| a.0.cmp(&b.0));
        let title = if input["baseDesignId"].is_null() {
            variants[0].1.clone()
        } else {
            self.listed_one(&input["baseDesignId"]).await?.title
        };
        let count = variants.len();
        let mut card = json!({
            "title": title,
            "variants": variants.into_iter().map(|(_, _, variant)| variant).collect::<Vec<_>>(),
        });
        if !input["baseDesignId"].is_null() {
            card["baseDesignId"] = input["baseDesignId"].clone();
        }
        self.confirm("choose_variant", card).await?;
        Ok(
            json!({ "proposed": count, "title": title, "status": "waiting for the person to choose" }),
        )
    }

    pub(super) async fn propose_duplicate(&self, input: &Value) -> Result<Value, ToolError> {
        let written: Vec<Listed> = self
            .listed()
            .await?
            .into_iter()
            .filter(|design| design.revision > 0)
            .collect();
        let wanted = input["designId"]
            .as_str()
            .and_then(|id| Uuid::parse_str(id).ok())
            .or_else(|| self.info().ok().and_then(|info| info.scope));
        let found = match wanted {
            Some(id) => written.iter().find(|design| design.id == id),
            None => written.first().filter(|_| written.len() == 1),
        };
        let Some(design) = found else {
            let ids: Vec<String> = written.iter().map(|d| d.id.to_string()).collect();
            return Err(refused(
                "unknown_design",
                format!("say which design, in designId: {}", ids.join(", ")),
            ));
        };
        let title = input["name"].as_str().map_or_else(
            || {
                let room = TITLE_MAX - COPY_SUFFIX.len();
                format!("{}{COPY_SUFFIX}", cut(&design.title, room))
            },
            str::to_owned,
        );
        let card = json!({
            "title": title, "designId": design.id, "sourceTitle": design.title,
            "version": design.revision,
        });
        self.confirm("duplicate_design", card).await?;
        Ok(json!({
            "proposed": "duplicate", "title": title, "sourceTitle": design.title,
            "version": design.revision, "status": WAITING,
        }))
    }

    pub(super) async fn propose_export(&self, input: &Value) -> Result<Value, ToolError> {
        let own = self.listed().await?;
        if own.is_empty() {
            return Err(refused(
                "no_design",
                "this conversation has no design to export",
            ));
        }
        let found = match input["designId"].as_str() {
            Some(id) => own.iter().find(|design| design.id.to_string() == id),
            None => own.first().filter(|_| own.len() == 1),
        };
        let Some(design) = found else {
            let ids: Vec<String> = own.iter().map(|d| d.id.to_string()).collect();
            return Err(refused(
                "unknown_design",
                format!("say which design, in designId: {}", ids.join(", ")),
            ));
        };
        let format = input["format"].as_str().unwrap_or_default();
        let (state, access) = (&self.scope.state, &self.scope.access);
        let unavailable = crate::exports::refusal(state, access, design.id, format)
            .await
            .map_err(failed)?;
        if let Some(message) = unavailable {
            return Err(refused("export_unavailable", message));
        }
        let mut card = json!({ "title": design.title, "designId": design.id, "format": format });
        if format == "png" && input["viewport"].is_string() {
            card["viewport"] = input["viewport"].clone();
        }
        self.confirm("export_design", card).await?;
        Ok(json!({ "proposed": format, "status": WAITING }))
    }

    /// The name of an attached image of this conversation.
    async fn capture_name(&self, id: &str) -> Result<String, ToolError> {
        let mut tx = self
            .scope
            .state
            .tenant(&self.scope.access.org_id)
            .await
            .map_err(failed)?;
        let found: Option<String> = sqlx::query_scalar(
            "SELECT name FROM attachments \
             WHERE id::text = $1 AND conversation_id = $2 AND path IS NOT NULL",
        )
        .bind(id)
        .bind(self.scope.conversation)
        .fetch_optional(&mut *tx)
        .await
        .map_err(failed)?;
        found.ok_or_else(|| {
            refused(
                "not_a_capture",
                "that is not an image attached to this conversation; read_attachment lists them",
            )
        })
    }

    pub(super) async fn propose_import(&self, input: &Value) -> Result<Value, ToolError> {
        let source = input["source"].as_str().unwrap_or_default();
        let keys: &[&str] = match source {
            "url" => &["url"],
            "repository" => &["repository", "paths"],
            "figma" => &["fileUrl"],
            _ => &["attachmentId"],
        };
        let mut request = Map::from_iter([("source".to_owned(), source.into())]);
        for key in keys {
            if let Some(value) = input.get(*key) {
                request.insert((*key).to_owned(), value.clone());
            }
        }
        let request = Value::Object(request);
        // The card's own schema judges the shape before anything is asked of the server.
        let shape = json!({
            "id": "x", "kind": "confirm", "action": "import_design", "title": "x",
            "request": request,
        });
        if crate::construir::cards::CARD(&shape).is_none() {
            return Err(refused(
                "invalid_import",
                "url and fileUrl are https addresses without credentials; a repository is \"owner/name\" with the paths of the files; a capture is the attachmentId of an image",
            ));
        }
        let (parts, ()) = axum::http::Request::new(()).into_parts();
        let (state, access) = (&self.scope.state, &self.scope.access);
        let unavailable =
            chat::import_refusal(state, access, &self.scope.org_slug(), parts, &request);
        if let Some(message) = unavailable {
            return Err(refused("import_unavailable", message));
        }
        let title = match source {
            "url" => request["url"].as_str().unwrap_or_default().to_owned(),
            "repository" => request["repository"]
                .as_str()
                .unwrap_or_default()
                .to_owned(),
            "figma" => request["fileUrl"].as_str().unwrap_or_default().to_owned(),
            _ => {
                let id = request["attachmentId"].as_str().unwrap_or_default();
                self.capture_name(id).await?
            }
        };
        let title = one_line(&title);
        let card = json!({ "title": cut(&title, TITLE_MAX), "request": request });
        self.confirm("import_design", card).await?;
        Ok(json!({ "proposed": source, "status": WAITING }))
    }

    async fn add_content(&self, input: &Value, name: &str) -> Result<Value, ToolError> {
        let when = one_line(input["when"].as_str().unwrap_or_default());
        let ids: Vec<&str> = input["attachmentIds"]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(Value::as_str)
            .collect();
        let kind = input["type"].as_str().unwrap_or_default();
        if kind.is_empty() || when.is_empty() || ids.is_empty() {
            return Err(refused(
                "incomplete",
                "type, when to use it and the attachmentIds of its files are needed; read_attachment lists them",
            ));
        }
        let mut files = Vec::new();
        for id in &ids {
            let mut tx = self
                .scope
                .state
                .tenant(&self.scope.access.org_id)
                .await
                .map_err(failed)?;
            let found: Option<(String, Option<String>)> = sqlx::query_as(
                "SELECT name, extracted_text FROM attachments \
                 WHERE id::text = $1 AND conversation_id = $2",
            )
            .bind(id)
            .bind(self.scope.conversation)
            .fetch_optional(&mut *tx)
            .await
            .map_err(failed)?;
            let (file, content) = found.ok_or_else(|| {
                refused(
                    "attachment_not_found",
                    "there is no such file in this conversation",
                )
            })?;
            // An image or an unread file has no text: it is refused as binary.
            files.push((file, content.unwrap_or_else(|| "\0".into())));
        }
        let mut kinds = input["kinds"].as_array().cloned().unwrap_or_default();
        if kinds.is_empty() {
            kinds.push("web_prototype".into());
        }
        let deck = kinds.first().is_some_and(|kind| kind == "deck");
        if !chat::accepts_content(kind == "skill", &files, deck) {
            return Err(refused(
                "content_rejected",
                "those files are not accepted: a skill is SKILL.md with its notes and a template one index.html with its styles, all plain text with nothing that runs",
            ));
        }
        let paths: Vec<&str> = files.iter().map(|(path, _)| path.as_str()).collect();
        Ok(json!({
            "title": name, "contentType": kind, "when": when, "kinds": kinds, "files": paths,
            "attachmentIds": ids,
        }))
    }

    /// What waits for an admin, by its name.
    async fn pending_content(&self, input: &Value) -> Result<Value, ToolError> {
        let access = &self.scope.access;
        let role = store::role(
            self.scope.state.pool(),
            &access.org_id,
            &access.project_id,
            &access.user_id,
        )
        .await
        .map_err(failed)?;
        if !role.is_some_and(|role| can(role, Action::ManageProjectSettings)) {
            return Err(refused(
                "not_admin",
                "only an admin of the project approves: it stays pending and is not used until then",
            ));
        }
        let mut tx = self
            .scope
            .state
            .tenant(&access.org_id)
            .await
            .map_err(failed)?;
        let pending: Vec<(String, String, String, i32)> = sqlx::query_as(
            "SELECT id::text, name, type::text, version FROM user_content \
             WHERE project_id = $1::uuid AND status = 'pending' ORDER BY name, id",
        )
        .bind(&access.project_id)
        .fetch_all(&mut *tx)
        .await
        .map_err(failed)?;
        let wanted = one_line(input["name"].as_str().unwrap_or_default()).to_lowercase();
        let matching: Vec<&(String, String, String, i32)> = pending
            .iter()
            .filter(|content| content.1.to_lowercase().contains(&wanted))
            .collect();
        let names = |all: &[&(String, String, String, i32)]| {
            all.iter()
                .map(|c| c.1.as_str())
                .collect::<Vec<_>>()
                .join(", ")
        };
        match matching.as_slice() {
            [(id, name, kind, version)] => Ok(json!({
                "title": name, "contentId": id, "contentType": kind, "version": version,
            })),
            [] => Err(refused(
                "nothing_pending",
                if pending.is_empty() {
                    "nothing waits for approval".to_owned()
                } else {
                    let all: Vec<_> = pending.iter().collect();
                    format!("none with that name waits; waiting: {}", names(&all))
                },
            )),
            several => Err(refused(
                "several_pending",
                format!("ask which one: {}", names(several)),
            )),
        }
    }

    pub(super) async fn propose_own_content(&self, input: &Value) -> Result<Value, ToolError> {
        let operation = input["operation"].as_str().unwrap_or_default();
        let named = || {
            let name = one_line(input["name"].as_str().unwrap_or_default());
            if name.is_empty() {
                return Err(refused("missing_name", "give it a name"));
            }
            Ok(name)
        };
        let (action, card) = match operation {
            "add" => {
                let name = named()?;
                ("save_user_content", self.add_content(input, &name).await?)
            }
            "from_design" => {
                let design = self.listed_one(&input["designId"]).await.map_err(|_| {
                    refused(
                        "design_not_found",
                        "there is no such design in this conversation",
                    )
                })?;
                let name = named()?;
                let mut when = one_line(input["when"].as_str().unwrap_or_default());
                if when.is_empty() {
                    let copy = format!("Una copia de «{}»", one_line(&design.title));
                    cut(&copy, 300).clone_into(&mut when);
                }
                (
                    "save_user_content",
                    json!({
                        "title": name, "contentType": "template", "when": when,
                        "kinds": [design.kind], "files": ["index.html"], "attachmentIds": [],
                        "designId": design.id,
                    }),
                )
            }
            _ => ("review_user_content", self.pending_content(input).await?),
        };
        let title = card["title"].clone();
        self.confirm(action, card).await?;
        Ok(json!({ "proposed": operation, "title": title, "status": WAITING }))
    }

    /// The project's own work orders and metrics, as a live board reads them.
    async fn project_reading(&self) -> Result<Value, ToolError> {
        let (state, access) = (&self.scope.state, &self.scope.access);
        let project = crate::derived::project(state, &access.org_id, &access.project_id)
            .await
            .map_err(failed)?;
        let metrics = crate::derived::board::metrics(state, &project)
            .await
            .map_err(failed)?;
        let docs = scan(state, access).await?;
        let statuses: Vec<&str> = docs
            .iter()
            .filter(|doc| doc.frontmatter.get("type").and_then(Value::as_str) == Some("WO"))
            .filter_map(|doc| doc.frontmatter.get("status").and_then(Value::as_str))
            .collect();
        let count = |wanted: &[&str]| statuses.iter().filter(|s| wanted.contains(*s)).count();
        Ok(json!({
            "nombre": project.name,
            "ordenes": {
                "total": count(&["pending", "in_progress", "done", "out_of_sync"]),
                "abiertas": count(&["pending", "in_progress", "out_of_sync"]),
                "pendientes": count(&["pending"]),
                "en_curso": count(&["in_progress"]),
                "hechas": count(&["done"]),
                "desactualizadas": count(&["out_of_sync"]),
            },
            "metricas": metrics,
        }))
    }

    pub(super) async fn list_data_sources(&self, input: &Value) -> Result<Value, ToolError> {
        let (state, access) = (&self.scope.state, &self.scope.access);
        let Some(source) = input["source"].as_str() else {
            let known = chat::data_sources(state, access).await.map_err(failed)?;
            let mut sources = vec![
                json!({ "key": PROJECT_SOURCE, "name": "Métricas del proyecto", "status": "ok" }),
            ];
            sources.extend(
                known.into_iter().map(
                    |(key, name, status)| json!({ "key": key, "name": name, "status": status }),
                ),
            );
            return Ok(json!({ "sources": sources, "howToBind": HOW_TO_BIND }));
        };
        if source == PROJECT_SOURCE {
            let data = self.project_reading().await?;
            return Ok(json!({
                "source": source, "fetchedAt": crate::designs::iso(chrono::Utc::now()),
                "fields": fields(source, &data), "howToBind": HOW_TO_BIND,
            }));
        }
        let (data, fetched_at, down) = chat::data_reading(state, access, source)
            .await
            .map_err(failed)?
            .ok_or_else(|| {
                refused(
                    "unknown_source",
                    "there is no such source in this project; call list_data_sources without arguments",
                )
            })?;
        Ok(json!({
            "source": source, "fetchedAt": fetched_at, "down": down,
            "fields": fields(source, &data), "howToBind": HOW_TO_BIND,
        }))
    }
}
