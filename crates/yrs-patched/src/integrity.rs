//! prdm: structural invariants of a document, for tests and fuzzing. A broken one is what turns into a
//! use-after-free, an endless loop or a wrong length later.

use crate::block::{Item, ItemContent, ItemPtr};
use crate::branch::Branch;
use crate::types::TypePtr;
use crate::TransactionMut;
use std::collections::HashSet;

impl<'doc> TransactionMut<'doc> {
    /// Checks every link between the blocks of the document. It never follows a pointer that is not in
    /// the block store, so it is safe to call on a damaged document. Linear in the number of blocks.
    #[doc(hidden)]
    pub fn check_integrity(&self) -> Result<(), String> {
        let store = self.store();
        let mut items: Vec<ItemPtr> = Vec::new();
        for (client, list) in store.blocks.iter() {
            let mut next = 0;
            for block in list.iter() {
                let block = block.as_ref();
                if block.clock_start() != next {
                    return Err(format!("{client}: block at {} instead of {next}", block.id().clock));
                }
                next = block.next_clock();
                items.extend(block.as_item());
            }
        }
        let live: HashSet<*const Item> = items.iter().map(|item| item.addr()).collect();
        let known = |link: Option<ItemPtr>| link.is_none_or(|p| live.contains(&p.addr()));

        let mut branches: Vec<&Branch> = store.types.values().map(|b| &**b).collect();
        for item in &items {
            if let ItemContent::Type(branch) = &item.content {
                branches.push(branch);
            }
        }
        for item in &items {
            let id = item.id;
            if !known(item.left) || !known(item.right) {
                return Err(format!("{id:?} links to a freed item"));
            }
            let TypePtr::Branch(parent) = &item.parent else {
                return Err(format!("{id:?} has no parent"));
            };
            for (other, back) in [
                (item.left, item.left.and_then(|l| l.right)),
                (item.right, item.right.and_then(|r| r.left)),
            ] {
                let Some(other) = other else { continue };
                if back.map(ItemPtr::addr) != Some(item.addr()) {
                    return Err(format!("{id:?} and {:?} disagree on their link", other.id));
                }
                let same = matches!(&other.parent, TypePtr::Branch(p)
                    if std::ptr::eq::<Branch>(&**p, &**parent));
                if !same || other.parent_sub != item.parent_sub {
                    return Err(format!("{id:?} and {:?} are linked across lists", other.id));
                }
            }
        }

        let mut listed = 0;
        for branch in branches {
            let mut reached = 0;
            let (mut block_len, mut content_len) = (0u64, 0u64);
            let mut next = branch.start;
            while let Some(item) = next {
                if !known(Some(item)) || (reached == 0 && item.left.is_some()) {
                    return Err(format!("a list of {:?} starts wrong", branch.name));
                }
                reached += 1;
                if reached > items.len() {
                    return Err(format!("a list of {:?} is a cycle", branch.name));
                }
                if !item.is_deleted() && item.is_countable() {
                    block_len += u64::from(item.len);
                    content_len += u64::from(item.content_len(store.offset_kind));
                }
                next = item.right;
            }
            listed += reached;
            if (block_len, content_len)
                != (u64::from(branch.block_len), u64::from(branch.content_len))
            {
                return Err(format!(
                    "{:?} says {}/{} and holds {block_len}/{content_len}",
                    branch.name, branch.block_len, branch.content_len
                ));
            }
            for (key, &entry) in branch.map.iter() {
                if !known(Some(entry)) {
                    return Err(format!("entry {key} of {:?} is a freed item", branch.name));
                }
                if entry.right.is_some() || entry.parent_sub.as_deref() != Some(&**key) {
                    return Err(format!("entry {key} of {:?} is not its last value", branch.name));
                }
                let mut chain = 1;
                let mut next = entry.left;
                while let Some(item) = next {
                    chain += 1;
                    if !known(Some(item)) || chain > items.len() {
                        return Err(format!("entry {key} of {:?} has a broken past", branch.name));
                    }
                    next = item.left;
                }
                listed += chain;
            }
        }
        if listed != items.len() {
            return Err(format!("{} items and {listed} in lists", items.len()));
        }
        Ok(())
    }
}
