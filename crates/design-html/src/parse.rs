//! The one way a screen is parsed (WO-921): html5gum reads (it is the tokenizer that knows positions) and
//! html5ever builds the tree.

use std::cell::RefCell;
use std::collections::HashSet;

use html5ever::interface::TreeSink;
use html5ever::tendril::StrTendril;
use html5ever::tokenizer::states::{RawKind, State as Raw};
use html5ever::tokenizer::{Doctype, Tag, TagKind, Token, TokenSink, TokenSinkResult};
use html5ever::tree_builder::{TreeBuilder, TreeBuilderOpts};
use html5ever::{Attribute, LocalName, Namespace, QualName};
use html5gum::emitters::callback::{Callback, CallbackEmitter, CallbackEvent};
use html5gum::{Emitter, ForwardingEmitter, Span, State, Tokenizer};

use crate::dom::{Data, Document, Loc};
use crate::js::units;
use crate::sink::{Closing, Sink, MAX_ATTRIBUTES_PER_TAG, MAX_ROOT_ATTRIBUTES};

/// The source with `\n` for every line break, and where each byte of it was.
struct Input {
    text: String,
    original: Vec<usize>,
}

impl Input {
    fn new(source: &str) -> Self {
        let bytes = source.as_bytes();
        let mut text = Vec::with_capacity(bytes.len());
        let mut original = Vec::with_capacity(bytes.len() + 1);
        let mut at = 0;
        while at < bytes.len() {
            original.push(at);
            if bytes[at] == b'\r' {
                text.push(b'\n');
                at += if bytes.get(at + 1) == Some(&b'\n') {
                    2
                } else {
                    1
                };
            } else {
                text.push(bytes[at]);
                at += 1;
            }
        }
        original.push(bytes.len());
        Input {
            text: String::from_utf8(text).expect("only ASCII was changed"),
            original,
        }
    }

    fn at(&self, offset: usize) -> usize {
        self.original[offset.min(self.original.len() - 1)]
    }

    /// Where the attribute whose name ends at `from` ends, as parse5 says it: past its value and quote.
    fn attribute_end(&self, from: usize) -> usize {
        let bytes = self.text.as_bytes();
        let blank = |mut at: usize| {
            while at < bytes.len() && matches!(bytes[at], b' ' | b'\t' | b'\n' | 0x0c) {
                at += 1;
            }
            at
        };
        let equals = blank(from);
        if bytes.get(equals) != Some(&b'=') {
            return from;
        }
        let mut at = blank(equals + 1);
        match bytes.get(at) {
            // With the value missing, parse5 ends the attribute at its name.
            Some(&b'>') => from,
            Some(&quote @ (b'"' | b'\'')) => {
                at += 1;
                while at < bytes.len() && bytes[at] != quote {
                    at += 1;
                }
                (at + 1).min(bytes.len())
            }
            _ => {
                while at < bytes.len() && !matches!(bytes[at], b' ' | b'\t' | b'\n' | 0x0c | b'>') {
                    at += 1;
                }
                at
            }
        }
    }
}

#[derive(Default)]
struct Current {
    name: String,
    start: usize,
    attrs: Vec<(String, String, (usize, usize))>,
    seen: HashSet<String>,
    /// Whether the last attribute read is kept: a repeated one is not.
    keep: bool,
}

struct Builder {
    tree: TreeBuilder<usize, Sink>,
    input: Input,
    current: Current,
    end_attributes: HashSet<String>,
    root_attributes: usize,
    next: Option<State>,
}

impl Builder {
    fn dom(&self) -> &Sink {
        &self.tree.sink
    }

    fn feed(&mut self, token: Token) {
        let characters = matches!(token, Token::CharacterTokens(_) | Token::NullCharacterToken);
        self.next = match self.tree.process_token(token, 0) {
            TokenSinkResult::Continue => self.next,
            TokenSinkResult::Script(_) => Some(State::Data),
            TokenSinkResult::Plaintext => Some(State::PlainText),
            TokenSinkResult::RawData(RawKind::Rcdata) => Some(State::RcData),
            TokenSinkResult::RawData(RawKind::Rawtext) => Some(State::RawText),
            TokenSinkResult::RawData(_) => Some(State::ScriptData),
        };
        if !characters {
            self.dom().texts.borrow_mut().clear();
        }
    }

