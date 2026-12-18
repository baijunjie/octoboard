//! What a form on a page may be submitted with.

use std::collections::BTreeSet;

use serde_json::Value;

use super::rules::{gather, Names, Question};
use super::{
    Component, PageContent, PageNumber, Submission, SubmittedValue, TemporalField, VisibleEquals,
    VisibleWhen, QUESTION_OTHER,
};

/// A submission is an object whose keys are the page's input fields, with a string, a number, a
/// boolean or an array of strings for each. The pairs stay in the order sent. A page with no
/// submitter has no form, so nothing can be submitted from it. A submitter's own name is no key:
/// no report page takes a submission, and a question set's submit is unnamed. Answers the page's
/// names with the submission, for [`check_answers`], its only caller.
pub(super) fn check_submission<'a>(
    content: &'a PageContent,
    data: &Value,
) -> Result<(Names<'a>, Submission), String> {
    let names = gather(content).map_err(|error| error.to_string())?;
    if !names.has_submitter {
        return Err("this page has no form: it has no `submit` or `choices`".to_string());
    }
    let Some(fields) = data.as_object() else {
        return Err("the submission must be an object of field values".to_string());
    };
    for (key, value) in fields {
        if !names.inputs.contains_key(key.as_str()) {
            let known: Vec<String> = names
                .inputs
                .keys()
                .map(|name| format!("`{name}`"))
                .collect();
            return Err(format!(
                "`{key}` is not a field of this page; its fields are {}",
                if known.is_empty() {
                    "none".to_string()
                } else {
                    known.join(", ")
                }
            ));
        }
        if serde_json::from_value::<SubmittedValue>(value.clone()).is_err() {
            return Err(format!(
                "`{key}` must be a string, a number, a boolean or an array of strings"
            ));
        }
    }
    for question in &names.questions {
        check_question(question, fields)?;
    }
    Ok((names, fields.clone()))
}

/// Hidden fields are absent from a submission. Checkboxes hold an array even when the choice
/// is Other alone, and a condition on them tests membership.
fn matches_condition(when: &VisibleWhen, fields: &Submission, answered: bool) -> bool {
    let Some(value) = fields.get(&when.field) else {
        // Both a hidden field and a blank optional text field are omitted. For a blank
        // condition the client alone knows which it was. Validate any answer it sent.
        return answered
            && matches!(&when.equals, VisibleEquals::Text(text) if text.trim().is_empty());
    };
    match &when.equals {
        VisibleEquals::Text(text) => match value {
            Value::Array(items) => items.iter().any(|item| item == text),
            _ => value == text,
        },
        VisibleEquals::Flag(flag) => value.as_bool() == Some(*flag),
        VisibleEquals::Number(number) => {
            value.as_f64().is_some_and(|n| Some(n) == number.0.as_f64())
        }
    }
}

fn check_question(question: &Question<'_>, fields: &Submission) -> Result<(), String> {
    let name = question.name;
    let note = format!("{name}_note");
    let answer = format!("{name}_answer");
    let unmet = |when: &VisibleWhen| !matches_condition(when, fields, fields.contains_key(name));
    if question.condition.is_some_and(unmet) || question.within.is_some_and(unmet) {
        for key in [name, &note, &answer] {
            if fields.contains_key(key) {
                return Err(format!("`{key}` belongs to a hidden question"));
            }
        }
        return Ok(());
    }

    let selected = match (question.multiple, fields.get(name)) {
        (false, Some(value @ Value::String(_))) => std::slice::from_ref(value),
        (true, Some(Value::Array(items))) if !items.is_empty() => items.as_slice(),
        _ => return Err(format!("`{name}` needs a selection")),
    };
    let mut available: BTreeSet<_> = question.options.iter().map(|o| o.value.as_str()).collect();
    for value in selected {
        if !value
            .as_str()
            .is_some_and(|choice| available.remove(choice))
        {
            return Err(format!("`{name}` has an unknown or repeated option"));
        }
    }
    if selected.iter().any(|choice| choice == QUESTION_OTHER) {
        if selected.len() != 1 {
            return Err(format!("`{name}` cannot combine Other with a preset"));
        }
        if fields.contains_key(&note) {
            return Err(format!("`{note}` is hidden when Other is selected"));
        }
        if !fields
            .get(&answer)
            .and_then(Value::as_str)
            .is_some_and(|text| !text.trim().is_empty())
        {
            return Err(format!(
                "`{answer}` needs a written answer when Other is selected"
            ));
        }
    } else {
        if fields.contains_key(&answer) {
            return Err(format!("`{answer}` is hidden when a preset is selected"));
        }
        if fields.get(&note).is_some_and(|text| !text.is_string()) {
            return Err(format!("`{note}` must be text"));
        }
    }
    Ok(())
}

