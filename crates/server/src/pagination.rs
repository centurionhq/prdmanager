//! Keyset pagination with the cursors of Node (`packages/db/src/pagination.ts` and
//! `packages/server/src/api/keyset-page-query.ts`): a cursor made by either server works on the other.

use base64::{
    alphabet::URL_SAFE,
    engine::GeneralPurposeConfig,
    engine::{general_purpose::URL_SAFE_NO_PAD, DecodePaddingMode, GeneralPurpose},
    Engine,
};
use chrono::{DateTime, SecondsFormat, Utc};
use serde::{Deserialize, Serialize};

use crate::{error::ApiError, query::Query};

/// The largest `limit` of a keyset page.
pub const MAX_PAGE_LIMIT: i64 = 200;

/// Node's decoder does not care about padding or about the unused bits of the last character.
const LENIENT: GeneralPurpose = GeneralPurpose::new(
    &URL_SAFE,
    GeneralPurposeConfig::new()
        .with_decode_padding_mode(DecodePaddingMode::Indifferent)
        .with_decode_allow_trailing_bits(true),
);

/// The 400 of a cursor that cannot be used. Node also gives it when the query of a keyset page fails.
#[must_use]
pub fn invalid_cursor() -> ApiError {
    ApiError::validation("invalid cursor")
}

/// Where a page ended: the last row's timestamp and tie-breaking id.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Cursor {
    pub timestamp: DateTime<Utc>,
    pub id: String,
}

#[derive(Serialize, Deserialize)]
struct Encoded {
    timestamp: String,
    id: String,
}

impl Cursor {
    /// The text a client sends back. Milliseconds, like a JavaScript date.
    #[must_use]
    pub fn encode(&self) -> String {
        let encoded = Encoded {
            timestamp: self.timestamp.to_rfc3339_opts(SecondsFormat::Millis, true),
            id: self.id.clone(),
        };
        URL_SAFE_NO_PAD.encode(serde_json::to_vec(&encoded).unwrap_or_default())
    }

    /// # Errors
    /// [`invalid_cursor`].
    pub fn decode(cursor: &str) -> Result<Self, ApiError> {
        let bytes = LENIENT.decode(cursor).map_err(|_| invalid_cursor())?;
        let encoded: Encoded = serde_json::from_slice(&bytes).map_err(|_| invalid_cursor())?;
        let timestamp = DateTime::parse_from_rfc3339(&encoded.timestamp)
            .map_err(|_| invalid_cursor())?
            .to_utc();
        Ok(Self {
            timestamp,
            id: encoded.id,
        })
    }
}

/// The `cursor` and `limit` of a request. Each route has its own default limit.
#[derive(Debug, Clone)]
pub struct PageRequest {
    pub cursor: Option<Cursor>,
    pub limit: Option<i64>,
}

impl PageRequest {
    /// Read the other parameters of the route first: Node refuses the query before the cursor.
    ///
    /// # Errors
    /// `invalid query` for a bad `limit` or a repeated parameter, [`invalid_cursor`] for a bad cursor.
    pub fn read(query: &Query) -> Result<Self, ApiError> {
        let limit = query.int("limit", 1, MAX_PAGE_LIMIT)?;
        let cursor = query
            .text("cursor")?
            .filter(|cursor| !cursor.is_empty())
            .map(Cursor::decode)
            .transpose()?;
        Ok(Self { cursor, limit })
    }
}

/// Splits rows fetched with `limit + 1` into the page and its `nextCursor`.
pub fn paginate<T>(
    mut rows: Vec<T>,
    limit: usize,
    key: impl FnOnce(&T) -> Cursor,
) -> (Vec<T>, Option<String>) {
    let more = rows.len() > limit;
    rows.truncate(limit);
    let next = rows.last().filter(|_| more).map(|row| key(row).encode());
    (rows, next)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Made by `encodeCursor` of `packages/db`.
    const FROM_NODE: &str =
        "eyJ0aW1lc3RhbXAiOiIyMDI2LTAxLTAyVDAzOjA0OjA1LjAwNloiLCJpZCI6IsOxLTEifQ";

    #[test]
    fn cursors_are_those_of_node_and_bad_requests_are_refused_like_there() {
        let cursor = Cursor::decode(FROM_NODE).unwrap();
        assert_eq!(cursor.id, "ñ-1");
        assert_eq!(cursor.encode(), FROM_NODE);
        let (page, next) = paginate(vec![1, 2, 3], 2, |_| cursor.clone());
        assert_eq!((page, next.as_deref()), (vec![1, 2], Some(FROM_NODE)));
        assert_eq!(paginate(vec![1, 2], 2, |_| cursor.clone()).1, None);

        let read = |query: &str| PageRequest::read(&Query::parse(query));
        assert!(read("cursor=").unwrap().cursor.is_none());
        for (query, message) in [
            ("limit=0&cursor=zz", "invalid query"),
            ("limit=201", "invalid query"),
            ("cursor=zz", "invalid cursor"),
            ("cursor=e30", "invalid cursor"),
        ] {
            let error = format!("{:?}", read(query).unwrap_err());
            assert!(error.contains(message), "{query}: {error}");
        }
    }
}
