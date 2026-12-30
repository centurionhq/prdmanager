//! The design systems in the conversation (`find-design-systems.ts`, `show-design-system.ts`,
//! `propose-design-system.ts`, `edit-design-system.ts`). What writes one is a card.

use prdm_agent::ToolError;
use serde_json::{json, Map, Value};

use super::{
    super::tools::{failed, ConstruirTools},
    refused,
};
use crate::design::chat::{self, Found};

const WAITING: &str = "waiting for the person to confirm";

fn source_of(system: &Found) -> &'static str {
    if system.shipped {
        "shipped"
    } else {
        "project"
    }
}

fn status_of(system: &Found) -> &'static str {
    if system.approved {
        "approved"
    } else {
        "draft"
    }
}

/// A card is only shown for something that can be written when the person confirms it.
fn assert_writable(base: Value, changes: &Value, name: Option<&str>) -> Result<(), ToolError> {
    let mut document = chat::with_changes(base, changes);
    if let Some(name) = name {
        document["name"] = name.into();
    }
    chat::cleaned(document)
        .map(|_| ())
        .map_err(|message| refused("invalid_design_system", message))
}

impl ConstruirTools {
    async fn require_system(&self, id: &Value) -> Result<Found, ToolError> {
        let (state, access) = (&self.scope.state, &self.scope.access);
        let found = match id.as_str() {
            Some(id) => chat::find_system(state, access, id).await.map_err(failed)?,
            None => None,
        };
        found.ok_or_else(|| {
            refused(
                "unknown_design_system",
                "this project has no design system with that id; see find_design_systems",
            )
        })
    }

    pub(super) async fn find_design_systems(&self, input: &Value) -> Result<Value, ToolError> {
        let (state, access) = (&self.scope.state, &self.scope.access);
        if !input["systemId"].is_null() {
            let found = self.require_system(&input["systemId"]).await?;
            let mut answer = json!({
                "id": found.id, "name": found.name, "category": found.category,
                "source": source_of(&found), "status": status_of(&found),
                "version": found.version,
            });
            if let Some(written) = found.document.as_object() {
                for (key, value) in written {
                    if key != "components" {
                        answer[key.as_str()] = value.clone();
                    }
                }
                answer["components"] = written
                    .get("components")
                    .and_then(Value::as_array)
                    .into_iter()
                    .flatten()
                    .map(|component| component["name"].clone())
                    .collect();
            }
            return Ok(answer);
        }
        let default = chat::default_system(state, access).await.map_err(failed)?;
        let mut systems = chat::list_systems(state, access).await.map_err(failed)?;
        for system in &mut systems {
            if system["id"].as_str() == default.as_deref() {
                system["default"] = true.into();
            }
        }
        Ok(json!({ "systems": systems }))
    }

    pub(super) async fn show_design_system(&self, input: &Value) -> Result<Value, ToolError> {
        let view = input["view"].as_str().unwrap_or_default();
        let (shown, named) = if view == "catalog" {
            let mut shown = json!({ "view": view });
            if let Some(query) = input["query"].as_str().filter(|query| !query.is_empty()) {
                shown["query"] = query.into();
            }
            (shown, None)
        } else {
            let found = self.require_system(&input["systemId"]).await?;
            if view == "history" && found.shipped {
                return Err(refused(
                    "no_history",
                    "a shipped design system has no versions of this project",
                ));
            }
            let mut shown = json!({ "view": view, "id": found.id, "name": found.name });
            if view == "export" {
                shown["version"] = found.version.into();
                shown["format"] = input["format"].as_str().unwrap_or("css").into();
            }
            (shown, Some((found.id, found.name)))
        };
        self.events
            .push(json!({ "type": "design_system", "view": shown }));
        let mut answer = json!({ "shown": view });
        if let Some((id, name)) = named {
            answer["systemId"] = id.into();
            answer["name"] = name.into();
        }
        Ok(answer)
    }

    async fn card_of_system(&self, title: &str, change: Value) -> Result<Value, ToolError> {
        let operation = change["operation"].clone();
        let card = json!({ "title": title, "change": change });
        self.confirm("design_system", card).await?;
        Ok(json!({ "proposed": operation, "title": title, "status": WAITING }))
    }

    /// A card for a site or a repository this server can reach: nothing is requested until the click.
    fn source_card(&self, input: &Value) -> Result<Value, ToolError> {
        let repository = input["source"] == "repository";
        let keys: &[&str] = if repository {
            &["source", "repository", "paths"]
        } else {
            &["source", "url"]
        };
        let request: Map<String, Value> = keys
            .iter()
            .filter_map(|key| Some(((*key).to_owned(), input.get(*key)?.clone())))
            .collect();
        let request = Value::Object(request);
        let shape = json!({
            "id": "x", "kind": "confirm", "action": "import_design", "title": "x",
            "request": request,
        });
        let asked = matches!(request["source"].as_str(), Some("url" | "repository"));
        if !asked || crate::construir::cards::CARD(&shape).is_none() {
            return Err(refused(
                "invalid_import",
                "source \"url\" takes an https address without credentials; source \"repository\" takes \"owner/name\" and the paths of its files",
            ));
        }
        let (parts, ()) = axum::http::Request::new(()).into_parts();
        let (state, access) = (&self.scope.state, &self.scope.access);
        let slug = self.scope.org_slug();
        if let Some(message) = chat::import_refusal(state, access, &slug, parts, &request) {
            return Err(refused("import_unavailable", message));
        }
        Ok(json!({ "operation": "from_source", "request": request }))
    }

