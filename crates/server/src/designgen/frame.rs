//! What the server puts into a screen so that every screen carries the same frame (SDD-191, ADR-019 E5):
//! the model writes a marker where the menu and the header go and they are filled from the contract when
//! the screen is saved, so the file stays plain HTML. What a person locked stays as it is. And the check,
//! without a model, that state names and menu entries are the agreed ones.

use std::{
    collections::{BTreeMap, BTreeSet},
    ops::Range,
};

use prdm_design_html::{
    dom::{Data, Document, ROOT},
    parse::parse_document,
};
use uuid::Uuid;

use super::{
    plan::{Contract, MenuItem},
    tools::{JobTools, LockedElement},
};
use crate::design::{Author, DesignError, DesignErrorCode, Origin, Patch};

pub(super) const MENU_MARKER: &str = "<!-- cn:menu -->";
pub(super) const HEADER_MARKER: &str = "<!-- cn:header -->";
const MENU: (&str, &str) = ("nav", "cn-menu");
const HEADER: (&str, &str) = ("header", "cn-header");
const STYLE_CLASS: &str = "cn-common";
const MAX_PROBLEMS: usize = 10;

/// The frame of the design of a job.
#[derive(Debug, Clone, Default)]
pub(crate) struct Frame {
    pub contract: Contract,
    /// The screens that exist or are planned: the menu links to no other.
    pub screens: BTreeSet<String>,
}

fn escape(text: &str) -> String {
    text.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
}

/// The opening tag at `at` names `class`.
fn has_class(source: &str, at: usize, class: &str) -> bool {
    let tag = &source[at..source[at..].find('>').map_or(source.len(), |end| at + end)];
    tag.split_once("class=")
        .and_then(|(_, rest)| {
            let quote = rest.chars().next().filter(|c| *c == '"' || *c == '\'')?;
            rest[1..].split(quote).next()
        })
        .is_some_and(|classes| classes.split_ascii_whitespace().any(|c| c == class))
}

/// Where the first `<tag class="… class …">…</tag>` of the source is, its own tag nested or not.
pub(super) fn block(source: &str, (tag, class): (&str, &str)) -> Option<Range<usize>> {
    let (open, close) = (format!("<{tag}"), format!("</{tag}>"));
    let opens = |at: usize| {
        source[at + open.len()..].starts_with(|c: char| c.is_ascii_whitespace() || c == '>')
    };
    let start = source
        .match_indices(&open)
        .map(|(at, _)| at)
        .find(|&at| opens(at) && has_class(source, at, class))?;
    let mut depth = 0;
    let mut at = start;
    while let Some(next) = source[at..].find('<').map(|found| at + found) {
        if source[next..].starts_with(&close) {
            depth -= 1;
            if depth == 0 {
                return Some(start..next + close.len());
            }
        } else if source[next..].starts_with(&open) && opens(next) {
            depth += 1;
        }
        at = next + 1;
    }
    None
}

/// The id of a locked element inside the block.
fn locked_in<'a>(block: &str, locked: &'a [String]) -> Option<&'a String> {
    locked
        .iter()
        .find(|id| block.contains(&format!("data-cn-id=\"{id}\"")))
}

impl Frame {
    fn menu(&self, path: &str) -> Option<String> {
        if self.contract.menu.is_empty() {
            return None;
        }
        let items: String = self
            .contract
            .menu
            .iter()
            .map(|item| self.entry(item, path))
            .collect();
        Some(format!("<nav class=\"cn-menu\">{items}</nav>"))
    }

    fn entry(&self, item: &MenuItem, path: &str) -> String {
        let up = "../".repeat(path.matches('/').count());
        let (to, label) = (escape(&item.path), escape(&item.label));
        if item.path == path {
            format!("<a href=\"{up}{to}\" aria-current=\"page\">{label}</a>")
        } else if self.screens.contains(&item.path) {
            format!("<a href=\"{up}{to}\">{label}</a>")
        } else {
            format!("<span aria-disabled=\"true\">{label}</span>")
        }
    }