/// What a question set's answers may be: a submission [`check_submission`] takes, in which every
/// shown input field outside a question's choice, note and written answer, which it checks, holds
/// a value its field takes as the panel checks it (required, lengths, numbers and their steps,
/// dates and times, options and selection counts), and no hidden field holds one. A `pattern` is
/// tested in the panel only: the agent's expression could take a backtracking engine without a
/// time limit, as the daemon's is, past any bound. `text_lengths` gives, by field name, the length
/// a written field counts for its limits, its text without what was attached to it, where that
/// differs from its value. Answers the submission in the order of the page's fields.
pub(super) fn check_answers(
    content: &PageContent,
    data: &Value,
    text_lengths: &std::collections::BTreeMap<String, usize>,
) -> Result<Submission, String> {
    let (names, sent) = check_submission(content, data)?;
    let mut generated = BTreeSet::new();
    for question in &names.questions {
        generated.insert(question.name.to_string());
        generated.insert(format!("{}_note", question.name));
        generated.insert(format!("{}_answer", question.name));
    }
    let mut ordered = Submission::new();
    check_shown(
        &content.body,
        true,
        &sent,
        &generated,
        text_lengths,
        &mut ordered,
    )?;
    Ok(ordered)
}

/// The name of the input field a component is, if it is one.
fn input_name(component: &Component) -> Option<&str> {
    match super::rules::FormPart::of(component) {
        super::rules::FormPart::Input { name, .. } => Some(name),
        _ => None,
    }
}

/// Whether the submission holds a value for `component` or any input field inside it.
fn answered_in(component: &Component, sent: &Submission) -> bool {
    input_name(component).is_some_and(|name| sent.contains_key(name))
        || component
            .children()
            .iter()
            .any(|(_, children)| children.iter().any(|child| answered_in(child, sent)))
}

/// Checks the fields of `components`, shown while `shown` holds, and puts each given value into
/// `ordered` in the order of the fields.
fn check_shown(
    components: &[Component],
    shown: bool,
    sent: &Submission,
    generated: &BTreeSet<String>,
    text_lengths: &std::collections::BTreeMap<String, usize>,
    ordered: &mut Submission,
) -> Result<(), String> {
    for component in components {
        let visible = shown
            && component
                .visible_when()
                .is_none_or(|when| matches_condition(when, sent, answered_in(component, sent)));
        if let Some(name) = input_name(component) {
            if let Some(value) = sent.get(name) {
                ordered.insert(name.to_string(), value.clone());
            }
            if !generated.contains(name) {
                if visible {
                    check_value(component, name, sent.get(name), text_lengths)?;
                } else if sent.contains_key(name) {
                    return Err(if shown {
                        format!("`{name}` is a hidden field")
                    } else {
                        format!("`{name}` belongs to a hidden or skipped question")
                    });
                }
            }
        }
        for (_, children) in component.children() {
            check_shown(children, visible, sent, generated, text_lengths, ordered)?;
        }
    }
    Ok(())
}

/// A number as JSON gives it.
fn number_of(value: &PageNumber) -> f64 {
    value.0.as_f64().unwrap_or(f64::NAN)
}

