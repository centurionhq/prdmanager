//! The operations of the store.

use std::{collections::HashSet, sync::Arc};

use sqlx::{PgConnection, PgPool, Postgres, Transaction};
use uuid::Uuid;

use super::{
    error::{DesignError, DesignErrorCode as Code},
    guard::Held,
    history::{self, Direction},
    limits,
    rows::{self, DesignFile, FileMeta},
    write::Writing,
    Screens,
};

/// What a revision records of who made it.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Origin {
    Agent,
    Manual,
    Restore,
}

impl Origin {
    pub(crate) fn as_str(self) -> &'static str {
        match self {
            Self::Agent => "agent",
            Self::Manual => "manual",
            Self::Restore => "restore",
        }
    }
}

/// Who is changing the design and why.
#[derive(Debug, Clone)]
pub struct Author {
    pub created_by: String,
    pub origin: Origin,
    pub summary: String,
}

impl Author {
    #[must_use]
    pub fn new(created_by: &str, origin: Origin, summary: &str) -> Self {
        Self {
            created_by: created_by.into(),
            origin,
            summary: summary.into(),
        }
    }
}

#[derive(Debug, Clone)]
pub struct NewDesign<'a> {
    pub project: Uuid,
    pub title: &'a str,
    /// A value of the `design_kind` enum.
    pub kind: &'a str,
    pub created_by: &'a str,
    pub conversation: Option<Uuid>,
    pub document: Option<Uuid>,
    pub section_anchor: Option<&'a str>,
}

impl<'a> NewDesign<'a> {
    #[must_use]
    pub fn new(project: Uuid, title: &'a str, kind: &'a str, created_by: &'a str) -> Self {
        Self {
            project,
            title,
            kind,
            created_by,
            conversation: None,
            document: None,
            section_anchor: None,
        }
    }

    /// Inserts the row on a transaction of the organization.
    pub(crate) async fn insert(&self, conn: &mut PgConnection, org_id: &str) -> sqlx::Result<Uuid> {
        sqlx::query_scalar(
            "INSERT INTO design_projects (org_id, project_id, conversation_id, document_id, section_anchor, title, kind, created_by) \
             VALUES ($1, $2, $3, $4, $5, $6, $7::design_kind, $8) RETURNING id",
        )
        .bind(org_id)
        .bind(self.project)
        .bind(self.conversation)
        .bind(self.document)
        .bind(self.section_anchor)
        .bind(self.title)
        .bind(self.kind)
        .bind(self.created_by)
        .fetch_one(conn)
        .await
    }
}

/// One exact piece of a file to replace.
#[derive(Debug, Clone)]
pub struct Patch {
    pub path: String,
    pub expected_text: String,
    pub replacement: String,
    /// Which one, from 0, when the text appears more than once.
    pub occurrence: Option<usize>,
}

#[derive(Debug, Clone)]
pub struct Written {
    pub file: FileMeta,
    /// The number of the revision this write made.
    pub revision: i32,
}

pub(super) fn patched(content: &str, patch: &Patch) -> Result<String, DesignError> {
    let Patch {
        path,
        expected_text,
        replacement,
        occurrence,
    } = patch;
    let starts: Vec<usize> = if expected_text.is_empty() {
        Vec::new()
    } else {
        content
            .match_indices(expected_text.as_str())
            .map(|(at, _)| at)
            .collect()
    };
    if occurrence.is_none() && starts.len() > 1 {
        let message = format!(
            "that text appears {} times in {path}; quote more of it or say which occurrence",
            starts.len()
        );
        return Err(DesignError::new(Code::TextAmbiguous, message));
    }
    let Some(&start) = starts.get(occurrence.unwrap_or(0)) else {
        let message = format!("that text is not in {path}; read it again");
        return Err(DesignError::new(Code::TextNotFound, message));
    };
    let mut result = content.to_owned();
    result.replace_range(start..start + expected_text.len(), replacement);
    Ok(result)
}

