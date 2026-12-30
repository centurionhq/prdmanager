//! Reads of the graph other than the full one (SDD-176 phase 2). Add routes to [`router`]; see [`crate::auth`] and [`crate::state`].

use axum::Router;

use crate::state::AppState;

pub(crate) fn router() -> Router<AppState> {
    Router::new()
}
