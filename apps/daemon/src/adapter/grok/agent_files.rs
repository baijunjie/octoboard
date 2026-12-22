//! Which of Claude Code's agent files Grok Build loads as they are. Claude Code reads front matter
//! tolerantly, while Grok Build takes it only as strict YAML with values of the types it expects, and
//! drops the whole agent otherwise without a word (1.0.92, measured: `docs/agent-cli-reference.md`,
//! "Agents"): a description holding `: `, `skills` as one line of names or an effort in capitals is
//! enough.
//!
//! [`loads`] errs on the side of no: it accepts the plain forms that are YAML beyond doubt. An agent it
//! turns down is given another way, while one wrongly accepted would be missing from the session.

/// The efforts Grok takes in a file, spelt so.
const EFFORTS: [&str; 5] = ["low", "medium", "high", "xhigh", "max"];

/// Whether Grok Build loads an agent file of the text `text`.
pub(super) fn loads(text: &str) -> bool {
    let mut lines = text.trim_start_matches('\u{feff}').lines();
    if lines.next() != Some("---") {
        return false;
    }
    let mut block = Vec::new();
    loop {
        match lines.next() {
            Some("---") => break,
            // Where Grok takes the front matter to end was not measured for one within a value.
            Some(line) if line.contains("---") => return false,
            Some(line) => block.push(line),
            None => return false,
        }
    }
    let Some(entries) = entries(&block) else {
        return false;
    };
    let mut seen = std::collections::HashSet::new();
    let states = |key: &str| entries.iter().any(|entry| entry.key == key);
    entries
        .iter()
        .all(|entry| seen.insert(entry.key) && entry.is_taken())
        && states("name")
        && states("description")
}

/// A top-level key with what follows it on its line and the lines below that belong to it.
struct Entry<'a> {
    key: &'a str,
    value: &'a str,
    below: Vec<&'a str>,
}

/// The entries of a front matter; `None` where a line belongs to none.
fn entries<'a>(block: &[&'a str]) -> Option<Vec<Entry<'a>>> {
    let mut entries: Vec<Entry<'a>> = Vec::new();
    for line in block {
        if line.contains('\t') {
            return None;
        }
        if line.trim().is_empty() || line.starts_with(' ') || line.starts_with("- ") {
            entries.last_mut()?.below.push(line);
            continue;
        }
        let (key, value) = line.split_once(':')?;
        let plain = |c: char| c.is_ascii_alphanumeric() || c == '-' || c == '_';
        if key.is_empty()
            || !key.chars().all(plain)
            || !(value.is_empty() || value.starts_with(' '))
        {
            return None;
        }
        entries.push(Entry {
            key,
            value: value.trim(),
            below: Vec::new(),
        });
    }
    Some(entries)
}