    pub(super) async fn propose_design_system(&self, input: &Value) -> Result<Value, ToolError> {
        let operation = input["operation"].as_str().unwrap_or_default();
        let changes = &input["changes"];
        let required_name = || {
            input["name"]
                .as_str()
                .map(str::trim)
                .filter(|name| !name.is_empty())
                .ok_or_else(|| {
                    refused(
                        "name_required",
                        "say what the new design system is called, in name",
                    )
                })
        };
        let attached = |endings: &[&str], what: &str| {
            let files = &self.info()?.files;
            let has = files.iter().any(|file| {
                let file = file.to_lowercase();
                endings.iter().any(|ending| file.ends_with(ending))
            });
            if has {
                Ok(())
            } else {
                Err(refused(
                    "nothing_attached",
                    format!("the person has not attached {what}; ask them to use «Adjuntar»"),
                ))
            }
        };
        let (title, change) = match operation {
            "from_source" => {
                let title = required_name()?.to_owned();
                (title, self.source_card(input)?)
            }
            "from_files" => {
                attached(
                    &[".css", ".md", ".json"],
                    "CSS variables, a DESIGN.md or a token JSON",
                )?;
                (
                    required_name()?.to_owned(),
                    json!({ "operation": operation }),
                )
            }
            "import" => {
                attached(&[".zip"], "a .zip")?;
                let title = input["name"].as_str().unwrap_or("Design system");
                (title.to_owned(), json!({ "operation": operation }))
            }
            "create" => {
                let title = required_name()?.to_owned();
                let base = if input["systemId"].is_null() {
                    None
                } else {
                    Some(self.require_system(&input["systemId"]).await?)
                };
                let mut change = json!({ "operation": operation });
                let document = match base {
                    Some(base) => {
                        change["from"] = json!({ "id": base.id, "name": base.name });
                        base.document
                    }
                    None => chat::blank(&title),
                };
                assert_writable(document, changes, Some(&title))?;
                if !changes.is_null() {
                    change["changes"] = changes.clone();
                }
                (title, change)
            }
            _ => return self.propose_over_system(input, operation).await,
        };
        self.card_of_system(&title, change).await
    }

    /// The operations over a system that is there: duplicate, approve and activate.
    async fn propose_over_system(
        &self,
        input: &Value,
        operation: &str,
    ) -> Result<Value, ToolError> {
        let system = self.require_system(&input["systemId"]).await?;
        let changes = &input["changes"];
        let mut change = json!({ "operation": operation, "systemId": system.id });
        match operation {
            "duplicate" => {
                assert_writable(system.document.clone(), changes, None)?;
                if !changes.is_null() {
                    change["changes"] = changes.clone();
                }
            }
            "approve" => {
                if system.shipped {
                    return Err(refused(
                        "nothing_to_approve",
                        "a shipped design system is already approved",
                    ));
                }
                if system.approved {
                    return Err(refused(
                        "nothing_to_approve",
                        format!("version {} is already approved", system.version),
                    ));
                }
                change["version"] = system.version.into();
            }
            _ => {
                let (state, access) = (&self.scope.state, &self.scope.access);
                if !system.shipped && !system.ever_approved {
                    return Err(refused(
                        "not_approved",
                        "only an approved design system can be the default; propose approving it first",
                    ));
                }
                let admin = chat::activation_needs_admin(state, access, &system.id)
                    .await
                    .map_err(failed)?;
                change["adminOnly"] = admin.into();
            }
        }
        self.card_of_system(&system.name, change).await
    }

    pub(super) async fn edit_design_system(&self, input: &Value) -> Result<Value, ToolError> {
        let system = self.require_system(&input["systemId"]).await?;
        let changes = &input["changes"];
        if changes.as_object().is_none_or(Map::is_empty) {
            return Err(refused("invalid_arguments", "say what to change"));
        }
        assert_writable(system.document.clone(), changes, None)?;
        // An approved system is not written in place: the card offers a draft copy.
        let change = if system.approved {
            json!({ "operation": "duplicate", "systemId": system.id, "changes": changes })
        } else {
            json!({
                "operation": "edit", "systemId": system.id, "version": system.version,
                "changes": changes,
            })
        };
        self.card_of_system(&system.name, change).await
    }
}
