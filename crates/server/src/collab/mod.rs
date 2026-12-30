//! The collaborative document in Rust (SDD-179, PRD-050), served by its own process, `prdm-collab`.
//!
//! Nothing here is mounted by [`crate::app`]: `yrs` runs apart from the gateway, which only tunnels
//! `/collab` to it when told to (see `docs/model/collab-go-no-go.md`). [`permissions`] says who may open
//! a document, [`socket`] serves the websocket, [`room`] is the live copy of one document behind the
//! interface of [`actor`], and [`store`] is what it reads and writes. [`internal`] is what the Node
//! server and the gateway ask of it, [`live`] the gateway's side of that, and [`revocations`] what closes
//! the sockets of a user who lost access.

pub mod actor;
pub mod config;
mod draft_edit;
pub mod guard;
pub mod internal;
pub mod limits;
pub mod live;
pub mod operations;
pub mod outbox;
pub mod permissions;
pub mod protocol;
pub mod revocations;
pub mod room;
pub mod socket;
pub mod store;
mod validation;
pub mod ydoc;
