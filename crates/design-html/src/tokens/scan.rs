//! Every declaration of a piece of CSS, read in one pass with no backtracking. Bytes past ASCII are name
//! characters, so every offset handed out is a character boundary.

fn is_name(byte: u8) -> bool {
    byte.is_ascii_alphanumeric() || byte == b'_' || byte == b'-' || byte >= 0x80
}

fn is_space(byte: u8) -> bool {
    matches!(byte, b' ' | b'\t' | b'\n' | b'\r' | 0x0c)
}

/// Where a declaration's value is, without the space, comments and `!important` around it.
pub(super) struct Declaration<'c> {
    pub name: &'c str,
    pub start: usize,
    pub end: usize,
}

struct Run {
    /// The `;`, `{` or `}` that ended it, or the length of the source.
    end: usize,
    start: usize,
    stop: usize,
    /// A string, comment or bracket that never closes: what is written after it would be swallowed.
    open: bool,
}

fn past_name(css: &[u8], from: usize) -> usize {
    let mut at = from;
    while at < css.len() {
        if css[at] == b'\\' {
            at += 2;
        } else if is_name(css[at]) {
            at += 1;
        } else {
            break;
        }
    }
    at.min(css.len())
}

/// Past the comment that opens at `from`, and whether it never closes.
fn past_comment(css: &[u8], from: usize) -> (usize, bool) {
    css[from + 2..]
        .windows(2)
        .position(|w| w == b"*/")
        .map_or((css.len(), true), |close| (from + 2 + close + 2, false))
}

/// Past the space, comments and HTML comment marks at `from`.
fn past_blank(css: &[u8], from: usize) -> usize {
    let mut at = from;
    loop {
        if at < css.len() && is_space(css[at]) {
            at += 1;
        } else if css[at.min(css.len())..].starts_with(b"/*") {
            at = past_comment(css, at).0;
        } else if css[at.min(css.len())..].starts_with(b"<!--") {
            at += 4;
        } else if css[at.min(css.len())..].starts_with(b"-->") {
            at += 3;
        } else {
            return at;
        }
    }
}

/// Past the string that opens at `from`; `None` if the file ends inside it. A newline ends a broken one.
fn past_string(css: &[u8], from: usize) -> Option<usize> {
    let quote = css[from];
    let mut at = from + 1;
    while at < css.len() {
        if css[at] == b'\\' {
            at += if css[at + 1..].starts_with(b"\r\n") {
                2
            } else {
                1
            };
        } else if css[at] == quote {
            return Some(at + 1);
        } else if matches!(css[at], b'\n' | b'\r' | 0x0c) {
            return Some(at);
        }
        at += 1;
    }
    None
}

/// An unquoted `url(...)` is a single token, whatever it holds; `None` if the file ends inside it.
fn past_url(css: &[u8], from: usize) -> Option<usize> {
    let mut at = from;
    while at < css.len() {
        if css[at] == b'\\' {
            at += 1;
        } else if css[at] == b')' {
            return Some(at + 1);
        }
        at += 1;
    }
    None
}

/// Where the value would end if what follows the last `!` is `important`.
struct Bang<'c> {
    at: usize,
    stop: Option<usize>,
    words: Vec<&'c [u8]>,
}

struct Reader<'c> {
    at: usize,
    start: Option<usize>,
    stop: Option<usize>,
    bang: Option<Bang<'c>>,
}

impl<'c> Reader<'c> {
    fn token(&mut self, to: usize, word: &'c [u8]) {
        self.start.get_or_insert(self.at);
        self.stop = Some(to);
        if let Some(bang) = &mut self.bang {
            bang.words.push(word);
        }
        self.at = to;
    }
}

