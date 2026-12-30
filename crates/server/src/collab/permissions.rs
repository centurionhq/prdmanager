//! Who may open which document (`document-name.ts`, `authorize-document.ts`).

use std::{future::Future, str::FromStr};

use uuid::Uuid;

use crate::error::ApiError;

/// `<project uuid>:<document uuid>`, the name a client asks for.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub struct DocumentName {
    pub project: Uuid,
    pub document: Uuid,
}

impl FromStr for DocumentName {
    type Err = ();

    fn from_str(name: &str) -> Result<Self, Self::Err> {
        // Only the hyphenated form: `parse_str` takes others too.
        let uuid = |text: &str| {
            (text.len() == 36)
                .then(|| Uuid::try_parse(text).ok())
                .flatten()
                .ok_or(())
        };
        let (project, document) = name.split_once(':').ok_or(())?;
        Ok(Self {
            project: uuid(project)?,
            document: uuid(document)?,
        })
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Access {
    ReadWrite,
    ReadOnly,
}

/// A document someone was let into.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Grant {
    pub org_id: String,
    pub name: DocumentName,
    pub access: Access,
}

pub trait Permissions: Send + Sync + 'static {
    /// `None` when the user may not see the document, or it does not exist: the two look alike.
    fn grant(
        &self,
        user_id: &str,
        name: DocumentName,
    ) -> impl Future<Output = Result<Option<Grant>, ApiError>> + Send;
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_document_name_is_two_hyphenated_uuids() {
        let uuid = "00000000-0000-4000-8000-000000000001";
        assert!(format!("{uuid}:{uuid}").parse::<DocumentName>().is_ok());
        let simple = uuid.replace('-', "");
        for bad in [
            "",
            uuid,
            "a:b",
            &format!("{uuid}:{uuid}:{uuid}"),
            &format!("{uuid}:{simple}"),
        ] {
            assert!(bad.parse::<DocumentName>().is_err(), "{bad}");
        }
    }
}
