//! One write of a design: the transaction that holds its row, and the checks of `store.ts`.

use serde_json::json;
use sqlx::{Postgres, Transaction};
use uuid::Uuid;

use super::{
    error::{DesignError, DesignErrorCode as Code},
    guard::Held,
    limits,
    rows::{self, Design, DesignFile, FileMeta, NewRevision},
    Author, Screens,
};
use crate::jobs;

const SUMMARY_MAX_LENGTH: usize = 500;
/// A revision a job made (`design/job_written.rs`).
pub(super) const REVISION_EVENT: &str = "revision";

pub(super) struct Writing<'a> {
    pub tx: Transaction<'static, Postgres>,
    pub design: Design,
    pub screens: &'a dyn Screens,
    pub held: Held,
    pub job: Option<Uuid>,
}

/// `summary.slice(0, 500)`, which counts UTF-16 units.
fn clipped(summary: &str) -> String {
    let mut units = 0;
    summary
        .chars()
        .take_while(|c| {
            units += c.len_utf16();
            units <= SUMMARY_MAX_LENGTH
        })
        .collect()
}

impl Writing<'_> {
    pub async fn file(&mut self, path: &str) -> sqlx::Result<Option<DesignFile>> {
        rows::read_file(&mut self.tx, self.design.id, path).await
    }

    pub async fn current(
        &mut self,
        path: &str,
        expected: Option<i32>,
    ) -> Result<DesignFile, DesignError> {
        let Some(file) = self.file(path).await? else {
            let message = format!("no file at {path}");
            return Err(DesignError::new(Code::FileNotFound, message));
        };
        match expected {
            Some(expected) if expected != file.version => Err(DesignError::new(
                Code::VersionConflict,
                format!(
                    "{path} is now at version {}, not {expected}; read it again",
                    file.version
                ),
            )),
            _ => Ok(file),
        }
    }

    pub fn assert_revision(&self, expected: Option<i32>) -> Result<(), DesignError> {
        let now = self.design.revision;
        match expected {
            Some(expected) if expected != now => Err(DesignError::new(
                Code::VersionConflict,
                format!("the design is now at revision {now}, not {expected}"),
            )),
            _ => Ok(()),
        }
    }

    /// Deleting stays possible: it adds no version.
    pub async fn assert_history_fits(&mut self, added: usize) -> Result<(), DesignError> {
        let held = rows::version_bytes(&mut self.tx, self.design.id).await?;
        let added = i64::try_from(added).unwrap_or(i64::MAX);
        if held.saturating_add(added) > limits::MAX_VERSION_BYTES {
            let max = limits::MAX_VERSION_BYTES;
            return Err(DesignError::new(
                Code::DesignTooLarge,
                format!("the history of this design is full: its versions hold at most {max} bytes; make another design"),
            ));
        }
        Ok(())
    }

    async fn assert_fits(&mut self, path: &str, content: &str) -> Result<(), DesignError> {
        if content.len() > limits::MAX_FILE_BYTES {
            return Err(limits::too_large_file());
        }
        let files = rows::list_files(&mut self.tx, self.design.id).await?;
        let others: Vec<&FileMeta> = files.iter().filter(|file| file.path != path).collect();
        if others.len() >= limits::MAX_FILES {
            return Err(limits::too_many_files());
        }
        let total = others.iter().fold(content.len(), |sum, file| {
            sum + usize::try_from(file.bytes).unwrap_or(0)
        });
        if total > limits::MAX_TOTAL_BYTES {
            return Err(limits::too_large_design());
        }
        Ok(())
    }

    /// A screen gets the ids that editing and comments point at, keeping the ones it had.
    pub async fn with_element_ids(
        &mut self,
        path: &str,
        content: &str,
    ) -> Result<String, DesignError> {
        // Refused before it is parsed: the limit is also what bounds the parse.
        let is_screen = path.rsplit_once('.').is_some_and(|(_, end)| end == "html");
        if !is_screen || content.len() > limits::MAX_FILE_BYTES {
            return Ok(content.to_owned());
        }
        let previous = self.file(path).await?.map(|file| file.content);
        self.screens
            .assign_ids(content, previous.as_deref())
            .ok_or_else(|| {
                let message = format!("{path} is nested or repeated too much to be shown");
                DesignError::new(Code::InvalidContent, message)
            })
    }

    /// A screen names an attached image only if its owner put the name there.
    pub async fn assert_images_are_theirs(
        &mut self,
        path: &str,
        content: &str,
        user: &str,
    ) -> Result<(), DesignError> {
        if path.rsplit_once('.').is_none_or(|(_, end)| end != "html") {
            return Ok(());
        }
        let previous = self.file(path).await?.map(|file| file.content);
        let known = previous.map_or_else(Default::default, |html| {
            self.screens.embedded_images(&html, path)
        });
        let named = self.screens.embedded_images(content, path);
        if named.is_subset(&known) {
            return Ok(());
        }
        if let Some(conversation) = self.design.conversation_id {
            let owner = rows::conversation_owner(&mut self.tx, conversation).await?;
            if owner.as_deref() == Some(user) {
                return Ok(());
            }
        }
        Err(DesignError::new(
            Code::InvalidContent,
            format!("{path} names an attached image; only the person who attached it may add it to a screen"),
        ))
    }

    pub async fn put(&mut self, path: &str, content: &str, by: &str) -> sqlx::Result<FileMeta> {
        rows::put_file(&mut self.tx, &self.design, path, content, by).await
    }

    pub async fn revise(&mut self, author: &Author) -> sqlx::Result<i32> {
        let summary = clipped(&author.summary);
        self.record(NewRevision {
            origin: author.origin.as_str(),
            summary: &summary,
            created_by: &author.created_by,
            restored_from: None,
            redo_to: None,
            history_step: None,
        })
        .await
    }

    pub async fn record(&mut self, revision: NewRevision<'_>) -> sqlx::Result<i32> {
        let number = rows::add_revision(&mut self.tx, &self.design, revision).await?;
        if let Some(job) = self.job {
            let data = json!({ "type": REVISION_EVENT, "number": number });
            jobs::append_event_in(&mut self.tx, &self.design.org_id, job, &data).await?;
        }
        Ok(number)
    }

    pub async fn save(
        &mut self,
        path: &str,
        written: &str,
        author: &Author,
    ) -> Result<(FileMeta, i32), DesignError> {
        limits::assert_content(written)?;
        // Checked over what was written, before ids are handed out again.
        let before = self.file(path).await?.map(|file| file.content);
        self.held
            .assert_not_repeated(self.screens, path, before.as_deref(), written)?;
        let content = self.with_element_ids(path, written).await?;
        self.assert_images_are_theirs(path, &content, &author.created_by)
            .await?;
        self.assert_fits(path, &content).await?;
        self.assert_history_fits(content.len()).await?;
        let file = self.put(path, &content, &author.created_by).await?;
        Ok((file, self.revise(author).await?))
    }
}
