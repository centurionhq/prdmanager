//! The changes a person makes by hand over the source of a screen (`editFile` and `editSlides` of
//! `store.ts`).

use prdm_design_html::{
    patch::{apply_patch, Patch},
    slides::{apply_operation, Operation},
    validate::validate_design,
};
use uuid::Uuid;

use super::{
    error::{DesignError, DesignErrorCode as Code},
    limits, rows,
    store::patched,
    write::Writing,
    Author, DesignStore, Written,
};

/// Each operation parses the whole screen again, so their product is what one request costs.
const MAX_EDIT_WORK: usize = 4_000_000;

/// The slide an operation was about, as it ended up.
#[derive(Debug, Clone, serde::Serialize)]
pub struct EditedSlide {
    pub id: String,
    pub number: usize,
    pub title: String,
}

fn rejected(message: impl std::fmt::Display) -> DesignError {
    DesignError::new(Code::EditRejected, message.to_string())
}

/// An edit by hand may not bring in what delivering a design refuses, such as an address outside it.
async fn assert_nothing_new_is_wrong(
    writing: &mut Writing<'_>,
    path: &str,
    before: &str,
    after: &str,
) -> Result<(), DesignError> {
    let files = rows::list_files(&mut writing.tx, writing.design.id).await?;
    // The other files are only names a reference may point at: their content is not read.
    let issues_of = |content: &str| {
        let mut sources = vec![(path, content)];
        sources.extend(
            files
                .iter()
                .filter(|file| file.path != path)
                .map(|file| (file.path.as_str(), "")),
        );
        let mut issues = validate_design(&sources, false);
        issues.retain(|issue| issue.path == path);
        issues
    };
    let mut known = issues_of(before);
    for issue in issues_of(after) {
        let same = known
            .iter()
            .position(|old| old.code == issue.code && old.message == issue.message);
        match same {
            Some(at) => {
                known.swap_remove(at);
            }
            None => return Err(rejected(issue.message)),
        }
    }
    Ok(())
}

impl DesignStore {
    /// Exact pieces replaced in one screen, in order, over a version that was read: one revision.
    ///
    /// # Errors
    /// Those of a patch and of a write; `edit_rejected` for what a design may not hold.
    pub async fn edit_source(
        &self,
        design: Uuid,
        expected_version: i32,
        changes: &[crate::design::Patch],
        author: &Author,
    ) -> Result<Written, DesignError> {
        let Some(path) = changes.first().map(|change| change.path.as_str()) else {
            return Err(rejected("say what to change"));
        };
        limits::assert_path(path)?;
        let mut writing = self.writing(design).await?;
        let current = writing.current(path, Some(expected_version)).await?;
        let mut content = current.content.clone();
        for change in changes {
            content = patched(&content, change)?;
        }
        limits::assert_content(&content)?;
        assert_nothing_new_is_wrong(&mut writing, path, &current.content, &content).await?;
        let (file, revision) = writing.save(path, &content, author).await?;
        self.keep(writing).await?;
        Ok(Written { file, revision })
    }

    /// Operations over one screen, all of them or none, as one revision.
    ///
    /// # Errors
    /// `edit_rejected` for an operation that cannot be done, and those of a write.
    pub async fn edit_screen(
        &self,
        design: Uuid,
        path: &str,
        expected_version: i32,
        operations: &[Patch],
        author: &Author,
    ) -> Result<Written, DesignError> {
        let mut writing = self.writing(design).await?;
        let current = writing.current(path, Some(expected_version)).await?;
        let units = current.content.encode_utf16().count();
        if units.saturating_mul(operations.len()) > MAX_EDIT_WORK {
            return Err(rejected(
                "too many operations at once for a screen of this size",
            ));
        }
        let mut content = current.content.clone();
        for operation in operations {
            content = apply_patch(&content, operation).map_err(rejected)?;
        }
        assert_nothing_new_is_wrong(&mut writing, path, &current.content, &content).await?;
        let (file, revision) = writing.save(path, &content, author).await?;
        self.keep(writing).await?;
        Ok(Written { file, revision })
    }

    /// Moves, duplicates or deletes one slide of a deck, as one revision.
    ///
    /// # Errors
    /// `edit_rejected` for what is not a deck or an operation that cannot be done, and those of a write.
    pub async fn edit_slides(
        &self,
        design: Uuid,
        expected_revision: i32,
        operation: &Operation,
        author: &Author,
    ) -> Result<(i32, EditedSlide), DesignError> {
        let mut writing = self.writing(design).await?;
        writing.assert_revision(Some(expected_revision))?;
        let kind: String =
            sqlx::query_scalar("SELECT kind::text FROM design_projects WHERE id = $1")
                .bind(design)
                .fetch_one(&mut *writing.tx)
                .await?;
        if kind != "deck" {
            return Err(rejected("only a deck has slides"));
        }
        let Some(current) = writing.file("index.html").await? else {
            return Err(DesignError::new(
                Code::FileNotFound,
                "no file at index.html",
            ));
        };
        let change = apply_operation(&current.content, operation).map_err(rejected)?;
        let slide = EditedSlide {
            id: change.slide.id,
            number: change.number,
            title: change.slide.title,
        };
        if change.source == current.content {
            return Ok((writing.design.revision, slide));
        }
        let (_, revision) = writing.save("index.html", &change.source, author).await?;
        self.keep(writing).await?;
        Ok((revision, slide))
    }
}
