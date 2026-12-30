//! Restore, undo and redo.

use std::collections::HashSet;

use super::{
    error::{DesignError, DesignErrorCode as Code},
    rows::{self, NewRevision, Revision},
    write::Writing,
};

#[derive(Debug, Clone, Copy)]
pub(super) enum Direction {
    Undo,
    Redo,
}

/// A revision made by undo or redo stands for the one it put back, so the walk never goes over its
/// own steps.
fn state_of(revision: &Revision) -> i32 {
    revision.restored_from.unwrap_or(revision.number)
}

/// Leaves the design with the files that revision had.
pub(super) async fn put_back(
    writing: &mut Writing<'_>,
    target: &Revision,
    by: &str,
) -> Result<(), DesignError> {
    let design = writing.design.id;
    let mut changed = Vec::new();
    for file in target.files.iter() {
        let content = rows::read_version(&mut writing.tx, design, &file.path, file.version)
            .await?
            .ok_or(sqlx::Error::RowNotFound)?;
        if writing.file(&file.path).await?.map(|now| now.content) != Some(content.clone()) {
            changed.push((file.path.clone(), content));
        }
    }
    writing
        .assert_history_fits(changed.iter().map(|(_, content)| content.len()).sum())
        .await?;
    let kept: HashSet<&str> = target.files.iter().map(|file| file.path.as_str()).collect();
    for file in rows::list_files(&mut writing.tx, design).await? {
        if !kept.contains(file.path.as_str()) {
            rows::delete_file(&mut writing.tx, design, &file.path).await?;
        }
    }
    for (path, content) in changed {
        writing.put(&path, &content, by).await?;
    }
    Ok(())
}

pub(super) async fn step(
    writing: &mut Writing<'_>,
    direction: Direction,
    by: &str,
) -> Result<i32, DesignError> {
    let design = writing.design.id;
    let (name, nothing) = match direction {
        Direction::Undo => ("undo", Code::NothingToUndo),
        Direction::Redo => ("redo", Code::NothingToRedo),
    };
    let current = rows::find_revision(&mut writing.tx, design, writing.design.revision).await?;
    let wanted = current.as_ref().and_then(|current| match direction {
        Direction::Undo => Some(state_of(current) - 1).filter(|number| *number >= 1),
        Direction::Redo => current.redo_to,
    });
    let target = match wanted {
        Some(number) => rows::find_revision(&mut writing.tx, design, number).await?,
        None => None,
    };
    let (Some(current), Some(target)) = (current, target) else {
        let message = format!("there is nothing to {name}");
        return Err(DesignError::new(nothing, message));
    };
    put_back(writing, &target, by).await?;
    let summary = format!("{name} to revision {}", state_of(&target));
    Ok(writing
        .record(NewRevision {
            origin: "restore",
            summary: &summary,
            created_by: by,
            restored_from: Some(state_of(&target)),
            redo_to: match direction {
                Direction::Undo => Some(current.number),
                Direction::Redo => target.redo_to,
            },
            history_step: Some(name),
        })
        .await?)
}