    /// The menu block of a screen written before, with the entries `added` to the contract appended and
    /// the entries whose screen now exists turned into links. The rest stays as it is: a person may have
    /// edited it.
    fn brought_up(&self, path: &str, block: &str, added: &[MenuItem]) -> String {
        let mut text = block.to_owned();
        for item in &self.contract.menu {
            let label = escape(&item.label);
            let Some((range, tag)) = element_saying(&text, "span", &label) else {
                continue;
            };
            if tag.contains("aria-disabled") && self.screens.contains(&item.path) {
                text.replace_range(range, &self.entry(item, path));
            }
        }
        for item in added {
            let label = escape(&item.label);
            let there = text.contains(&format!("{}\"", item.path))
                || element_saying(&text, "span", &label).is_some();
            if let Some(end) = text.rfind("</nav>").filter(|_| !there) {
                text.insert_str(end, &self.entry(item, path));
            }
        }
        text
    }

    fn header(&self, path: &str) -> Option<String> {
        if self.contract.header.is_empty() {
            return None;
        }
        let title = self
            .contract
            .screens
            .iter()
            .find(|screen| screen.path == path)
            .map_or("", |screen| screen.title.as_str());
        let inside = self.contract.header.replace("{{title}}", &escape(title));
        Some(format!("<header class=\"cn-header\">{inside}</header>"))
    }

    /// `piece`, about to be written into `path`, with its markers filled and the common CSS in its head.
    /// A block of `current` that holds a locked element is kept as it is, and its ids are returned.
    pub(super) fn fill(
        &self,
        path: &str,
        piece: &str,
        current: &str,
        locked: &[String],
    ) -> (String, Vec<(&'static str, String)>) {
        let mut text = piece.to_owned();
        let mut kept = Vec::new();
        for (marker, place, rendered) in [
            (MENU_MARKER, MENU, self.menu(path)),
            (HEADER_MARKER, HEADER, self.header(path)),
        ] {
            let Some(rendered) = rendered.filter(|_| text.contains(marker)) else {
                continue;
            };
            let held = block(current, place).and_then(|range| {
                let found = &current[range];
                locked_in(found, locked).map(|id| (found, id.clone()))
            });
            let with = match held {
                Some((found, id)) => {
                    kept.push((place.0, id));
                    found.to_owned()
                }
                None => rendered,
            };
            text = text.replacen(marker, &with, 1);
        }
        // A `<` inside a stylesheet can only be an attempt to leave it.
        let css = &self.contract.css;
        if !css.is_empty()
            && !css.contains('<')
            && !current.contains(STYLE_CLASS)
            && !text.contains(STYLE_CLASS)
        {
            let style = format!("<style class=\"{STYLE_CLASS}\">{css}</style></head>");
            text = text.replacen("</head>", &style, 1);
        }
        (text, kept)
    }
}

fn words(document: &Document, at: usize) -> String {
    let text: Vec<&str> = document
        .descendants(at)
        .into_iter()
        .filter_map(|child| match &document.nodes[child].data {
            Data::Text(value) => Some(value.as_str()),
            _ => None,
        })
        .collect();
    text.join(" ")
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
}

/// Where the first `<tag …>label</tag>` of a block is, and its opening tag.
fn element_saying<'a>(block: &'a str, tag: &str, label: &str) -> Option<(Range<usize>, &'a str)> {
    let end = format!(">{label}</{tag}>");
    let at = block.find(&end)?;
    let start = block[..at].rfind(&format!("<{tag} "))?;
    Some((start..at + end.len(), &block[start..at]))
}

/// `block` with the entry `old` renamed, or taken out when there is no `new`.
pub(super) fn renamed_entry(block: &str, old: &str, new: Option<&str>) -> String {
    let mut text = block.to_owned();
    for tag in ["a", "span"] {
        let Some((range, opening)) = element_saying(&text, tag, &escape(old)) else {
            continue;
        };
        let with = new.map_or_else(String::new, |new| {
            format!("{opening}>{}</{tag}>", escape(new))
        });
        text.replace_range(range, &with);
    }
    text
}

fn class_of(document: &Document, at: usize, class: &str) -> bool {
    document.element(at).is_some_and(|element| {
        element.attrs.iter().any(|attr| {
            attr.name == "class" && attr.value.split_ascii_whitespace().any(|c| c == class)
        })
    })
}

/// `(href, label)` of the links of the shared menu of a screen.
pub(super) fn menu_links(content: &str) -> Vec<(String, String)> {
    let Ok(document) = parse_document(content) else {
        return Vec::new();
    };
    document
        .descendants(ROOT)
        .into_iter()
        .filter(|&at| class_of(&document, at, MENU.1))
        .flat_map(|at| document.descendants(at))
        .filter_map(|at| {
            let link = document.element(at).filter(|e| e.tag == "a")?;
            let href = link.attrs.iter().find(|attr| attr.name == "href")?;
            Some((href.value.clone(), words(&document, at)))
        })
        .collect()
}

