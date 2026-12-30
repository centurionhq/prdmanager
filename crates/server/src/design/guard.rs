//! What a lock protects, checked on the design's locked row so that nothing gets in between
//! (`lock-guard.ts`).

use std::collections::BTreeMap;

use sqlx::PgConnection;
use uuid::Uuid;

use super::{error::Touched, rows, screens::Screens, DesignError};

/// The locked elements of each screen, and what the screen held before the write.
pub(crate) struct Held(BTreeMap<String, (Vec<String>, Option<String>)>);

async fn content(
    conn: &mut PgConnection,
    design: Uuid,
    path: &str,
) -> sqlx::Result<Option<String>> {
    Ok(rows::read_file(conn, design, path)
        .await?
        .map(|file| file.content))
}

impl Held {
    pub(crate) async fn read(conn: &mut PgConnection, design: Uuid) -> sqlx::Result<Self> {
        let mut held: BTreeMap<String, (Vec<String>, Option<String>)> = BTreeMap::new();
        for lock in rows::list_locks(conn, design).await? {
            held.entry(lock.path).or_default().0.push(lock.element_id);
        }
        for (path, (_, before)) in &mut held {
            *before = content(conn, design, path).await?;
        }
        Ok(Self(held))
    }

    /// Refuses the write if it changed or removed a locked element.
    pub(crate) async fn check(
        self,
        conn: &mut PgConnection,
        design: Uuid,
        screens: &dyn Screens,
    ) -> Result<(), DesignError> {
        let mut touched: Vec<(String, Touched)> = Vec::new();
        for (path, (ids, before)) in self.0 {
            let after = content(conn, design, &path).await?;
            let ids: Vec<&str> = ids.iter().map(String::as_str).collect();
            let changed = screens.changed(before.as_deref(), after.as_deref(), &ids);
            touched.extend(changed.into_iter().map(|element| (path.clone(), element)));
        }
        if touched.is_empty() {
            Ok(())
        } else {
            Err(DesignError::locked(&touched))
        }
    }

    /// Ids are handed out again when a screen is saved, so a second copy of a locked element could
    /// take its lock and leave the one on screen free.
    pub(crate) fn assert_not_repeated(
        &self,
        screens: &dyn Screens,
        path: &str,
        before: Option<&str>,
        written: &str,
    ) -> Result<(), DesignError> {
        let Some((ids, _)) = self.0.get(path) else {
            return Ok(());
        };
        let ids: Vec<&str> = ids.iter().map(String::as_str).collect();
        let repeated: Vec<_> = screens
            .repeated(before, written, &ids)
            .into_iter()
            .map(|element| (path.to_owned(), element))
            .collect();
        if repeated.is_empty() {
            Ok(())
        } else {
            Err(DesignError::locked(&repeated))
        }
    }
}