impl Entry<'_> {
    /// Whether the entry is YAML of the type Grok expects of its key.
    fn is_taken(&self) -> bool {
        let one_line = self.below.iter().all(|line| line.trim().is_empty());
        let one_of = |values: &[&str]| one_line && values.contains(&self.value);
        match self.key {
            "name" => one_line && is_text(self.value),
            "description" => (one_line && is_text(self.value)) || self.is_block_text(),
            "model" => one_line && (self.value.is_empty() || is_text(self.value)),
            "effort" => self.is_nothing() || one_of(&EFFORTS),
            "tools" | "disallowedTools" => {
                self.is_nothing() || (one_line && is_scalar(self.value)) || self.is_list()
            }
            "skills" | "mcpServers" => self.is_nothing() || self.is_list(),
            "maxTurns" => one_line && self.value.parse::<u32>().is_ok(),
            "permissionMode" => one_of(&[
                "default",
                "acceptEdits",
                "dontAsk",
                "bypassPermissions",
                "plan",
            ]),
            "background" => one_of(&["true", "false"]),
            "isolation" => one_of(&["worktree"]),
            "memory" => one_of(&["user", "project", "local"]),
            "hooks" => one_of(&["{}"]) || (self.value.is_empty() && self.is_plain_tree()),
            _ => one_line && is_scalar(self.value),
        }
    }

    fn is_nothing(&self) -> bool {
        self.value.is_empty() && self.below.iter().all(|line| line.trim().is_empty())
    }

    /// A list of plain names, one to a line or in brackets on the key's.
    fn is_list(&self) -> bool {
        let is_name = |name: &str| {
            let plain = |c: char| c.is_ascii_alphanumeric() || "_-.".contains(c);
            !name.is_empty()
                && name.starts_with(|c: char| c.is_ascii_alphabetic())
                && name.chars().all(plain)
        };
        if self.value.is_empty() {
            let mut lines = self.below.iter().filter(|line| !line.trim().is_empty());
            let indent = self.below.first().map_or(0, |line| indent(line));
            return lines.all(|line| {
                indent == self::indent(line)
                    && line
                        .trim()
                        .strip_prefix("- ")
                        .is_some_and(|name| is_name(name.trim()))
            });
        }
        let inner = self
            .value
            .strip_prefix('[')
            .and_then(|rest| rest.strip_suffix(']'));
        self.below.is_empty()
            && inner.is_some_and(|inner| inner.split(',').all(|name| is_name(name.trim())))
    }

    /// A text in lines below its key, folded or kept.
    fn is_block_text(&self) -> bool {
        let mut lines = self.below.iter().filter(|line| !line.trim().is_empty());
        let Some(first) = lines.next().map(|line| indent(line)) else {
            return false;
        };
        [">", "|", ">-", "|-", ">+", "|+"].contains(&self.value)
            && first > 0
            && lines.all(|line| indent(line) >= first)
    }

    /// Keys and items one inside the other, two spaces a level, each value on its key's line.
    fn is_plain_tree(&self) -> bool {
        // The columns the keys of the levels open above the line start at, each with whether the level
        // is an item's; a further one opens only after a key without a value.
        let mut open: Vec<(usize, bool)> = Vec::new();
        let mut opens = true;
        !self.is_nothing()
            && self
                .below
                .iter()
                .filter(|line| !line.trim().is_empty())
                .all(|line| {
                    let dash = indent(line);
                    let item = line.trim_start().strip_prefix("- ");
                    let column = dash + if item.is_some() { 2 } else { 0 };
                    let deepest = open.last().map_or(0, |(column, _)| *column);
                    if column > deepest {
                        if !opens || column - deepest > 4 {
                            return false;
                        }
                        open.push((column, item.is_some()));
                    } else {
                        open.retain(|(level, _)| *level <= column);
                        let level = open.last().copied();
                        if level
                            .is_none_or(|(at, items)| at != column || (item.is_some() && !items))
                        {
                            return false;
                        }
                    }
                    let text = item.unwrap_or(line.trim_start());
                    let Some((key, value)) = text.split_once(':') else {
                        return false;
                    };
                    let value = value.trim();
                    opens = value.is_empty();
                    !key.is_empty()
                        && key.chars().all(|c| c.is_ascii_alphanumeric())
                        && (opens || is_scalar(value))
                })
    }
}

fn indent(line: &str) -> usize {
    line.len() - line.trim_start_matches(' ').len()
}

/// Whether `value` is one YAML scalar on one line, plain or quoted.
fn is_scalar(value: &str) -> bool {
    if let Some(rest) = value.strip_prefix('"') {
        return is_double_quoted(rest);
    }
    if let Some(rest) = value.strip_prefix('\'') {
        let inner = rest.strip_suffix('\'');
        return inner.is_some_and(|inner| !inner.replace("''", "").contains('\''));
    }
    let safe_start = value
        .chars()
        .next()
        .is_some_and(|c| c.is_alphanumeric() || c == '<' || c == '(');
    safe_start && !value.contains(": ") && !value.ends_with(':')
}

/// Whether `value` is a scalar that no YAML reader takes for anything but a text: not for a number, a
/// date, a truth value or nothing.
fn is_text(value: &str) -> bool {
    const OTHERS: [&str; 9] = ["true", "false", "yes", "no", "on", "off", "y", "n", "null"];
    let plain = value.split(" #").next().unwrap_or(value).trim();
    let is_quoted = value.starts_with(['"', '\'']);
    let may_be_number = plain.starts_with(|c: char| c.is_numeric())
        && !(plain.contains(' ') && plain.contains(|c: char| c.is_alphabetic()));
    is_scalar(value)
        && (is_quoted || !(may_be_number || OTHERS.contains(&plain.to_lowercase().as_str())))
}

/// Whether `rest`, what follows an opening double quote, ends with the closing one and holds only
/// escapes every YAML reader knows.
fn is_double_quoted(rest: &str) -> bool {
    let mut chars = rest.chars();
    while let Some(c) = chars.next() {
        match c {
            '"' => return chars.next().is_none(),
            '\\' if !chars
                .next()
                .is_some_and(|escaped| "\\\"nrt/".contains(escaped)) =>
            {
                return false;
            }
            _ => {}
        }
    }
    false
}

#[cfg(test)]
mod tests;
