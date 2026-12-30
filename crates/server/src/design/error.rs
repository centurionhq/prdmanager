//! Why a design or a design system was not written, with the codes of Node.

/// An element a write would have changed or removed.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Touched {
    pub id: String,
    pub tag: String,
}

impl Touched {
    #[must_use]
    pub fn new(id: &str, tag: &str) -> Self {
        Self {
            id: id.into(),
            tag: tag.into(),
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum DesignErrorCode {
    NotFound,
    InvalidPath,
    InvalidContent,
    FileExists,
    FileNotFound,
    VersionConflict,
    FileTooLarge,
    TooManyFiles,
    DesignTooLarge,
    TextNotFound,
    TextAmbiguous,
    RevisionNotFound,
    ElementLocked,
    EditRejected,
    NothingToUndo,
    NothingToRedo,
    /// Not a refusal: the database failed.
    Database,
}

#[derive(Debug)]
pub enum DesignError {
    Refused(DesignErrorCode, String),
    Database(sqlx::Error),
}

impl DesignError {
    #[must_use]
    pub fn new(code: DesignErrorCode, message: impl Into<String>) -> Self {
        Self::Refused(code, message.into())
    }

    #[must_use]
    pub fn code(&self) -> DesignErrorCode {
        match self {
            Self::Refused(code, _) => *code,
            Self::Database(_) => DesignErrorCode::Database,
        }
    }

    /// A write that would change or remove what a person locked, as `(path, element)`.
    pub(crate) fn locked(elements: &[(String, Touched)]) -> Self {
        const NAMED: usize = 5;
        let named: Vec<String> = elements
            .iter()
            .take(NAMED)
            .map(|(path, Touched { id, tag })| format!("<{tag}> \"{id}\" in {path}"))
            .collect();
        let rest = match elements.len().checked_sub(NAMED) {
            Some(more @ 1..) => format!(" and {more} more"),
            _ => String::new(),
        };
        let named = named.join(", ");
        Self::new(
            DesignErrorCode::ElementLocked,
            format!("locked by a person, so nothing was changed: {named}{rest}"),
        )
    }
}

impl std::fmt::Display for DesignError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Refused(_, message) => f.write_str(message),
            Self::Database(error) => error.fmt(f),
        }
    }
}

impl std::error::Error for DesignError {}

impl From<sqlx::Error> for DesignError {
    fn from(error: sqlx::Error) -> Self {
        Self::Database(error)
    }
}
