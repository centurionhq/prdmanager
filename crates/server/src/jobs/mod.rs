//! Background jobs (SDD-141, ADR-012 D7): a row of the queue Node also writes, run by the single owner
//! of its lane.

mod background;
mod lanes;
mod queue;
mod runner;

pub(crate) use background::spawn_background;
pub use background::stop_background;
pub use lanes::{rust_lanes, Lane, LaneOwner, RUST_LANES_VAR};
pub(crate) use queue::append_event_in;
pub use queue::{
    claim, queue_position, Claim, Job, JobKind, JobsError, Limit, NewJob, Queue, Status,
};
pub use runner::{Abort, Handler, JobContext, JobError, Runner, RunnerOptions};
