//! The document rules of `@prdm/core`, ported (SDD-178): frontmatter, required sections, forbidden
//! fields, validation and templates. Pure: no database and no clock.

pub mod closure;
pub mod drift;
pub mod drift_doc;
pub mod drift_glob;
pub mod drift_summary;
pub mod metrics;
pub mod metrics_capacities;
pub mod triage;
