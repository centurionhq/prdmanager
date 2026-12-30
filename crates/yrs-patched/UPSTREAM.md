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