/// Whether `value` lies a whole number of `step`s from `base`, within rounding, as the panel tells.
fn on_step(value: f64, base: f64, step: f64) -> bool {
    let steps = (value - base) / step;
    (steps - steps.round()).abs() <= 1e-9 * steps.abs().max(1.0)
}

/// A number within `min` and `max` and on `step`, named `name`.
fn check_number(
    name: &str,
    number: f64,
    min: Option<&PageNumber>,
    max: Option<&PageNumber>,
    step: Option<&PageNumber>,
) -> Result<(), String> {
    if let Some(min) = min.map(number_of).filter(|min| number < *min) {
        return Err(format!("`{name}` must be at least {min}"));
    }
    if let Some(max) = max.map(number_of).filter(|max| number > *max) {
        return Err(format!("`{name}` must be at most {max}"));
    }
    if let Some(step) = step.map(number_of).filter(|step| *step > 0.0) {
        let base = min.map_or(0.0, number_of);
        if !on_step(number, base, step) {
            return Err(format!("`{name}` must be a multiple of {step} from {base}"));
        }
    }
    Ok(())
}

/// What a shown field's value must be. `value` is `None` for a field the submission leaves out,
/// which only an optional field may be.
fn check_value(
    component: &Component,
    name: &str,
    value: Option<&Value>,
    text_lengths: &std::collections::BTreeMap<String, usize>,
) -> Result<(), String> {
    let needed = || format!("`{name}` needs a value");
    let text = || match value {
        Some(Value::String(text)) => Ok(Some(text.as_str())),
        None => Ok(None),
        Some(_) => Err(format!("`{name}` must be text")),
    };
    match component {
        Component::Text { component: field } => text_value(
            name,
            text()?,
            field.required,
            field.min_length,
            field.max_length,
            text_lengths,
        ),
        Component::Textarea { component: field } => text_value(
            name,
            text()?,
            field.required,
            field.min_length,
            field.max_length,
            text_lengths,
        ),
        Component::Number { component: field } => match value {
            None => (field.required != Some(true))
                .then_some(())
                .ok_or_else(needed),
            Some(Value::Number(number)) => check_number(
                name,
                number.as_f64().unwrap_or(f64::NAN),
                field.min.as_ref(),
                field.max.as_ref(),
                field.step.as_ref(),
            ),
            Some(_) => Err(format!("`{name}` must be a number")),
        },
        Component::Date { component: field } => {
            temporal(name, text()?, field, super::rules::valid_date, "YYYY-MM-DD")
        }
        Component::Time { component: field } => {
            temporal(name, text()?, field, super::rules::valid_time, "HH:MM")
        }
        Component::Datetime { component: field } => temporal(
            name,
            text()?,
            field,
            super::rules::valid_datetime,
            "YYYY-MM-DDTHH:MM",
        ),
        Component::Radio { component: field } => one_of(
            name,
            text()?,
            field.required,
            field.options.iter().map(|option| option.value.as_str()),
        ),
        Component::Select { component: field } => one_of(
            name,
            text()?,
            field.required,
            field.options.iter().map(|option| option.value.as_str()),
        ),
        Component::Checkboxes { component: field } => {
            let chosen: &[Value] = match value {
                None => &[],
                Some(Value::Array(items)) => items,
                Some(_) => return Err(format!("`{name}` must be a list of options")),
            };
            if chosen.is_empty() {
                return (field.required != Some(true))
                    .then_some(())
                    .ok_or_else(|| format!("`{name}` needs a selection"));
            }
            let mut available: BTreeSet<&str> = field
                .options
                .iter()
                .map(|option| option.value.as_str())
                .collect();
            if !chosen
                .iter()
                .all(|item| item.as_str().is_some_and(|value| available.remove(value)))
            {
                return Err(format!("`{name}` has an unknown or repeated option"));
            }
            let count = chosen.len() as u32;
            if field.min_selected.is_some_and(|least| count < least) {
                return Err(format!(
                    "`{name}` needs at least {} options",
                    field.min_selected.unwrap_or_default()
                ));
            }
            if field.max_selected.is_some_and(|most| count > most) {
                return Err(format!(
                    "`{name}` takes at most {} options",
                    field.max_selected.unwrap_or_default()
                ));
            }
            Ok(())
        }
        Component::Toggle { .. } => match value {
            None | Some(Value::Bool(_)) => Ok(()),
            Some(_) => Err(format!("`{name}` must be true or false")),
        },
        Component::Slider { component: field } => match value {
            None => Ok(()),
            Some(Value::Number(number)) => check_number(
                name,
                number.as_f64().unwrap_or(f64::NAN),
                Some(&field.min),
                Some(&field.max),
                field.step.as_ref(),
            ),
            Some(_) => Err(format!("`{name}` must be a number")),
        },
        // Not an input field: nothing of it is answered.
        Component::Submit { .. }
        | Component::Choices { .. }
        | Component::Section { .. }
        | Component::Markdown { .. }
        | Component::Columns { .. }
        | Component::Tabs { .. }
        | Component::Divider { .. }
        | Component::Callout { .. }
        | Component::KeyValues { .. }
        | Component::Stat { .. }
        | Component::Code { .. }
        | Component::Diff { .. }
        | Component::Copyable { .. }
        | Component::Table { .. }
        | Component::Chart { .. } => Ok(()),
    }
}

