//! The part of zod that the stored values of Construir are read with: a [`Rule`] gives back what the
//! schema would, with unknown keys left out, or `None` where Node refuses the value.

use regex::Regex;
use serde_json::{Map, Value};

use crate::designs::is_uuid;

pub(crate) type Rule = Box<dyn Fn(&Value) -> Option<Value> + Send + Sync>;

/// A key of an object. One that is not required may be absent, not `null`.
pub(super) struct Field(&'static str, bool, Rule);

pub(super) fn req(name: &'static str, rule: Rule) -> Field {
    Field(name, true, rule)
}

pub(super) fn opt(name: &'static str, rule: Rule) -> Field {
    Field(name, false, rule)
}

fn shape(fields: Vec<Field>, strict: bool) -> Rule {
    Box::new(move |value| {
        let input = value.as_object()?;
        if strict && !input.keys().all(|key| fields.iter().any(|f| f.0 == key)) {
            return None;
        }
        let mut output = Map::new();
        for Field(name, required, rule) in &fields {
            match input.get(*name) {
                Some(value) => {
                    output.insert((*name).to_owned(), rule(value)?);
                }
                None if *required => return None,
                None => {}
            }
        }
        Some(Value::Object(output))
    })
}

/// `z.object`.
pub(super) fn object(fields: Vec<Field>) -> Rule {
    shape(fields, false)
}

/// `z.strictObject`.
pub(super) fn strict(fields: Vec<Field>) -> Rule {
    shape(fields, true)
}

/// `String.prototype.trim`.
pub(crate) fn js_trim(text: &str) -> &str {
    text.trim_matches(|c: char| (c.is_whitespace() && c != '\u{85}') || c == '\u{feff}')
}

/// The length JavaScript gives a string.
fn js_len(text: &str) -> usize {
    text.encode_utf16().count()
}

/// A string of `min..=max` that `check` accepts.
pub(super) fn text_that(
    min: usize,
    max: usize,
    check: impl Fn(&str) -> bool + Send + Sync + 'static,
) -> Rule {
    Box::new(move |value| {
        let text = value.as_str()?;
        ((min..=max).contains(&js_len(text)) && check(text)).then(|| value.clone())
    })
}

pub(super) fn text(min: usize, max: usize) -> Rule {
    text_that(min, max, |_| true)
}

/// A pattern that does not compile accepts nothing.
pub(super) fn pattern(pattern: &str) -> impl Fn(&str) -> bool + Send + Sync + 'static {
    let regex = Regex::new(pattern).ok();
    move |text| regex.as_ref().is_some_and(|regex| regex.is_match(text))
}

pub(super) fn matching(min: usize, max: usize, regex: &str) -> Rule {
    text_that(min, max, pattern(regex))
}

/// `z.string().trim()` followed by `rule`.
pub(super) fn trimmed(rule: Rule) -> Rule {
    Box::new(move |value| rule(&Value::from(js_trim(value.as_str()?))))
}

pub(super) fn uuid() -> Rule {
    text_that(0, usize::MAX, is_uuid)
}

/// `z.number().int().min(min)`, within the integers JavaScript holds.
pub(super) fn int(min: i64) -> Rule {
    Box::new(move |value| {
        let number = value.as_f64()?;
        #[allow(clippy::cast_precision_loss)]
        let low = min as f64;
        (number.fract() == 0.0 && number >= low && number <= 9_007_199_254_740_991.0)
            .then(|| value.clone())
    })
}

pub(super) fn boolean() -> Rule {
    Box::new(|value| value.is_boolean().then(|| value.clone()))
}

/// `z.enum`, and `z.literal` with a single choice.
pub(super) fn one_of(choices: &'static [&'static str]) -> Rule {
    Box::new(move |value| choices.contains(&value.as_str()?).then(|| value.clone()))
}

pub(super) fn nullable(rule: Rule) -> Rule {
    Box::new(move |value| {
        if value.is_null() {
            Some(Value::Null)
        } else {
            rule(value)
        }
    })
}

pub(super) fn array(item: Rule, min: usize, max: usize) -> Rule {
    Box::new(move |value| {
        let items = value.as_array()?;
        if !(min..=max).contains(&items.len()) {
            return None;
        }
        items
            .iter()
            .map(&item)
            .collect::<Option<Vec<_>>>()
            .map(Value::from)
    })
}

/// `rule`, then `.refine(check)`.
pub(super) fn refine(rule: Rule, check: impl Fn(&Value) -> bool + Send + Sync + 'static) -> Rule {
    Box::new(move |value| rule(value).filter(&check))
}

/// `z.preprocess`.
pub(super) fn preprocess(change: fn(Value) -> Value, rule: Rule) -> Rule {
    Box::new(move |value| rule(&change(value.clone())))
}

/// `z.record` of at most `max` entries.
pub(super) fn record(key: &str, item: Rule, max: usize) -> Rule {
    let key = pattern(key);
    Box::new(move |value| {
        let input = value.as_object()?;
        if input.len() > max {
            return None;
        }
        let mut output = Map::new();
        for (name, value) in input {
            if !key(name) {
                return None;
            }
            output.insert(name.clone(), item(value)?);
        }
        Some(Value::Object(output))
    })
}

/// `z.union`: the first that accepts it.
pub(super) fn union(rules: Vec<Rule>) -> Rule {
    Box::new(move |value| rules.iter().find_map(|rule| rule(value)))
}