    /// Only a tag changes what parse5 closes elements with: its `currentToken` is never text or a comment.
    fn closing(&self, end_tag: Option<LocalName>, eof: bool, start: usize, end: usize) {
        let closing = Closing {
            end_tag,
            eof,
            located: true,
            start: self.input.at(start),
            end: self.input.at(end),
        };
        *self.dom().closing.borrow_mut() = closing;
    }

    fn comment_at(&self, start: usize, end: usize) {
        self.dom()
            .comment
            .set(Some((self.input.at(start), self.input.at(end))));
    }

    fn text(&mut self, value: &str, start: usize, end: usize) {
        let span = (self.input.at(start), self.input.at(end));
        // In a drawing a NUL is read as U+FFFD.
        let read = if value == "\0" { "\u{fffd}" } else { value };
        self.dom()
            .texts
            .borrow_mut()
            .push_back((read.to_owned(), span.0, span.1));
        if value == "\0" {
            self.feed(Token::NullCharacterToken);
            self.dom().texts.borrow_mut().clear();
            return;
        }
        self.feed(Token::CharacterTokens(StrTendril::from_slice(value)));
    }

    fn refuse(&self) {
        self.dom().refused.set(true);
    }

    fn attribute(&mut self, name: &[u8], span: Span<usize>) {
        let name = String::from_utf8_lossy(name).into_owned();
        let in_tag = !self.current.name.is_empty();
        let tag = if in_tag {
            self.current.name.as_str()
        } else {
            ""
        };
        let count = if in_tag {
            self.current.seen.len()
        } else {
            self.end_attributes.len()
        };
        if count >= MAX_ATTRIBUTES_PER_TAG {
            self.refuse();
            return;
        }
        if tag == "body" || tag == "html" {
            self.root_attributes += 1;
            if self.root_attributes > MAX_ROOT_ATTRIBUTES {
                self.refuse();
            }
        }
        if !in_tag {
            self.end_attributes.insert(name);
            return;
        }
        self.current.keep = self.current.seen.insert(name.clone());
        if self.current.keep {
            let end = self.input.attribute_end(span.end);
            let at = (self.input.at(span.start), self.input.at(end));
            self.current.attrs.push((name, String::new(), at));
        }
    }

    fn start_tag(&mut self, self_closing: bool, end: usize) {
        let current = std::mem::take(&mut self.current);
        let loc = Loc {
            start: self.input.at(current.start),
            start_end: self.input.at(end),
            end_tag: None,
            end: self.input.at(end),
            attrs: current
                .attrs
                .iter()
                .map(|(name, _, at)| (name.clone(), *at))
                .collect(),
        };
        let origin = {
            let mut origins = self.dom().origins.borrow_mut();
            origins.push(loc);
            u32::try_from(origins.len()).unwrap_or(0)
        };
        let attrs = current
            .attrs
            .into_iter()
            .map(|(name, value, _)| Attribute {
                name: QualName::new(None, Namespace::default(), LocalName::from(name)),
                value: StrTendril::from_slice(&value),
            })
            .collect();
        let tag = Tag {
            kind: TagKind::StartTag,
            name: LocalName::from(current.name),
            self_closing,
            attrs,
            origin,
        };
        self.closing(None, false, current.start, end);
        self.feed(Token::TagToken(tag));
    }

    fn end_tag(&mut self, name: &[u8], start: usize, end: usize) {
        self.end_attributes.clear();
        let name = LocalName::from(&*String::from_utf8_lossy(name));
        self.closing(Some(name.clone()), false, start, end);
        let tag = Tag {
            kind: TagKind::EndTag,
            name: name.clone(),
            self_closing: false,
            attrs: Vec::new(),
            origin: 0,
        };
        self.feed(Token::TagToken(tag));
        // `<html>` and `<body>` are never popped by their end tags.
        let (body, html) = (self.dom().ended_body.take(), self.dom().ended_html.take());
        if body {
            self.close_root(1);
        }
        if html {
            self.close_root(0);
        }
    }

