//! The permission matrix of `packages/contracts/src/permissions.ts`. The table is not copied here: it
//! is read from `permission-matrix.json`, which a TypeScript test keeps equal to the original.

use std::{collections::HashMap, sync::LazyLock};

const MATRIX_JSON: &str = include_str!("../../../packages/contracts/permission-matrix.json");

/// Anything unreadable leaves the table empty, which denies everything.
static MATRIX: LazyLock<HashMap<String, Vec<String>>> =
    LazyLock::new(|| serde_json::from_str(MATRIX_JSON).unwrap_or_default());

macro_rules! names {
    ($(#[$doc:meta])* $type:ident { $($variant:ident = $name:literal),+ $(,)? }) => {
        $(#[$doc])*
        #[derive(Debug, Clone, Copy, PartialEq, Eq)]
        pub enum $type {
            $($variant),+
        }

        impl $type {
            /// Every value.
            pub const ALL: &'static [Self] = &[$(Self::$variant),+];

            /// The name the Node server and the database use.
            #[must_use]
            pub fn as_str(self) -> &'static str {
                match self {
                    $(Self::$variant => $name),+
                }
            }

            /// `None` for any other text.
            #[must_use]
            pub fn parse(value: &str) -> Option<Self> {
                Self::ALL.iter().copied().find(|item| item.as_str() == value)
            }
        }
    };
}

names!(
    /// The effective role in a project.
    ProjectRole {
        Admin = "admin",
        Editor = "editor",
        Developer = "developer",
        Commenter = "commenter",
        Viewer = "viewer",
    }
);

names!(
    /// What a role may be allowed to do.
    Action {
        View = "view",
        Comment = "comment",
        SubmitFeedback = "submit_feedback",
        DeleteOthersComments = "delete_others_comments",
        EditDocument = "edit_document",
        RequestReview = "request_review",
        RestoreVersion = "restore_version",
        UseAgent = "use_agent",
        AcceptAgentProposal = "accept_agent_proposal",
        Publish = "publish",
        Archive = "archive",
        AcknowledgeDrift = "acknowledge_drift",
        CloseFeature = "close_feature",
        ForceCloseFeature = "force_close_feature",
        ClaimWorkOrder = "claim_work_order",
        CompleteWorkOrder = "complete_work_order",
        ArchiveWorkOrder = "archive_work_order",
        GenerateWorkOrders = "generate_work_orders",
        ReportCodePreview = "report_code_preview",
        ManageMembers = "manage_members",
        ManageProjectSettings = "manage_project_settings",
        ManageCiTokens = "manage_ci_tokens",
        Import = "import",
        SyncImpactsPaths = "sync_impacts_paths",
    }
);

/// Whether `role` may do `action`. Owners and admins of the organization are already
/// [`ProjectRole::Admin`] here.
#[must_use]
pub fn can(role: ProjectRole, action: Action) -> bool {
    MATRIX
        .get(action.as_str())
        .is_some_and(|roles| roles.iter().any(|name| name == role.as_str()))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn every_action_of_the_shared_matrix_is_known_and_granted_to_admins() {
        assert_eq!(MATRIX.len(), Action::ALL.len());
        for action in Action::ALL {
            assert!(can(ProjectRole::Admin, *action), "{}", action.as_str());
        }
        assert!(can(ProjectRole::Viewer, Action::View));
        assert!(!can(ProjectRole::Viewer, Action::Comment));
        assert!(!can(ProjectRole::Editor, Action::Publish));
    }
}
