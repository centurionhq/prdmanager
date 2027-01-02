//! What a change renames or takes out of the shared names: a request that says so wins over the
//! contract, which is updated, so the label check never puts the old name back.

use std::collections::{BTreeMap, BTreeSet};

use super::{
    frame::{menu_links, state_names},
    plan::Contract,
};

fn same(a: &str, b: &str) -> bool {
    a.to_lowercase() == b.to_lowercase()
}

/// The contract as a change leaves it, over the screens it wrote. A menu entry or a state only changes
/// when the request names what it was or what it becomes.
pub(super) fn after_change(
    contract: &Contract,
    request: &str,
    before: &BTreeMap<String, String>,
    after: &BTreeMap<String, String>,
    written: &BTreeSet<String>,
) -> Contract {
    let request = request.to_lowercase();
    let named = |name: &str| !name.is_empty() && request.contains(&name.to_lowercase());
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
                (Some(a), Some(b)) if a != b && (named(&b) || named(&item.label)) => {
                    item.label = b;
                    true
                }
                // The menu is still there and the entry is not.
                (Some(_), None) => is.is_empty() || !named(&item.label),
                _ => true,
            }
        });
        let (was, is) = (state_names(old), state_names(new));
        let has = |all: &[String], state: &str| all.iter().any(|other| same(other, state));
        let replaced: Vec<String> = next
            .states
            .iter()
            .filter(|state| named(state) && has(&was, state) && !has(&is, state))
            .cloned()
            .collect();
        for state in &is {
            if !has(&was, state)
                && !has(&next.states, state)
                && (named(state) || !replaced.is_empty())
            {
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
}