/// The designs of one organization. Each write is one transaction.
#[derive(Clone)]
pub struct DesignStore {
    pool: PgPool,
    pub(super) org_id: String,
    pub(super) screens: Arc<dyn Screens>,
    /// The job whose writes these are.
    job: Option<Uuid>,
}

impl DesignStore {
    /// `org_id` comes from an access check, never from the request.
    #[must_use]
    pub fn new(pool: PgPool, org_id: &str, screens: Arc<dyn Screens>) -> Self {
        Self {
            pool,
            org_id: org_id.into(),
            screens,
            job: None,
        }
    }

    /// A store for the writes of a job: each revision it makes is noted on the job, which is how they
    /// are told from everyone else's.
    #[must_use]
    pub fn for_job(mut self, job: Uuid) -> Self {
        self.job = Some(job);
        self
    }

    pub(super) async fn tenant(&self) -> sqlx::Result<Transaction<'static, Postgres>> {
        crate::store::tenant(&self.pool, &self.org_id).await
    }

    /// The transaction that holds the design's row. Dropping it undoes the write.
    pub(super) async fn writing(&self, design: Uuid) -> Result<Writing<'_>, DesignError> {
        let mut tx = self.tenant().await?;
        let found = rows::lock_design(&mut tx, design).await?;
        let design = found.ok_or_else(|| DesignError::new(Code::NotFound, "no such design"))?;
        let held = Held::read(&mut tx, design.id).await?;
        Ok(Writing {
            tx,
            design,
            screens: self.screens.as_ref(),
            held,
            job: self.job,
        })
    }

    /// Checks what is locked over what the write left, and keeps it.
    pub(super) async fn keep(&self, mut writing: Writing<'_>) -> Result<(), DesignError> {
        let held = writing.held;
        held.check(&mut writing.tx, writing.design.id, writing.screens)
            .await?;
        writing.tx.commit().await?;
        Ok(())
    }

    /// # Errors
    /// If the database refuses the row.
    pub async fn create(&self, design: NewDesign<'_>) -> Result<Uuid, DesignError> {
        let mut tx = self.tenant().await?;
        let id = design.insert(&mut tx, &self.org_id).await?;
        tx.commit().await?;
        Ok(id)
    }

    /// # Errors
    /// If the database fails.
    pub async fn read_file(
        &self,
        design: Uuid,
        path: &str,
    ) -> Result<Option<DesignFile>, DesignError> {
        let mut tx = self.tenant().await?;
        Ok(rows::read_file(&mut tx, design, path).await?)
    }

    /// `expected_version: None` creates the file; a number replaces exactly that version.
    ///
    /// # Errors
    /// See [`super::DesignErrorCode`].
    pub async fn write_file(
        &self,
        design: Uuid,
        path: &str,
        content: &str,
        expected_version: Option<i32>,
        author: &Author,
    ) -> Result<Written, DesignError> {
        limits::assert_path(path)?;
        let mut writing = self.writing(design).await?;
        if expected_version.is_some() {
            writing.current(path, expected_version).await?;
        } else if writing.file(path).await?.is_some() {
            let message = format!("{path} already exists; patch it or replace it by its version");
            return Err(DesignError::new(Code::FileExists, message));
        }
        let (file, revision) = writing.save(path, content, author).await?;
        self.keep(writing).await?;
        Ok(Written { file, revision })
    }

    /// Writes what `change` makes of the file's current content, as one revision. Source patches and
    /// hand edits go through here with their own checks in `change`.
    ///
    /// # Errors
    /// Those of `change`, and those of a write.
    pub async fn change_file(
        &self,
        design: Uuid,
        path: &str,
        expected_version: Option<i32>,
        author: &Author,
        change: impl FnOnce(&str) -> Result<String, DesignError> + Send,
    ) -> Result<Written, DesignError> {
        limits::assert_path(path)?;
        let mut writing = self.writing(design).await?;
        let current = writing.current(path, expected_version).await?;
        let content = change(&current.content)?;
        let (file, revision) = writing.save(path, &content, author).await?;
        self.keep(writing).await?;
        Ok(Written { file, revision })
    }

    /// # Errors
    /// Those of a write.
    pub async fn append_file(
        &self,
        design: Uuid,
        path: &str,
        content: &str,
        expected_version: Option<i32>,
        author: &Author,
    ) -> Result<Written, DesignError> {
        self.change_file(design, path, expected_version, author, |current| {
            Ok(format!("{current}{content}"))
        })
        .await
    }

    /// # Errors
    /// `text_not_found`, `text_ambiguous` and those of a write.
    pub async fn patch_file(
        &self,
        design: Uuid,
        patch: &Patch,
        expected_version: Option<i32>,
        author: &Author,
    ) -> Result<Written, DesignError> {
        self.change_file(design, &patch.path, expected_version, author, |current| {
            patched(current, patch)
        })
        .await
    }

    /// The revision the deletion made.
    ///
    /// # Errors
    /// Those of a write.
    pub async fn delete_file(
        &self,
        design: Uuid,
        path: &str,
        expected_version: Option<i32>,
        author: &Author,
    ) -> Result<i32, DesignError> {
        limits::assert_path(path)?;
        let mut writing = self.writing(design).await?;
        writing.current(path, expected_version).await?;
        rows::delete_file(&mut writing.tx, design, path).await?;
        let revision = writing.revise(author).await?;
        self.keep(writing).await?;
        Ok(revision)
    }

    /// Changes several files the design has, all of them or none, as one revision. The limits hold
    /// over how the design ends up, not over each file on the way.
    ///
    /// # Errors
    /// Those of a write.
    pub async fn edit_files(
        &self,
        design: Uuid,
        expected_revision: i32,
        files: &[(&str, &str)],
        author: &Author,
    ) -> Result<(i32, Vec<FileMeta>), DesignError> {
        for (path, _) in files {
            limits::assert_path(path)?;
        }
        let named: HashSet<&str> = files.iter().map(|(path, _)| *path).collect();
        if files.is_empty() || named.len() != files.len() {
            let message = "name each file to change once";
            return Err(DesignError::new(Code::InvalidContent, message));
        }
        let mut writing = self.writing(design).await?;
        writing.assert_revision(Some(expected_revision))?;
        let present = rows::list_files(&mut writing.tx, design).await?;
        let mut total: std::collections::HashMap<&str, usize> = present
            .iter()
            .map(|file| (file.path.as_str(), usize::try_from(file.bytes).unwrap_or(0)))
            .collect();
        let mut contents = Vec::new();
        for &(path, written) in files {
            let Some(bytes) = total.get_mut(path) else {
                let message = format!("no file at {path}");
                return Err(DesignError::new(Code::FileNotFound, message));
            };
            limits::assert_content(written)?;
            let content = writing.with_element_ids(path, written).await?;
            if content.len() > limits::MAX_FILE_BYTES {
                return Err(limits::too_large_file());
            }
            writing
                .assert_images_are_theirs(path, &content, &author.created_by)
                .await?;
            *bytes = content.len();
            contents.push((path, content));
        }
        if total.values().sum::<usize>() > limits::MAX_TOTAL_BYTES {
            return Err(limits::too_large_design());
        }
        writing
            .assert_history_fits(contents.iter().map(|(_, content)| content.len()).sum())
            .await?;
        let mut saved = Vec::new();
        for (path, content) in contents {
            saved.push(writing.put(path, &content, &author.created_by).await?);
        }
        let revision = writing.revise(author).await?;
        self.keep(writing).await?;
        Ok((revision, saved))
    }

    /// Leaves the design with exactly these files, as one revision.
    ///
    /// # Errors
    /// Those of a write.
    pub async fn replace_files(
        &self,
        design: Uuid,
        files: &[(&str, &str)],
        author: &Author,
    ) -> Result<i32, DesignError> {
        self.assert_storable(files)?;
        let mut writing = self.writing(design).await?;
        let mut changed = Vec::new();
        for &(path, content) in files {
            let now = writing.file(path).await?;
            if now.is_none_or(|file| file.content != content) {
                changed.push((path, content));
            }
        }
        writing
            .assert_history_fits(changed.iter().map(|(_, content)| content.len()).sum())
            .await?;
        let kept: HashSet<&str> = files.iter().map(|(path, _)| *path).collect();
        for file in rows::list_files(&mut writing.tx, design).await? {
            if !kept.contains(file.path.as_str()) {
                rows::delete_file(&mut writing.tx, design, &file.path).await?;
            }
        }
        for (path, content) in changed {
            writing.put(path, content, &author.created_by).await?;
        }
        let revision = writing.revise(author).await?;
        self.keep(writing).await?;
        Ok(revision)
    }

    /// What the store would refuse of a new design's files, asked before the design exists.
    ///
    /// # Errors
    /// The refusal.
    pub fn assert_storable(&self, files: &[(&str, &str)]) -> Result<(), DesignError> {
        if files.len() > limits::MAX_FILES {
            return Err(limits::too_many_files());
        }
        let mut total = 0;
        for &(path, content) in files {
            limits::assert_path(path)?;
            limits::assert_content(content)?;
            // Twice over: before it is parsed, and with the element ids it is stored with.
            if content.len() > limits::MAX_FILE_BYTES {
                return Err(limits::too_large_file());
            }
            let mut bytes = content.len();
            if path.rsplit_once('.').is_some_and(|(_, end)| end == "html") {
                let marked = self.screens.assign_ids(content, None).ok_or_else(|| {
                    let message = format!("{path} is nested or repeated too much to be shown");
                    DesignError::new(Code::InvalidContent, message)
                })?;
                bytes = marked.len();
                if bytes > limits::MAX_FILE_BYTES {
                    return Err(limits::too_large_file());
                }
            }
            total += bytes;
        }
        if total > limits::MAX_TOTAL_BYTES {
            return Err(limits::too_large_design());
        }
        Ok(())
    }

    /// Puts the files back as revision `number` had them, as a new revision.
    ///
    /// # Errors
    /// `revision_not_found`, `version_conflict` and those of a write.
    pub async fn restore_revision(
        &self,
        design: Uuid,
        number: i32,
        created_by: &str,
        expected_revision: Option<i32>,
    ) -> Result<i32, DesignError> {
        // Asked before the design is held, as in Node: a revision is never removed.
        let mut tx = self.tenant().await?;
        let target = rows::find_revision(&mut tx, design, number).await?;
        drop(tx);
        let target = target.ok_or_else(|| {
            DesignError::new(Code::RevisionNotFound, format!("no revision {number}"))
        })?;
        let mut writing = self.writing(design).await?;
        writing.assert_revision(expected_revision)?;
        history::put_back(&mut writing, &target, created_by).await?;
        let summary = format!("restored revision {number}");
        let author = Author::new(created_by, Origin::Restore, &summary);
        let revision = writing.revise(&author).await?;
        self.keep(writing).await?;
        Ok(revision)
    }

    async fn step(
        &self,
        design: Uuid,
        created_by: &str,
        expected_revision: i32,
        direction: Direction,
    ) -> Result<i32, DesignError> {
        let mut writing = self.writing(design).await?;
        writing.assert_revision(Some(expected_revision))?;
        let revision = history::step(&mut writing, direction, created_by).await?;
        self.keep(writing).await?;
        Ok(revision)
    }

    /// Puts back the files as they were before the last change that has not been undone.
    ///
    /// # Errors
    /// `nothing_to_undo`, `version_conflict` and those of a write.
    pub async fn undo(
        &self,
        design: Uuid,
        created_by: &str,
        expected_revision: i32,
    ) -> Result<i32, DesignError> {
        self.step(design, created_by, expected_revision, Direction::Undo)
            .await
    }

    /// # Errors
    /// `nothing_to_redo`, `version_conflict` and those of a write.
    pub async fn redo(
        &self,
        design: Uuid,
        created_by: &str,
        expected_revision: i32,
    ) -> Result<i32, DesignError> {
        self.step(design, created_by, expected_revision, Direction::Redo)
            .await
    }
}
