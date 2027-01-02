//! What a change renames or takes out of the shared names: a request that says so wins over the
//! contract, which is updated, so the label check never puts the old name back. Saying so takes a verb
//! that renames or removes and the name in whole words: naming a screen is not asking to rename it.

use std::collections::{BTreeMap, BTreeSet};

use super::{
    frame::{menu_links, state_names},
    plan::Contract,
};

fn same(a: &str, b: &str) -> bool {
    a.to_lowercase() == b.to_lowercase()
}

/// Verbs that by themselves rename, by how they start.
const RENAME: [&str; 3] = ["renombr", "rename", "llam"];
/// Verbs that rename only when both names are said.
const CHANGE: [&str; 5] = ["cambi", "reemplaz", "replace", "change", "pon"];
const REMOVE: [&str; 7] = ["quit", "sac", "saqu", "elimin", "borr", "remov", "delet"];
/// What may stand between a verb that removes and the name it removes.
const BETWEEN: [&str; 24] = [
    "el", "la", "los", "las", "the", "a", "de", "del", "from", "menu", "menú", "entrada", "enlace",
    "link", "item", "ítem", "opcion", "opción", "estado", "state", "entry", "seccion", "sección",
    "pestaña",
];

fn words(text: &str) -> Vec<String> {
    text.to_lowercase()
        .split(|c: char| !c.is_alphanumeric())
        .filter(|word| !word.is_empty())
        .map(str::to_owned)
        .collect()
}

fn starts(word: &str, verbs: &[&str]) -> bool {
    verbs.iter().any(|verb| word.starts_with(verb))
}

/// The words of a request.
struct Request(Vec<String>);

impl Request {
    /// Where `name` is said, in whole words.
    fn says_at(&self, name: &str) -> Option<usize> {
        let name = words(name);
        if name.is_empty() {
            return None;
        }
        self.0.windows(name.len()).position(|said| said == name)
    }

    fn says(&self, name: &str) -> bool {
        self.says_at(name).is_some()
    }

    fn renames(&self, old: &str, new: &str) -> bool {
        let verb = |verbs: &[&str]| self.0.iter().any(|word| starts(word, verbs));
        let (old, new) = (self.says(old), self.says(new));
        (verb(&RENAME) && (old || new)) || (verb(&CHANGE) && old && new)
    }

    /// Whether `name` is what a verb that removes is about.
    fn removes(&self, name: &str) -> bool {
        self.says_at(name).is_some_and(|at| {
            self.0[..at]
                .iter()
                .rev()
                .find(|word| !BETWEEN.contains(&word.as_str()))
                .is_some_and(|word| starts(word, &REMOVE))
        })
    }
}

/// The contract as a change leaves it, over the screens it wrote. A menu entry or a state only changes
/// when the request asks for it.
pub(super) fn after_change(
    contract: &Contract,
    request: &str,
    before: &BTreeMap<String, String>,
    after: &BTreeMap<String, String>,
    written: &BTreeSet<String>,
) -> Contract {
    let request = Request(words(request));
    let mut next = contract.clone();
    for path in written {
        let (Some(old), Some(new)) = (before.get(path), after.get(path)) else {
            continue;
        };
        let (was, is) = (menu_links(old), menu_links(new));
        next.menu.retain_mut(|item| {
            let find = |links: &[(String, String)]| {
                links
                    .iter()
                    .find(|(href, _)| href.trim_start_matches("../") == item.path)
                    .map(|(_, label)| label.clone())
            };
            match (find(&was), find(&is)) {
                (Some(a), Some(b)) if a != b && request.renames(&item.label, &b) => {
                    item.label = b;
                    true
                }
                // The menu is still there and the entry is not.
                (Some(_), None) => is.is_empty() || !request.removes(&item.label),
                _ => true,
            }
        });
        let (was, is) = (state_names(old), state_names(new));
        let has = |all: &[String], state: &str| all.iter().any(|other| same(other, state));
        let added: Vec<&String> = is.iter().filter(|state| !has(&was, state)).collect();
        let replaced: Vec<String> = next
            .states
            .iter()
            .filter(|state| has(&was, state) && !has(&is, state))
            .filter(|state| {
                request.removes(state) || added.iter().any(|new| request.renames(state, new))
            })
            .cloned()
            .collect();
        for state in added {
            if !has(&next.states, state) && (request.says(state) || !replaced.is_empty()) {
                next.states.push(state.clone());
            }
        }
        next.states.retain(|state| !replaced.contains(state));
    }
    next
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::designgen::plan::MenuItem;

    fn screen(entry: &str, state: &str) -> BTreeMap<String, String> {
        let html = format!(
            "<nav class=\"cn-menu\"><a href=\"b.html\">{entry}</a></nav><span class=\"cn-state\">{state}</span>"
        );
        [("index.html".to_owned(), html)].into()
    }

    #[test]
    fn only_what_the_request_names_is_renamed() {
        let contract = Contract {
            menu: vec![MenuItem {
                label: "Miembros".into(),
                path: "b.html".into(),
            }],
            states: vec!["Vence pronto".into()],
            ..Contract::default()
        };
        let (before, after) = (
            screen("Miembros", "Vence pronto"),
            screen("Equipo", "Por vencer"),
        );
        let written = ["index.html".to_owned()].into();
        let next = |request| after_change(&contract, request, &before, &after, &written);
        assert_eq!(next("Otro color"), contract);
        let renamed = next("Cambiá Miembros por Equipo, y que Vence pronto sea Por vencer");
        assert_eq!(renamed.menu[0].label, "Equipo");
        assert_eq!(renamed.states, ["Por vencer"]);
    }

    #[test]
    fn naming_a_screen_is_not_asking_to_rename_or_remove_its_entry() {
        let contract = Contract {
            menu: vec![MenuItem {
                label: "Miembros".into(),
                path: "b.html".into(),
            }],
            states: vec!["Activo".into()],
            ..Contract::default()
        };
        let before = screen("Miembros", "Activo");
        let dropped: BTreeMap<String, String> = [(
            "index.html".to_owned(),
            "<nav class=\"cn-menu\"><a href=\"c.html\">C</a></nav>".to_owned(),
        )]
        .into();
        let written = ["index.html".to_owned()].into();
        let next = |request| after_change(&contract, request, &before, &dropped, &written);
        for request in [
            "Agregá un filtro en Miembros",
            "Eliminá el filtro de Miembros",
            "Quitá el estado inactivo",
        ] {
            assert_eq!(next(request), contract, "{request}");
        }
        assert!(next("Quitá Miembros del menú").menu.is_empty());
        assert!(next("Sacá el estado Activo").states.is_empty());
    }
}