    fn close_root(&self, which: usize) {
        let dom = self.dom();
        let found = {
            let nodes = dom.nodes.borrow();
            let element = |parent: usize, name: &str| {
                nodes[parent].children.iter().copied().find(|&c| {
                    matches!(&nodes[c].data, Data::Element { name: n, .. } if &*n.local == name)
                })
            };
            element(0, "html").map(|html| (html, element(html, "body")))
        };
        let Some((html, body)) = found else { return };
        if which == 1 {
            if let Some(body) = body {
                dom.close(body);
            }
        } else {
            dom.close(html);
            if let Some(body) = body {
                if dom.nodes.borrow()[body]
                    .loc
                    .as_ref()
                    .is_some_and(|l| l.end_tag.is_none())
                {
                    dom.close(body);
                }
            }
        }
    }
}

impl Callback<(), usize> for Builder {
    fn handle_event(&mut self, event: CallbackEvent<'_>, span: Span<usize>) -> Option<()> {
        if self.dom().refused.get() {
            return Some(());
        }
        match event {
            CallbackEvent::OpenStartTag { name } => {
                self.current = Current {
                    name: String::from_utf8_lossy(name).into_owned(),
                    start: span.start,
                    ..Current::default()
                };
            }
            CallbackEvent::AttributeName { name } => self.attribute(name, span),
            CallbackEvent::AttributeValue { value } => {
                if self.current.keep {
                    if let Some(attr) = self.current.attrs.last_mut() {
                        attr.1.push_str(&String::from_utf8_lossy(value));
                    }
                }
            }
            CallbackEvent::CloseStartTag { self_closing } => self.start_tag(self_closing, span.end),
            CallbackEvent::EndTag { name } => self.end_tag(name, span.start, span.end),
            CallbackEvent::Comment { value } => {
                self.comment_at(span.start, span.end);
                self.feed(Token::CommentToken(StrTendril::from_slice(
                    &String::from_utf8_lossy(value),
                )));
            }
            CallbackEvent::Doctype {
                name,
                public_identifier,
                system_identifier,
                force_quirks,
            } => {
                let owned = |b: &[u8]| StrTendril::from_slice(&String::from_utf8_lossy(b));
                self.feed(Token::DoctypeToken(Doctype {
                    name: Some(name).filter(|n| !n.is_empty()).map(owned),
                    public_id: public_identifier.map(owned),
                    system_id: system_identifier.map(owned),
                    force_quirks,
                }));
            }
            CallbackEvent::String { .. }
            | CallbackEvent::ProcessingInstruction { .. }
            | CallbackEvent::Error(_) => {}
        }
        self.dom().refused.get().then_some(())
    }
}

/// Text is taken over from the inner emitter: parse5 gives white space, NUL and the rest tokens of their
/// own, each with its place.
struct Positions<'b> {
    inner: CallbackEmitter<Shared<'b>, (), usize>,
    builder: &'b RefCell<Builder>,
    chunks: Vec<(Vec<u8>, usize)>,
    position: usize,
    /// Where the last thing that was not text ended.
    consumed: usize,
    /// Where the construct being read starts: parse5 ends the text before it there.
    opened: usize,
    unfinished: bool,
}

struct Shared<'b>(&'b RefCell<Builder>);

impl Callback<(), usize> for Shared<'_> {
    fn handle_event(&mut self, event: CallbackEvent<'_>, span: Span<usize>) -> Option<()> {
        self.0.borrow_mut().handle_event(event, span)
    }
}

fn class(byte: u8) -> u8 {
    match byte {
        b' ' | b'\t' | b'\n' | 0x0c => 1,
        0 => 2,
        _ => 0,
    }
}

