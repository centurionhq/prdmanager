//! SDD-179, go/no-go: what can be checked of the bytes of a client before `yrs` sees them. It is not part
//! of the gateway.
//!
//! `yrs` 0.28.2 recurses without a limit when it decodes `Any` and when it deletes nested shared types: a
//! small message overflows the stack and ends the process, which `catch_unwind` cannot stop. This walks the
//! whole v1 encoding first, without recursion, and only lets through what the document schema of
//! `@prdm/collab` produces: `Y.Map('fm')` with primitives and string arrays, and `Y.Text('body')`. So there
//! are no nested types, sub-documents, embeds or formats, and `Any` is at most [`MAX_DEPTH`] deep. It is
//! stricter than `yrs` (no leftover bytes, no oversized integers, no counts past the message), so the two
//! cannot read different structures out of the same bytes.
//!
//! **It does not make `yrs` safe to apply what passes.** Items whose origins point into another part of the
//! document corrupt its memory, and telling them apart takes the document, not the bytes. See
//! `docs/model/collab-go-no-go.md`.

use std::collections::HashSet;

use yrs::updates::decoder::Decode;
use yrs::{StateVector, Update};

/// Levels of arrays and maps, in `Any` and in the JSON of awareness. The schema needs one for `fm` and
/// three for a cursor.
pub const MAX_DEPTH: usize = 8;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Rejected {
    /// Not the v1 encoding, or a count, length or integer out of bounds.
    Malformed,
    /// Nested past [`MAX_DEPTH`].
    TooDeep,
    /// An item content the schema never produces, by its wire number.
    Content(u8),
    /// An item inside another item: a nested shared type.
    NestedParent,
}

type Checked<T = ()> = Result<T, Rejected>;

/// # Errors
/// When the bytes are not a v1 update of the document schema.
pub fn update(bytes: &[u8]) -> Checked<Update> {
    let mut wire = Wire(bytes);
    wire.blocks()?;
    wire.delete_set()?;
    wire.end()?;
    Update::decode_v1(bytes).map_err(|_| Rejected::Malformed)
}

/// # Errors
/// When the bytes are not a v1 state vector.
pub fn state_vector(bytes: &[u8]) -> Checked<StateVector> {
    let mut wire = Wire(bytes);
    for _ in 0..wire.count()? {
        wire.client()?;
        wire.u32()?;
    }
    wire.end()?;
    StateVector::decode_v1(bytes).map_err(|_| Rejected::Malformed)
}

/// # Errors
/// When the bytes are not an awareness update whose states are at most [`MAX_DEPTH`] deep.
pub fn awareness(bytes: &[u8]) -> Checked {
    let mut wire = Wire(bytes);
    for _ in 0..wire.count()? {
        wire.client()?;
        wire.u32()?;
        json_depth(wire.string()?)?;
    }
    wire.end()
}

/// Brackets outside strings. Whether it is JSON at all is for whoever parses it.
fn json_depth(json: &str) -> Checked {
    let (mut depth, mut quoted, mut escaped) = (0_usize, false, false);
    for byte in json.bytes() {
        if quoted {
            quoted = escaped || byte != b'"';
            escaped = !escaped && byte == b'\\';
            continue;
        }
        match byte {
            b'"' => quoted = true,
            b'[' | b'{' if depth == MAX_DEPTH => return Err(Rejected::TooDeep),
            b'[' | b'{' => depth += 1,
            b']' | b'}' => depth = depth.saturating_sub(1),
            _ => {}
        }
    }
    Ok(())
}

/// What is left to read.
struct Wire<'a>(&'a [u8]);

