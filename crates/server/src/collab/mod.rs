//! The collaborative document served by the gateway (SDD-179, PRD-050).
//!
//! Nothing here is mounted by [`crate::app`]: `/collab` is still Node's (NO-GO, see
//! `docs/model/collab-go-no-go.md`). Three interfaces keep the pieces apart: [`permissions`] says who
//! may open a document, [`actor`] is the live copy of one, [`store`] is what it reads and writes.

pub mod actor;
pub mod permissions;
pub mod store;