impl Positions<'_> {
    fn flush(&mut self, next: usize) {
        if self.chunks.is_empty() {
            return;
        }
        // (class, value, start, end)
        let mut runs: Vec<(u8, Vec<u8>, usize, usize)> = Vec::new();
        let mut previous = self.consumed;
        let chunks = std::mem::take(&mut self.chunks);
        {
            let builder = self.builder.borrow();
            let source = builder.input.text.as_bytes();
            for (chunk, end) in chunks {
                let literal = [end, end.saturating_sub(1)].into_iter().find(|&e| {
                    e >= chunk.len()
                        && e <= source.len()
                        && e - chunk.len() >= previous
                        && source[e - chunk.len()..e] == chunk[..]
                });
                let first = runs.is_empty();
                let mut push =
                    |kind: u8, value: &[u8], start: usize, end: usize| match runs.last_mut() {
                        Some(run) if run.0 == kind && kind != 2 => {
                            run.1.extend_from_slice(value);
                            run.3 = end;
                        }
                        _ => runs.push((kind, value.to_vec(), start, end)),
                    };
                if let Some(end) = literal {
                    let start = end - chunk.len();
                    // What was ignored before the text (`</>`) is inside its location, as parse5 has it.
                    let lead = if first { start - previous } else { 0 };
                    let mut from = 0;
                    for at in 1..=chunk.len() {
                        if at == chunk.len()
                            || class(chunk[at]) != class(chunk[from])
                            || class(chunk[from]) == 2
                        {
                            push(
                                class(chunk[from]),
                                &chunk[from..at],
                                start + from - if from == 0 { lead } else { 0 },
                                start + at,
                            );
                            from = at;
                        }
                    }
                    previous = end;
                } else if !chunk.is_empty() {
                    push(class(chunk[0]), &chunk, previous, end);
                    previous = end;
                }
            }
        }
        if let Some(run) = runs.last_mut() {
            run.3 = run.3.max(next);
        }
        let mut builder = self.builder.borrow_mut();
        for (_, value, start, end) in runs {
            if builder.dom().refused.get() {
                break;
            }
            builder.text(&String::from_utf8_lossy(&value), start, end);
        }
    }
}

impl ForwardingEmitter for Positions<'_> {
    type Token = ();

    fn inner(&mut self) -> &mut impl Emitter<Token = ()> {
        &mut self.inner
    }

    fn move_position(&mut self, offset: isize) {
        self.position = self.position.saturating_add_signed(offset);
        self.inner.move_position(offset);
    }

    fn pop_token(&mut self) -> Option<()> {
        if self.builder.borrow().dom().refused.get() {
            return Some(());
        }
        self.inner.pop_token()
    }

    fn init_string(&mut self) {}

    fn emit_string(&mut self, chunk: &[u8]) {
        self.chunks.push((chunk.to_vec(), self.position));
    }

    fn emit_current_tag(&mut self) -> Option<State> {
        self.flush(self.opened);
        let _ = self.inner.emit_current_tag();
        self.consumed = self.position;
        self.unfinished = false;
        self.builder.borrow_mut().next.take()
    }

    fn emit_current_comment(&mut self) {
        self.flush(self.opened);
        self.inner.emit_current_comment();
        self.consumed = self.position;
        self.unfinished = false;
    }

    fn emit_current_processing_instruction(&mut self) {
        self.flush(self.opened);
        self.consumed = self.position;
        self.unfinished = false;
        let mut builder = self.builder.borrow_mut();
        builder.comment_at(self.opened, self.position);
        // A bogus comment to HTML: what is between `<` and `>`.
        let written = builder.input.text.get(self.opened + 1..self.position);
        let written = written.unwrap_or_default();
        let data = written.strip_suffix('>').unwrap_or(written);
        let data = StrTendril::from_slice(&data.replace('\0', "\u{fffd}"));
        builder.feed(Token::CommentToken(data));
    }

    fn emit_current_doctype(&mut self) {
        self.flush(self.opened);
        self.inner.emit_current_doctype();
        self.consumed = self.position;
        self.unfinished = false;
    }

    fn start_open_tag(&mut self) {
        self.opened = self.position.saturating_sub(1);
        self.unfinished = true;
        self.inner.start_open_tag();
    }

    fn emit_eof(&mut self) {
        // A tag the file ends inside of is dropped, and the text before it ends where it starts.
        let builder = self.builder.borrow();
        let rest = &builder.input.text.as_bytes()[self.opened..];
        let tag = rest
            .strip_prefix(b"</")
            .or_else(|| rest.strip_prefix(b"<"))
            .and_then(|name| name.first())
            .is_some_and(u8::is_ascii_alphabetic);
        let next = if self.unfinished && tag {
            self.opened
        } else {
            self.position
        };
        drop(builder);
        self.flush(next);
    }

    fn adjusted_current_node_present_but_not_in_html_namespace(&mut self) -> bool {
        self.flush(self.opened);
        self.builder
            .borrow()
            .tree
            .adjusted_current_node_present_but_not_in_html_namespace()
    }
}

