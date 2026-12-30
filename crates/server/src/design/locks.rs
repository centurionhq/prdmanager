//! Who locks and unlocks (`locks.ts`): only a person's routes use this, nothing the agent is given.

use uuid::Uuid;

use super::{
    error::{DesignError, DesignErrorCode as Code},
    limits, rows, DesignStore, Lock,
};

impl DesignStore {
    /// An element already locked keeps its first author.
    ///
    /// # Errors
    /// `file_not_found` without that element, `edit_rejected` with too many locks.
    pub async fn lock(
        &self,
        design: Uuid,
        path: &str,
        element_id: &str,
        user: &str,
    ) -> Result<(), DesignError> {
        let mut writing = self.writing(design).await?;
        let file = writing.file(path).await?;
        if !file.is_some_and(|file| {
            self.screens
                .element_ids(&file.content)
                .iter()
                .any(|id| id == element_id)
        }) {
            let message = format!("no element \"{element_id}\" in {path}");
            return Err(DesignError::new(Code::FileNotFound, message));
        }
        let locks = rows::list_locks(&mut writing.tx, design).await?;
        if locks
            .iter()
            .any(|lock| lock.path == path && lock.element_id == element_id)
        {
            return Ok(());
        }
        if locks.len() >= limits::MAX_LOCKS {
            let message = format!("a design holds at most {} locks", limits::MAX_LOCKS);
            return Err(DesignError::new(Code::EditRejected, message));
        }
        sqlx::query(
            "INSERT INTO design_element_locks (org_id, design_id, path, element_id, locked_by) \
             VALUES ($1, $2, $3, $4, $5) ON CONFLICT DO NOTHING",
        )
        .bind(&writing.design.org_id)
        .bind(design)
        .bind(path)
        .bind(element_id)
        .bind(user)
        .execute(&mut *writing.tx)
        .await?;
        writing.tx.commit().await?;
        Ok(())
    }

    /// # Errors
    /// `file_not_found` when it was not locked.
    pub async fn unlock(
        &self,
        design: Uuid,
        path: &str,
        element_id: &str,
    ) -> Result<(), DesignError> {
        let mut writing = self.writing(design).await?;
        let removed = sqlx::query(
            "DELETE FROM design_element_locks WHERE design_id = $1 AND path = $2 AND element_id = $3",
        )
        .bind(design)
        .bind(path)
        .bind(element_id)
        .execute(&mut *writing.tx)
        .await?;
        if removed.rows_affected() == 0 {
            let message = format!("\"{element_id}\" is not locked in {path}");
            return Err(DesignError::new(Code::FileNotFound, message));
        }
        writing.tx.commit().await?;
        Ok(())
    }

    /// # Errors
    /// If the database fails.
    pub async fn list_locks(&self, design: Uuid) -> Result<Vec<Lock>, DesignError> {
        let mut tx = self.tenant().await?;
        Ok(rows::list_locks(&mut tx, design).await?)
    }
}
