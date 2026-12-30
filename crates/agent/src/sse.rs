//! The SSE decoding of the `openai` SDK: lines end in `\n`, `\r` or `\r\n`, and a blank one closes an event.

use std::collections::VecDeque;

pub(crate) struct Frame {
    pub(crate) name: Option<String>,
    pub(crate) data: String,
}

#[derive(Default)]
pub(crate) struct Decoder {
    line: Vec<u8>,
    after_cr: bool,
    event: Option<String>,
    data: Vec<String>,
}

impl Decoder {
    pub(crate) fn push(&mut self, bytes: &[u8], out: &mut VecDeque<Frame>) {
        for &byte in bytes {
            if std::mem::take(&mut self.after_cr) && byte == b'\n' {
                continue;
            }
            if byte == b'\n' || byte == b'\r' {
                self.after_cr = byte == b'\r';
                out.extend(self.end_line());
            } else {
                self.line.push(byte);
            }
        }
    }

    fn end_line(&mut self) -> Option<Frame> {
        let line = std::mem::take(&mut self.line);
        if line.is_empty() {
            if self.event.is_none() && self.data.is_empty() {
                return None;
            }
            return Some(Frame {
                name: self.event.take(),
                data: std::mem::take(&mut self.data).join("\n"),
            });
        }
        let line = String::from_utf8_lossy(&line);
        let (field, value) = line.split_once(':').unwrap_or((&line, ""));
        let value = value.strip_prefix(' ').unwrap_or(value);
        match field {
            "data" => self.data.push(value.into()),
            "event" => self.event = Some(value.into()),
            // Comments (`: keep-alive`) have an empty field name.
            _ => {}
        }
        None
    }
}
