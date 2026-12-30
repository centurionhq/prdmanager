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
- **Repeated or wrapping clocks** (`update.rs`, `block_store.rs`, `id_set.rs`). A client listed twice in an
  update overwrote integrated blocks that were still linked (use-after-free); clocks past `u32::MAX` wrapped
  in release. Both are rejected on decode, and integration only writes over holes.
- **Unbounded `Any` depth** (`any.rs`). Decoding recursed once per level of the input and could overflow the
  stack, which aborts the process. Past 128 levels it is now an error.
- **Recursion over nested types** (`transaction.rs`, `block.rs`). Deleting or collecting a type went one
  stack level down per type inside it. Both now use a work list.
