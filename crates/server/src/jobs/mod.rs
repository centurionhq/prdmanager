//! Background jobs (SDD-141, ADR-012 D7): a row of the queue Node also writes, run by the single owner
//! of its lane.

mod lanes;
mod queue;
mod runner;

pub use lanes::{rust_lanes, Lane, LaneOwner, RUST_LANES_VAR};
pub use queue::{
    claim, queue_position, Claim, Job, JobKind, JobsError, Limit, NewJob, Queue, Status,
};
pub use runner::{Abort, Handler, JobContext, JobError, Runner, RunnerOptions};
