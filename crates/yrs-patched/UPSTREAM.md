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

- **Items linked across lists** (`block.rs`, `integrate_item`). The `parent_sub` of an item was overwritten
  with that of its right neighbour, taken from its right origin, which may point into another list (Yjs does
  not do this). A block split on integration can also name one parent and an origin in another. Either way
  items of two lists were linked, and a later squash freed a block that a map entry still pointed to
  (use-after-free); lengths went wrong too. `parent_sub` is no longer overwritten, and an item whose left
  neighbour is from another list is discarded. `integrity.rs` adds `check_integrity`.
- **Repeated or wrapping clocks** (`update.rs`, `block_store.rs`, `id_set.rs`). A client listed twice in an
  update overwrote integrated blocks that were still linked (use-after-free); clocks past `u32::MAX` wrapped
  in release. Both are rejected on decode, and integration only writes over holes.
- **Unbounded `Any` depth** (`any.rs`). Decoding recursed once per level of the input and could overflow the
  stack, which aborts the process. Past 128 levels it is now an error.
- **Recursion over nested types** (`transaction.rs`, `block.rs`). Deleting or collecting a type went one
  stack level down per type inside it. Both now use a work list.
- **Backport** of upstream `463a71f` and `7891c79` (after 0.28.2): updates delivered out of order could stay
  pending forever and never be applied.
- **Declared counts** (`update.rs`, `any.rs`, `block.rs`, `state_vector.rs`, `awareness.rs`). A few bytes
  declaring billions of entries reserved them up front; the reservation is now capped and grows as read.
- **Client ids over 53 bits** (`block.rs`). A debug assertion on a value read from the wire; removed.
- **JSON content** (`block.rs`). Decoded one string more than encoded, so encoding a state with such a block
  pending panicked.
- **Clocks past 2^31** (`update.rs`, `varint.rs`). The offset of a block was computed in `i32`: the hole
  before it was skipped and later searches underflowed. A debug-only shift overflow in the signed varint
  reader now wraps as in release.
- **Live older values in a map** (`transaction.rs`). A map item longer than one (only a hostile update
  makes it) is split leaving an older value alive; collecting the type around the map then freed blocks it
  still pointed to. Deleting a type now deletes those too. Needs garbage collection and nested types.

## Pruebas

La copia queda fuera del workspace. El pre-commit la prueba cuando cambia algo suyo (WO-1348); a mano:

```bash
cargo test --manifest-path crates/yrs-patched/Cargo.toml --features weak --target-dir target/yrs-patched \
  --lib -- --skip edit_trace --skip data_set
```

Las saltadas leen ficheros de datos de upstream que la copia no incluye.