/// Reads from `from` to what ends a declaration or a rule's prelude. A custom property's value may hold `{}`
/// blocks; anywhere else a `{` opens the rule's block.
fn read_run(css: &[u8], from: usize, custom: bool) -> Run {
    let mut closers = Vec::new();
    let mut open = false;
    let mut read = Reader {
        at: from,
        start: None,
        stop: None,
        bang: None,
    };
    while read.at < css.len() {
        let at = read.at;
        let byte = css[at];
        if is_space(byte) {
            read.at += 1;
        } else if css[at..].starts_with(b"/*") {
            let (to, unclosed) = past_comment(css, at);
            open |= unclosed;
            read.at = to;
        } else if byte == b'"' || byte == b'\'' {
            let to = past_string(css, at);
            open |= to.is_none();
            read.token(to.unwrap_or(css.len()), b"");
        } else if byte == b'\\' || is_name(byte) {
            let mut to = past_name(css, at);
            let word = &css[at..to];
            if css.get(to) == Some(&b'(') && word.eq_ignore_ascii_case(b"url") {
                let mut inside = to + 1;
                while inside < css.len() && is_space(css[inside]) {
                    inside += 1;
                }
                if !matches!(css.get(inside), Some(b'"' | b'\'')) {
                    let end = past_url(css, inside);
                    open |= end.is_none();
                    to = end.unwrap_or(css.len());
                }
            }
            read.token(to, word);
        } else if closers.is_empty() && (byte == b';' || byte == b'}' || (byte == b'{' && !custom))
        {
            break;
        } else {
            match byte {
                b'(' => closers.push(b')'),
                b'[' => closers.push(b']'),
                b'{' => closers.push(b'}'),
                _ if closers.last() == Some(&byte) => {
                    closers.pop();
                }
                _ => {}
            }
            if byte == b'!' && closers.is_empty() {
                let before = read.stop;
                read.token(at + 1, b"");
                read.bang = Some(Bang {
                    at,
                    stop: before,
                    words: Vec::new(),
                });
            } else {
                read.token(at + 1, b"");
            }
        }
    }
    let (mut start, mut stop) = (read.start, read.stop);
    if let Some(bang) = &read.bang {
        if matches!(bang.words[..], [word] if word.eq_ignore_ascii_case(b"important")) {
            // With no value before it, a new one goes right before the `!`.
            if bang.stop.is_none() {
                start = Some(bang.at);
            }
            stop = Some(bang.stop.unwrap_or(bang.at));
        }
    }
    let (start, stop) = match (start, stop) {
        (Some(start), Some(stop)) if stop >= start => (start, stop),
        _ => (read.at, read.at),
    };
    Run {
        end: read.at,
        start,
        stop,
        open: open || !closers.is_empty(),
    }
}

/// Every declaration of a stylesheet. `depth` 1 reads the inside of a block, as a `style` attribute is.
pub(super) fn declarations(css: &str, depth: usize) -> Vec<Declaration<'_>> {
    let bytes = css.as_bytes();
    let mut found = Vec::new();
    let mut at = 0;
    let mut blocks = depth;
    loop {
        at = past_blank(bytes, at);
        if at >= bytes.len() {
            return found;
        }
        let byte = bytes[at];
        if matches!(byte, b';' | b'{' | b'}') {
            blocks = match byte {
                b'{' => blocks + 1,
                b'}' => depth.max(blocks.saturating_sub(1)),
                _ => blocks,
            };
            at += 1;
            continue;
        }
        let name_end = past_name(bytes, at);
        let colon = past_blank(bytes, name_end);
        let is_declaration = blocks > 0 && name_end > at && bytes.get(colon) == Some(&b':');
        let name = css.get(at..name_end).unwrap_or("");
        let custom = is_declaration && name.starts_with("--");
        let run = read_run(bytes, if is_declaration { colon + 1 } else { at }, custom);
        let ends_with = bytes.get(run.end);
        if ends_with == Some(&b'{') {
            blocks += 1;
        } else if is_declaration && !run.open {
            found.push(Declaration {
                name,
                start: run.start,
                end: run.stop,
            });
        }
        at = if matches!(ends_with, Some(b'{' | b';')) {
            run.end + 1
        } else {
            run.end
        };
    }
}