/// The state names a screen shows.
pub(super) fn state_names(content: &str) -> Vec<String> {
    let Ok(document) = parse_document(content) else {
        return Vec::new();
    };
    document
        .descendants(ROOT)
        .into_iter()
        .filter(|&at| class_of(&document, at, "cn-state"))
        .map(|at| words(&document, at))
        .collect()
}

/// State names and menu entries of a screen that are not those of the contract.
pub(super) fn label_problems(path: &str, content: &str, contract: &Contract) -> Vec<String> {
    let Ok(document) = parse_document(content) else {
        return Vec::new();
    };
    let state_names: BTreeSet<String> = contract.states.iter().map(|s| s.to_lowercase()).collect();
    let entries: BTreeSet<String> = contract
        .menu
        .iter()
        .map(|item| item.label.to_lowercase())
        .collect();
    let mut problems = BTreeSet::new();
    for at in document.descendants(ROOT) {
        let Some(element) = document.element(at) else {
            continue;
        };
        let classes = element
            .attrs
            .iter()
            .find(|attr| attr.name == "class")
            .map_or("", |attr| attr.value.as_str());
        let is = |class: &str| classes.split_ascii_whitespace().any(|c| c == class);
        if is("cn-state") && !contract.states.is_empty() {
            let state = words(&document, at);
            if !state_names.contains(&state.to_lowercase()) {
                problems.insert(format!(
                    "{path}: the state \"{state}\" is not one of the contract"
                ));
            }
        }
        if element.tag != "nav" || contract.menu.is_empty() {
            continue;
        }
        let links: Vec<(usize, &str)> = document
            .descendants(at)
            .into_iter()
            .filter_map(|child| {
                let link = document.element(child).filter(|e| e.tag == "a")?;
                let href = link.attrs.iter().find(|attr| attr.name == "href")?;
                Some((child, href.value.as_str()))
            })
            .collect();
        if is(MENU.1) {
            for (link, _) in links {
                let label = words(&document, link);
                if !entries.contains(&label.to_lowercase()) {
                    problems.insert(format!(
                        "{path}: the menu entry \"{label}\" is not one of the contract"
                    ));
                }
            }
        } else if links
            .iter()
            .filter(|(_, href)| contract.menu.iter().any(|item| href.ends_with(&item.path)))
            .count()
            > 1
        {
            problems.insert(format!(
                "{path}: write {MENU_MARKER} instead of a menu of your own"
            ));
        }
    }
    problems.into_iter().take(MAX_PROBLEMS).collect()
}

impl JobTools {
    async fn locked_ids(&self, path: &str) -> Result<Vec<String>, DesignError> {
        let locks = self.store.list_locks(self.design).await?;
        Ok(locks
            .into_iter()
            .filter(|lock| lock.path == path)
            .map(|lock| lock.element_id)
            .collect())
    }

    /// Notes a locked block that was left as it was: told to the person, not counted against the model.
    fn keep_locked(&self, path: &str, tag: &str, element_id: String) {
        let element = LockedElement {
            path: path.to_owned(),
            element_id,
            tag: tag.to_owned(),
        };
        let key = format!("{}#{}", element.path, element.element_id);
        self.memory().kept.insert(key, element);
    }

    /// What the model writes into a screen, framed as it is saved.
    #[allow(clippy::case_sensitive_file_extension_comparisons)] // as the store tells a screen
    pub(super) async fn framed(&self, path: &str, piece: &str) -> Result<String, DesignError> {
        let frame = self.memory().frame.clone();
        if !path.ends_with(".html") || frame.contract == Contract::default() {
            return Ok(piece.to_owned());
        }
        let current = self.store.read_file(self.design, path).await?;
        let current = current.map_or_else(String::new, |file| file.content);
        let locked = self.locked_ids(path).await?;
        let (text, kept) = frame.fill(path, piece, &current, &locked);
        for (tag, id) in kept {
            self.keep_locked(path, tag, id);
        }
        Ok(text)
    }

    /// Brings the menu of the screens written before up to the entries `added` to the contract.
    pub(super) async fn sync_menus(
        &self,
        design: Uuid,
        files: &BTreeMap<String, String>,
        added: &[MenuItem],
    ) -> Result<(), DesignError> {
        let frame = self.memory().frame.clone();
        self.patch_menus(design, files, |path, block| {
            frame.brought_up(path, block, added)
        })
        .await
    }