impl<'a> Wire<'a> {
    fn bytes(&mut self, len: usize) -> Checked<&'a [u8]> {
        let (head, tail) = self.0.split_at_checked(len).ok_or(Rejected::Malformed)?;
        self.0 = tail;
        Ok(head)
    }

    fn byte(&mut self) -> Checked<u8> {
        Ok(self.bytes(1)?[0])
    }

    /// An unsigned variable integer of at most `max_len` bytes.
    fn uint(&mut self, max_len: u32) -> Checked<u64> {
        let mut value = 0;
        for at in 0..max_len {
            let byte = self.byte()?;
            value |= u64::from(byte & 0x7f) << (7 * at);
            if byte < 0x80 {
                return Ok(value);
            }
        }
        Err(Rejected::Malformed)
    }

    fn u32(&mut self) -> Checked<u32> {
        u32::try_from(self.uint(5)?).map_err(|_| Rejected::Malformed)
    }

    /// A client id: 53 bits.
    fn client(&mut self) -> Checked<u64> {
        Some(self.uint(8)?)
            .filter(|id| *id < 1 << 53)
            .ok_or(Rejected::Malformed)
    }

    /// How many elements follow. Each takes at least a byte, so `yrs` never reserves for more.
    fn count(&mut self) -> Checked<u32> {
        let count = self.u32()?;
        if usize::try_from(count).is_ok_and(|n| n <= self.0.len()) {
            Ok(count)
        } else {
            Err(Rejected::Malformed)
        }
    }

    fn buffer(&mut self) -> Checked<&'a [u8]> {
        let len = self.u32()?;
        self.bytes(usize::try_from(len).map_err(|_| Rejected::Malformed)?)
    }

    fn string(&mut self) -> Checked<&'a str> {
        std::str::from_utf8(self.buffer()?).map_err(|_| Rejected::Malformed)
    }

    fn end(&self) -> Checked {
        if self.0.is_empty() {
            Ok(())
        } else {
            Err(Rejected::Malformed)
        }
    }

    fn blocks(&mut self) -> Checked {
        let mut seen = HashSet::new();
        for _ in 0..self.count()? {
            let blocks = self.count()?;
            if !seen.insert(self.client()?) {
                return Err(Rejected::Malformed);
            }
            let mut clock = self.u32()?;
            for _ in 0..blocks {
                clock = clock
                    .checked_add(self.block()?)
                    .ok_or(Rejected::Malformed)?;
            }
        }
        Ok(())
    }

    /// One block; returns the clocks it takes.
    fn block(&mut self) -> Checked<u32> {
        const GC: u8 = 0;
        const SKIP: u8 = 10;
        const ORIGINS: u8 = 0x80 | 0x40;
        const PARENT_SUB: u8 = 0x20;
        let info = self.byte()?;
        if info == GC || info == SKIP {
            return Some(self.u32()?)
                .filter(|len| *len > 0)
                .ok_or(Rejected::Malformed);
        }
        if info & 0x10 != 0 {
            return Err(Rejected::Malformed);
        }
        for flag in [0x80, 0x40] {
            if info & flag != 0 {
                self.client()?;
                self.u32()?;
            }
        }
        // Without an origin the item says where it is: a root, by name.
        if info & ORIGINS == 0 {
            if self.u32()? != 1 {
                return Err(Rejected::NestedParent);
            }
            self.string()?;
            if info & PARENT_SUB != 0 {
                self.string()?;
            }
        }
        self.content(info & 0x0f)
    }

    fn content(&mut self, kind: u8) -> Checked<u32> {
        match kind {
            // Deleted.
            1 => self.u32(),
            // String: its length in UTF-16 units.
            4 => u32::try_from(self.string()?.encode_utf16().count())
                .map_err(|_| Rejected::Malformed),
            // Any.
            8 => {
                let values = self.count()?;
                for _ in 0..values {
                    self.any()?;
                }
                Ok(values)
            }
            other => Err(Rejected::Content(other)),
        }
    }

    /// One `Any` value, with the open arrays and maps on a bounded list instead of the stack.
    fn any(&mut self) -> Checked {
        // Values still to read in each open container, and whether each has a key.
        let mut open: Vec<(u32, bool)> = Vec::with_capacity(MAX_DEPTH);
        loop {
            match self.byte()? {
                // Undefined, null, false, true.
                127 | 126 | 121 | 120 => {}
                // Integer: `yrs` shifts past 64 bits after ten bytes.
                125 => {
                    self.uint(10)?;
                }
                124 => {
                    self.bytes(4)?;
                }
                123 | 122 => {
                    self.bytes(8)?;
                }
                119 => {
                    self.string()?;
                }
                116 => {
                    self.buffer()?;
                }
                tag @ (117 | 118) => {
                    if open.len() == MAX_DEPTH {
                        return Err(Rejected::TooDeep);
                    }
                    let count = self.count()?;
                    open.push((count, tag == 118));
                }
                _ => return Err(Rejected::Malformed),
            }
            // Close what is complete, then move to the next value.
            loop {
                let Some((left, keyed)) = open.last_mut() else {
                    return Ok(());
                };
                if *left == 0 {
                    open.pop();
                    continue;
                }
                *left -= 1;
                if *keyed {
                    self.string()?;
                }
                break;
            }
        }
    }

    fn delete_set(&mut self) -> Checked {
        for _ in 0..self.count()? {
            self.client()?;
            for _ in 0..self.count()? {
                let (clock, len) = (self.u32()?, self.u32()?);
                clock.checked_add(len).ok_or(Rejected::Malformed)?;
            }
        }
        Ok(())
    }
}
