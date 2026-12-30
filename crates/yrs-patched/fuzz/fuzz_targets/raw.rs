//! Any bytes as updates, each after its length in two bytes (little endian). Seed it with real updates of
//! Yjs, so that the mutations start from valid ones.
#![no_main]

use libfuzzer_sys::fuzz_target;
use yrs::updates::decoder::Decode;
use yrs::{ClientID, Doc, OffsetKind, Options, ReadTxn, StateVector, Transact, Update};

fuzz_target!(|data: &[u8]| {
    let Some((&flags, mut rest)) = data.split_first() else {
        return;
    };
    let mut options = Options::with_client_id(ClientID::new(99));
    options.offset_kind = OffsetKind::Utf16;
    options.skip_gc = flags & 1 == 0;
    let doc = Doc::with_options(options);
    doc.get_or_insert_map("fm");
    doc.get_or_insert_text("body");
    while let [low, high, tail @ ..] = rest {
        let len = usize::from(u16::from_le_bytes([*low, *high])).min(tail.len());
        let (bytes, next) = tail.split_at(len);
        rest = next;
        let Ok(update) = Update::decode_v1(bytes) else {
            continue;
        };
        if doc.transact_mut().apply_update(update).is_err() {
            return;
        }
        let txn = doc.transact_mut();
        txn.check_integrity().unwrap_or_else(|e| panic!("{e}"));
        let _ = txn.encode_state_as_update_v1(&StateVector::default());
    }
});
