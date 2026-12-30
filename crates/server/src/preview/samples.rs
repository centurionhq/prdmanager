//! The pages that are not a design yet (`preview/listener.ts`): a design system's sample `/s/`, a
//! template's example `/t/` and what an import card holds `/i/`. Each link names who it was made for,
//! is signed with a key of its own, and access is checked on every request.

use std::fmt::Write;

use prdm_design_html::{
    sanitize::{sanitize_html, Files},
    system::{tokens_to_css, SystemDocument},
};
use serde_json::Value;
use uuid::Uuid;

use crate::{
    design::{content::templates, systems},
    designgen::content,
    store::tenant,
};

use super::listener::{Failure, Preview};

#[derive(Debug, Clone, Copy)]
pub(super) enum Sample {
    System,
    Template,
    Import,
}

impl Sample {
    /// The path of its links, and the purpose its key is derived from.
    pub(super) fn of(path: &str) -> Option<(Self, &str)> {
        [
            ("/s/", Self::System),
            ("/t/", Self::Template),
            ("/i/", Self::Import),
        ]
        .into_iter()
        .find_map(|(prefix, kind)| Some((kind, path.strip_prefix(prefix)?)))
    }

    pub(super) fn purpose(self) -> &'static str {
        match self {
            Self::System => "prdm:design-system-preview:v1",
            Self::Template => "prdm:template-preview:v1",
            Self::Import => "prdm:design-import-preview:v1",
        }
    }
}

fn escape_html(text: &str) -> String {
    text.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
}

/// The sample of a system: its tokens and each of its components.
fn system_page<'a>(name: &str, css: &str, components: impl Iterator<Item = &'a str>) -> String {
    let name = escape_html(name);
    let mut page = format!(
        "<!DOCTYPE html><html><head><meta charset=\"utf-8\"><title>{name}</title><style>\n{css}\nbody {{ margin: 0; padding: 24px; display: grid; gap: 24px; background: var(--bg); color: var(--fg); font-family: var(--font-body, var(--font-sans)); }}\n</style></head><body><h1>{name}</h1>\n"
    );
    for markup in components {
        let _ = writeln!(page, "<div>{markup}</div>");
    }
    page.push_str("</body></html>");
    page
}

fn text<'a>(claims: &'a Value, key: &str) -> &'a str {
    claims[key].as_str().unwrap_or_default()
}

impl Preview {
    /// The sanitized page the claims name, if the person they were made for can still see the project.
    pub(super) async fn sample(
        &self,
        kind: Sample,
        claims: &Value,
    ) -> Result<Option<String>, Failure> {
        let user = text(claims, "user");
        let found = self
            .project(text(claims, "org"), text(claims, "project"), user)
            .await?;
        let Some((org, project)) = found else {
            return Ok(None);
        };
        let (source, path, resources) = match kind {
            Sample::System => match self.system(&org, project, text(claims, "system")).await? {
                Some(page) => (page, "index.html".to_owned(), Files::new()),
                None => return Ok(None),
            },
            Sample::Template => {
                match self
                    .template(&org, project, text(claims, "template"))
                    .await?
                {
                    Some(page) => (page, "index.html".to_owned(), Files::new()),
                    None => return Ok(None),
                }
            }
            Sample::Import => match self.imported(&org, project, claims).await? {
                Some(found) => found,
                None => return Ok(None),
            },
        };
        let html = tokio::task::spawn_blocking(move || {
            sanitize_html(&source, &path, &resources, &Files::new())
        })
        .await?;
        Ok(Some(html))
    }

    async fn system(&self, org: &str, project: Uuid, id: &str) -> Result<Option<String>, Failure> {
        if let Some(shipped) = content::shipped(id) {
            let css = content::shipped_tokens(id).unwrap_or_default();
            let components = shipped.components.iter().map(|c| c.1.as_str());
            return Ok(Some(system_page(&shipped.name, css, components)));
        }
        let Ok(id) = Uuid::parse_str(id) else {
            return Ok(None);
        };
        // A draft is shown too: this is where a person looks before approving it.
        let Some(own) = systems::find(&self.pool, org, project, id).await? else {
            return Ok(None);
        };
        let stored = systems::document(&self.pool, org, project, id, own.version).await?;
        let Some(document) = stored else {
            return Ok(None);
        };
        let document: SystemDocument = serde_json::from_value(document)?;
        let css = tokens_to_css(&document.tokens);
        let components = document.components.iter().map(|c| c.markup.as_str());
        Ok(Some(system_page(&document.name, &css, components)))
    }

    async fn template(
        &self,
        org: &str,
        project: Uuid,
        id: &str,
    ) -> Result<Option<String>, Failure> {
        if let Some(shipped) = templates().iter().find(|t| t.id == id) {
            return Ok(Some(shipped.html.to_owned()));
        }
        let mut tx = tenant(&self.pool, org).await?;
        let own: Option<Option<String>> = sqlx::query_scalar(
            "SELECT files->>'index.html' FROM user_content \
             WHERE id::text = $1 AND project_id = $2 AND type = 'template' AND status = 'approved'",
        )
        .bind(id)
        .bind(project)
        .fetch_optional(&mut *tx)
        .await?;
        Ok(own.flatten())
    }

    /// The entry screen of the pending card, if it is still the person's and still pending.
    async fn imported(
        &self,
        org: &str,
        project: Uuid,
        claims: &Value,
    ) -> Result<Option<(String, String, Files)>, Failure> {
        let Ok(conversation) = Uuid::parse_str(text(claims, "conversation")) else {
            return Ok(None);
        };
        let mut tx = tenant(&self.pool, org).await?;
        let card: Option<Option<Value>> = sqlx::query_scalar(
            "SELECT card FROM agent_conversations \
             WHERE id = $1 AND owner_id = $2 AND project_id = $3",
        )
        .bind(conversation)
        .bind(text(claims, "user"))
        .bind(project)
        .fetch_optional(&mut *tx)
        .await?;
        let Some(card) = card.flatten() else {
            return Ok(None);
        };
        if card["action"] != "create_imported_design" || card["id"] != claims["card"] {
            return Ok(None);
        }
        let mut files: Files = card["files"]
            .as_array()
            .into_iter()
            .flatten()
            .map(|file| {
                (
                    text(file, "path").to_owned(),
                    text(file, "content").to_owned(),
                )
            })
            .collect();
        let entry = if files.contains_key("index.html") {
            Some("index.html".to_owned())
        } else {
            files
                .keys()
                .filter(|path| super::listener::is_screen(path))
                .min()
                .cloned()
        };
        Ok(entry.and_then(|entry| {
            let source = files.remove(&entry)?;
            Some((source, entry, files))
        }))
    }
}
