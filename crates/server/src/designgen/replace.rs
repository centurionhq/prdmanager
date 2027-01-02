//! Writing a screen anew (PRD-057): the reviewer may ask for a screen to be reworked, and the designer
//! creates it again. That is allowed in a correction, over a screen this job wrote and nobody else changed
//! since; element locks are kept by the store as in any write.

use prdm_agent::ToolError;

use super::{
    data,
    tools::{enough, failed, refused, JobTools, MAX_PASS_PATCHES},
};

impl JobTools {
    /// For a file that is to be created: the version it replaces when there is one already and this job
    /// may write it anew.
    pub(super) async fn replaced(&self, path: &str) -> Result<Option<i32>, ToolError> {
        let found = self.store.read_file(self.design, path).await;
        if found.map_err(|error| self.store_error(error))?.is_none() {
            return Ok(None);
        }
        if self.memory().correcting {
            let own = data::own_version(&self.pool, &self.org, self.design, self.job, path);
            if let Some(version) = own.await.map_err(failed)? {
                if let Some(pass) = &mut self.memory().pass {
                    pass.patches += 1;
                    if pass.patches > MAX_PASS_PATCHES {
                        return Err(enough("patch_limit"));
                    }
                }
                return Ok(Some(version));
            }
        }
        self.memory().unapplied.insert(path.to_owned());
        Err(refused(
            "file_exists",
            format!("{path} already exists and cannot be created again. Change it with patch_design_file; read it with read_design_file if you need its text"),
        ))
    }
}