    /// Writes what `change` makes of the menu block of each screen that has one.
    pub(super) async fn patch_menus(
        &self,
        design: Uuid,
        files: &BTreeMap<String, String>,
        change: impl Fn(&str, &str) -> String + Send,
    ) -> Result<(), DesignError> {
        let author = Author::new(&self.user, Origin::Agent, &self.request);
        for (path, content) in files {
            let Some(range) = block(content, MENU) else {
                continue;
            };
            let old = &content[range];
            let menu = change(path, old);
            if old == menu {
                continue;
            }
            let patch = Patch {
                path: path.clone(),
                expected_text: old.to_owned(),
                replacement: menu,
                occurrence: Some(0),
            };
            match self.store.patch_file(design, &patch, None, &author).await {
                Ok(_) => {}
                Err(DesignError::Refused(DesignErrorCode::ElementLocked, _)) => {
                    let locked = self.locked_ids(path).await?;
                    let id = locked_in(old, &locked).cloned().unwrap_or_default();
                    self.keep_locked(path, MENU.0, id);
                }
                Err(error) => return Err(error),
            }
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::designgen::plan::Screen;

    fn frame() -> Frame {
        let item = |label: &str, path: &str| MenuItem {
            label: label.into(),
            path: path.into(),
        };
        Frame {
            contract: Contract {
                screens: vec![Screen {
                    path: "b.html".into(),
                    title: "Miembros".into(),
                    ..Screen::default()
                }],
                menu: vec![item("Inicio", "index.html"), item("Miembros", "b.html")],
                header: "<h1>{{title}}</h1>".into(),
                states: vec!["Por vencer".into()],
                css: ".a{}".into(),
                ..Contract::default()
            },
            screens: ["index.html".into(), "b.html".into()].into(),
        }
    }

    const PAGE: &str = "<html><head></head><body><!-- cn:menu --><!-- cn:header --></body></html>";

    #[test]
    fn markers_become_the_menu_and_header_of_the_contract() {
        let (text, kept) = frame().fill("b.html", PAGE, "", &[]);
        assert!(text.contains("<a href=\"b.html\" aria-current=\"page\">Miembros</a>"));
        assert!(text.contains("<header class=\"cn-header\"><h1>Miembros</h1></header>"));
        assert!(text.contains("<style class=\"cn-common\">.a{}</style></head>"));
        assert!(kept.is_empty() && !text.contains("cn:menu"));
    }

    #[test]
    fn a_locked_menu_is_kept_as_it_was() {
        let current = "<nav class=\"cn-menu\" data-cn-id=\"n1\"><a>Mío</a></nav>";
        let (text, kept) = frame().fill("b.html", PAGE, current, &["n1".into()]);
        assert!(text.contains(current), "{text}");
        assert_eq!(kept, [("nav", "n1".to_owned())]);
        let nested = "<nav class=\"x cn-menu\"><nav>a</nav></nav><p>";
        assert_eq!(block(nested, MENU), Some(0..nested.len() - 3));
    }

    #[test]
    fn an_old_menu_only_gains_what_the_job_added() {
        let old = "<nav class=\"cn-menu\"><a href=\"index.html\">Home</a></nav>";
        let added = frame().contract.menu[1..].to_vec();
        let new = frame().brought_up("index.html", old, &added);
        assert!(
            new.contains(">Home</a><a href=\"b.html\">Miembros</a></nav>"),
            "{new}"
        );
        assert_eq!(frame().brought_up("index.html", old, &[]), old);
        assert_eq!(
            renamed_entry(&new, "Miembros", Some("Equipo")),
            new.replace("Miembros", "Equipo")
        );
        assert_eq!(renamed_entry(&new, "Miembros", None), old);
    }

    #[test]
    fn a_state_or_menu_outside_the_contract_is_told() {
        let screen = "<body><span class=\"cn-state\">Vence pronto</span>\
            <span class=\"cn-state\">por vencer</span>\
            <nav><a href=\"index.html\">A</a><a href=\"b.html\">B</a></nav></body>";
        let found = label_problems("b.html", screen, &frame().contract);
        assert_eq!(found.len(), 2, "{found:?}");
        assert!(found.iter().any(|p| p.contains("Vence pronto")));
        let (filled, _) = frame().fill("b.html", PAGE, "", &[]);
        assert!(label_problems("b.html", &filled, &frame().contract).is_empty());
    }
}