/// A date, time or date and time field's value `given`: well formed as `format`, within its
/// bounds, and present when it is required.
fn temporal(
    name: &str,
    given: Option<&str>,
    field: &TemporalField,
    well_formed: fn(&str) -> bool,
    format: &str,
) -> Result<(), String> {
    let Some(given) = given else {
        return (field.required != Some(true))
            .then_some(())
            .ok_or_else(|| format!("`{name}` needs a value"));
    };
    if !well_formed(given) {
        return Err(format!("`{name}` must be a valid {format}"));
    }
    if field.min.as_deref().is_some_and(|min| given < min) {
        return Err(format!(
            "`{name}` must not be before {}",
            field.min.as_deref().unwrap_or_default()
        ));
    }
    if field.max.as_deref().is_some_and(|max| given > max) {
        return Err(format!(
            "`{name}` must not be after {}",
            field.max.as_deref().unwrap_or_default()
        ));
    }
    Ok(())
}

/// A text field's value: present unless optional (a text of only blanks counts as none), and
/// within its lengths, counted in characters of its text alone.
fn text_value(
    name: &str,
    given: Option<&str>,
    required: Option<bool>,
    min_length: Option<u32>,
    max_length: Option<u32>,
    text_lengths: &std::collections::BTreeMap<String, usize>,
) -> Result<(), String> {
    let Some(given) = given.filter(|given| !given.trim().is_empty()) else {
        return (required != Some(true))
            .then_some(())
            .ok_or_else(|| format!("`{name}` needs a value"));
    };
    let length = text_lengths
        .get(name)
        .copied()
        .unwrap_or_else(|| given.chars().count());
    if let Some(least) = min_length.filter(|least| length < *least as usize) {
        return Err(format!("`{name}` needs at least {least} characters"));
    }
    if let Some(most) = max_length.filter(|most| length > *most as usize) {
        return Err(format!("`{name}` takes at most {most} characters"));
    }
    Ok(())
}

/// A single choice's value: one of its options, present unless optional.
fn one_of<'a>(
    name: &str,
    given: Option<&str>,
    required: Option<bool>,
    mut options: impl Iterator<Item = &'a str>,
) -> Result<(), String> {
    match given.filter(|given| !given.is_empty()) {
        None => (required != Some(true))
            .then_some(())
            .ok_or_else(|| format!("`{name}` needs a selection")),
        Some(given) if options.any(|option| option == given) => Ok(()),
        Some(_) => Err(format!("`{name}` is not one of its options")),
    }
}
