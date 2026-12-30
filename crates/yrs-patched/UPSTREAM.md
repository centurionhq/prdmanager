# `yrs` with our fixes

Copy of the `yrs/` directory of <https://github.com/y-crdt/y-crdt>, tag `v0.28.2`, commit
`1c77e8b456828535ed7e71284cd43a14c5d9c237` (the sources are identical to the crate on crates.io). MIT, see
`LICENSE`. The workspace uses it through `[patch.crates-io]`.

The first commit of this directory is the untouched copy; every change after it is one commit with its
regression test. Nothing has been reported or sent upstream.

Run its tests with `cargo test --manifest-path crates/yrs-patched/Cargo.toml --features weak`.
Seven of them (`edit_trace_*`, `*_data_set`) need data files from the upstream repository that are not
copied here, and fail.

## Changes

- **Neighbours from another list** (`block.rs`, `integrate_item`). The origins of an item could point into
  other lists than its own; it was linked to them anyway. A later squash then freed a block that a map entry
  still pointed to (use-after-free), and lengths and cycles went wrong. Such an item is now discarded. The
  `parent_sub` of an item is no longer overwritten with a neighbour's. `integrity.rs` adds
  `check_integrity`, used by the tests.
