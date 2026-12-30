//! The document rules of `@prdm/core`, ported (SDD-178): frontmatter, required sections, forbidden
//! fields, validation and templates. Pure: no database and no clock.

pub mod closure;
pub mod drift;
pub mod drift_doc;
pub mod drift_glob;
pub mod drift_summary;
pub mod frontmatter;
pub mod frontmatter_document;
pub mod frontmatter_edit;
pub mod frontmatter_hash;
pub mod frontmatter_ids;
pub mod frontmatter_js;
pub mod frontmatter_render;
pub mod frontmatter_yaml;
pub mod lifecycle;
pub mod lifecycle_attribution;
pub mod lifecycle_capacities;
pub mod lifecycle_close;
pub mod lifecycle_station;
pub mod metrics;
pub mod metrics_capacities;
pub mod triage;
pub mod validate;
mod validate_data;
pub mod validate_forbidden;
pub mod validate_issue;
pub mod validate_lifecycle;
pub mod validate_schema;
pub mod validate_sections;
pub mod workorders;
pub mod workorders_slug;
