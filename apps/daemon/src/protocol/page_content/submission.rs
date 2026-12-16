//! What a form on a page may be submitted with.

use std::collections::BTreeSet;

use serde_json::Value;

use super::rules::{gather, Question};
use super::{PageContent, Submission, SubmittedValue, VisibleEquals, VisibleWhen, QUESTION_OTHER};

/// A submission is an object whose keys are the page's fields and submitters, with a string, a
/// number, a boolean or an array of strings for each. The pairs stay in the order sent. A page
/// with no submitter has no form, so nothing can be submitted from it.
pub(super) fn check_submission(content: &PageContent, data: &Value) -> Result<Submission, String> {
    let names = gather(content).map_err(|error| error.to_string())?;
    if !names.has_submitter {
        return Err("this page has no form: it has no `submit` or `choices`".to_string());
    }
    let Some(fields) = data.as_object() else {
        return Err("the submission must be an object of field values".to_string());
    };
    for (key, value) in fields {
        if !names.inputs.contains_key(key.as_str()) && !names.submitters.contains_key(key.as_str())
        {
            let known: Vec<String> = names
                .inputs
                .keys()
                .chain(names.submitters.keys())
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
    for question in names.questions {
        check_question(&question, fields)?;
    }
    Ok(fields.clone())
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
    if question
        .condition
        .is_some_and(|when| !matches_condition(when, fields, fields.contains_key(name)))
    {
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