/// The screen has too many elements, attributes or levels of nesting.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct TooComplex;

impl std::fmt::Display for TooComplex {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("the screen has too many elements, attributes or levels of nesting")
    }
}

impl std::error::Error for TooComplex {}

fn run(
    input: Input,
    tree: TreeBuilder<usize, Sink>,
    state: State,
    last_start_tag: Option<&str>,
) -> Result<Document, TooComplex> {
    let text = input.text.clone();
    let length = text.len();
    let builder = RefCell::new(Builder {
        tree,
        input,
        current: Current::default(),
        end_attributes: HashSet::new(),
        root_attributes: 0,
        next: None,
    });
    {
        let mut emitter = Positions {
            inner: CallbackEmitter::new(Shared(&builder)),
            builder: &builder,
            chunks: Vec::new(),
            position: 0,
            consumed: 0,
            opened: 0,
            unfinished: false,
        };
        emitter.inner.naively_switch_states(false);
        // On the emitter: the tokenizer only offers it in debug builds.
        Emitter::set_last_start_tag(&mut emitter, last_start_tag.map(str::as_bytes));
        let mut tokenizer = Tokenizer::new_with_emitter(text.as_str(), emitter);
        tokenizer.set_state(state);
        // An item is only ever yielded to stop.
        let _ = tokenizer.next();
    }
    let mut builder = builder.into_inner();
    if builder.dom().refused.get() {
        return Err(TooComplex);
    }
    // parse5 closes what the end of the file closes on its own with the token before it, and only what is
    // left on the stack with the end of the file.
    builder.feed(Token::EOFToken);
    builder.closing(None, true, length, length);
    builder.tree.end();
    let dom = builder.tree.sink;
    if dom.refused.get() {
        return Err(TooComplex);
    }
    Ok(dom.finish())
}

/// The whole document `source` writes, as `parse5.parse` reads it.
///
/// # Errors
/// [`TooComplex`] for the shapes of markup that are expensive to read.
pub fn parse_document(source: &str) -> Result<Document, TooComplex> {
    let sink = Sink::new(units(source));
    run(
        Input::new(source),
        TreeBuilder::new(sink, TreeBuilderOpts::default()),
        State::Data,
        None,
    )
}

/// The children `source` has as the content of a `tag` element, as `parseFragment` reads them: the tree and
/// the node that holds them.
///
/// # Errors
/// [`TooComplex`] for the shapes of markup that are expensive to read.
pub fn parse_fragment(source: &str, ns: &str, tag: &str) -> Result<(Document, usize), TooComplex> {
    let sink = Sink::new(units(source));
    let context = QualName::new(None, Namespace::from(ns), LocalName::from(tag));
    let context = html5ever::interface::create_element(&sink, context, Vec::new());
    let tree = TreeBuilder::new_for_fragment(sink, context, None, TreeBuilderOpts::default());
    let (state, last) = match tree.tokenizer_state_for_context_elem(true) {
        Raw::RawData(RawKind::Rcdata) => (State::RcData, Some(tag)),
        Raw::RawData(RawKind::Rawtext) => (State::RawText, Some(tag)),
        Raw::RawData(_) => (State::ScriptData, Some(tag)),
        Raw::Plaintext => (State::PlainText, None),
        _ => (State::Data, None),
    };
    let document = run(Input::new(source), tree, state, last)?;
    let root = document.nodes[0].children[0];
    Ok((document, root))
}
