//! The guide a session reads up before it pushes a page (`page_guide`): the topics, each with its
//! prose and the schemas of the kinds of component it covers. A later kind of component adds its
//! schema to `crate::protocol` and a topic here, or its name to the `schemas` of one.

use serde_json::{json, Map, Value};

use crate::protocol::schema_named;

/// One topic of the guide.
pub(crate) struct Topic {
    pub name: &'static str,
    /// What the topic covers, as the tool's `topic` argument says.
    pub summary: &'static str,
    pub guide: &'static str,
    /// The kinds of component, and `page` for the page object, whose schemas it hands over.
    pub schemas: &'static [&'static str],
}

/// Every topic, in the order the tool lists them.
pub(crate) const TOPICS: &[Topic] = &[
    Topic {
        name: "pages",
        summary: "the page object, sections, Markdown, conditional display, what renders how, \
                  reading pages back (`list_pages`) and withdrawing them (`delete_pages`)",
        guide: PAGES,
        schemas: &["page", "section", "markdown"],
    },
    Topic {
        name: "forms",
        summary: "why a page takes no form, and asking the user with `ask_questions` instead",
        guide: FORMS,
        schemas: &[],
    },
    Topic {
        name: "report-components",
        summary:
            "columns, tabs, dividers, callouts, key-value lists, stats, code, diffs, copyable text \
                  and tables for a visual report",
        guide: REPORT_COMPONENTS,
        schemas: &[
            "columns",
            "tabs",
            "divider",
            "callout",
            "key_values",
            "stat",
            "code",
            "diff",
            "copyable",
            "table",
        ],
    },
    Topic {
        name: "charts",
        summary: "the chart component: which part of an ECharts option it takes, and how it is \
                  drawn",
        guide: CHARTS,
        schemas: &["chart"],
    },
];

const PAGES: &str = "\
# Pages

A page is a JSON object with an optional `title` and a `body`, the components shown top to bottom. \
`show_page` takes those two properties as its arguments. Every component is an object whose `type` \
names its kind and which carries that kind's properties; a property the kind does not list is \
refused. A page that breaks the schemas below is refused with the JSON path of the failing part \
(such as `body[2].children[0].options[1].value`) and the schema of that part's kind, and nothing is \
stored: correct the page and push it again.

A page is a report, read-only: it holds no input field, submit button or `choices`, and a page \
that holds one is refused. For UI review, feedback or other input, call `ask_questions` \
(see the `forms` topic).

To revise a report, call `show_page` again with the complete revised page. It gets a new id and \
the earlier page stays in the history.

## Kinds in this topic

- `section`: groups `children` (at least one component) under an optional `heading`.
- `markdown`: GitHub-flavoured Markdown in `text`: headings, emphasis, lists, tables, code, task \
lists, links, math.

Layout (columns, tabs, dividers) and the other blocks of a visual report (callouts, key-value \
lists, stats, code, diffs, copyable text, tables) are in the `report-components` topic. A chart is \
in the `charts` topic.

## Conditional display

Every component takes an optional `visible_when`, which shows it only while an input field holds \
a value. A page holds no input field, so it has no use on a page: leave it out.

## What renders how

The app draws the page with its own components, in the user's appearance and language, so there is \
no styling to give and no HTML to write: raw HTML in Markdown is shown as plain text. Nothing is loaded \
from the network: an inline image must have an image MIME type, such as `data:image/jpeg;base64,…`. \
An `application/octet-stream` URL shows only the description. A link opens in the user's system \
browser. Use reports for demos, comparisons and summaries that need no reply.

## Local images

On a `markdown` or `callout` block, use a Markdown image reference and bind its label to a file, e.g.
`{\"type\":\"markdown\",\"text\":\"![Build screenshot][shot]\",\"image_files\":{\"shot\":\"screenshots/build.png\"}}`.
Each label is local to that block (1–64 lowercase ASCII letters, digits, hyphens or underscores).
An absolute path, or one starting with `~/`, can name a file anywhere on this machine, such as your
own temporary or scratch directory. A relative path starts at this session's working directory: the
project directory for a project session, or the console's own directory for a console session. That
is not your shell's current directory: when you work in a worktree, name its files by absolute path.
The daemon identifies PNG, JPEG, GIF, WebP, BMP, ICO, AVIF and SVG from the file contents and embeds
a snapshot when the page is pushed.
Symbolic links are followed. A file reached through a network or device path is refused. A file
under a shared temporary directory such as `/tmp` is accepted only when it, and every folder below
that directory leading to it, belongs to you and only you can write to it. A page can attach up to
30 files and the expanded page must fit in a 2 MiB MCP request. A failed attachment refuses the
entire page. Reading the page back returns self-contained Markdown. A Markdown path alone loads
nothing.

## Lifetime, reading back and withdrawing

Every page is kept, and the user can page back through earlier ones, until this session is bound to \
a project session or handed to one, which withdraws them all.

`list_pages` lists the pages you pushed, oldest first, with their ids; name a `page` to read that \
one back in full, its content and its `submission` (what a form on a page stored before pages \
became read-only was submitted with, `null` otherwise). Use it to find the id of an earlier page, \
or to build on what an earlier page showed. A page read back with a form cannot be pushed again \
as it is. `delete_pages` withdraws pages you pushed, named by id or `all: true`, from the user's \
panel for good.";

const FORMS: &str = "\
# Forms

A page takes no form: it is a report, and the user cannot answer it. A page holding an input field \
(`text`, `textarea`, `number`, `date`, `time`, `datetime`, `radio`, `select`, `checkboxes`, \
`toggle`, `slider`) or a submitter (`submit`, `choices`) is refused.

To ask the user anything, call `ask_questions`. Its questions show in the Questions card, one to a \
page, and each holds one or more fields of the same kinds, with the same checks; the answers come \
back to you as a message. Put a decision with options in a choice question of its own, and related \
values to fill in together in one question. What several submit buttons or a `choices` row would \
have asked (approve or reject, say) is one single-choice question. Read the tool's description for \
its schema. For UI review, attach the relevant screenshots to each question, keeping before \
and after views together. Use a `textarea` for feedback or a `choice` with a note for a decision.";

const REPORT_COMPONENTS: &str = "\
# Report components

What a visual report shows beyond Markdown. They sit anywhere in the body. Each is drawn in the \
app's own style and colours, in light and dark alike.

A page's title and headings, and the labels, titles, captions, keys, values and cells below, take a \
small part of Markdown: bold, italic, strikethrough, inline code and links (a tab's name and a \
column's header show a link as its text). A string `value` of `key_values` also keeps its line breaks \
and shows lists. Anything else, such as a heading or an image, shows as typed. The content of a \
`code`, a `diff` and a `copyable` is never read as Markdown.

## Layout

- `columns`: its `children` side by side, each child one column, 2 to 4 of them; a column of \
several components is a `section`. Where the panel is narrow the columns stack one above the other, \
so do not rely on them being beside each other.
- `tabs`: `tabs` is a list (at least two) of `{ \"label\", \"children\" }`, one shown at a time, the \
first at the start.
- `divider`: a thin rule between blocks, usable anywhere a component is; an optional `label` is \
shown on the rule.

## Content

- `callout`: a highlighted note; `text` is Markdown (including local `image_files` as in the pages topic), `title` an optional bold line above it, and \
`tone` one of `info` (the default), `success`, `warning`, `danger`, which sets its colour and icon.
- `key_values`: `items`, a list of `{ \"key\", \"value\" }`, the value a string, number or boolean.
- `stat`: one figure; `label`, `value` (a number, or a string carrying its unit, such as \
`\"4.2 s\"`), and optionally `change` (as shown, such as `\"+12%\"`), `trend` (`up`, `down`, `flat`, \
drawn as an arrow) and `sentiment` (`positive`, `negative`, `neutral`, the default, its colour). \
Several stats in a `columns` make a row of figures.
- `code`: `code` highlighted for `language`, with an optional `label` such as a file name, and a \
button that copies the code.
- `diff`: `diff`, a unified diff as `git diff` prints it, its added and removed lines marked, with an \
optional `label` and a button that copies it.
- `copyable`: `text` with a button that copies exactly that text and tells the user it was \
copied; an optional `label` above it, and `monospace` (true by default; false for prose). Use it \
for something the user is to paste elsewhere: a command, an address, a token.

## Tables

`table` takes `columns`, a list of `{ \"label\", \"align\"? }`, and `rows`, each an array of one \
plain value per column in the columns' order: a string, a number, a boolean, or `null` for an empty \
cell. A row with a cell too many or too few is refused. `align` is `start` or `end`; left out, a \
column of numbers sits at the end. `caption` names the table above it. The user can sort it by any \
column (numbers by value, text in the user's language's order) and filter its rows by the text in \
them; `sortable: false` or `filterable: false` turns either off. Send the rows in the order you want \
them read first: that order is kept until the user sorts.";

const CHARTS: &str = "\
# Charts

A `chart` draws an interactive chart with ECharts, inside the page: the user can hover for a \
tooltip, turn series on and off from the legend and, where you add a `dataZoom`, zoom. Its \
`option` is an ECharts option, but only the part of one that the schema below lists: any other \
property is refused with its path, and nothing is stored. `height` sets the height in pixels \
(160 to 720, 320 when left out); the width is the page's. Give `summary`, a sentence saying what \
the chart shows: a screen reader announces it in place of the drawing (the title's text when left \
out).

## The subset

- `series` (required): `line`, `bar`, `pie`, `scatter`, `radar`, `heatmap`, `funnel` and `gauge`, \
each with its `name` and `data`, and options such as `stack`, `smooth`, `areaStyle`, `label`, \
`radius` or `roseType`.
- `xAxis` and `yAxis` for `line`, `bar`, `scatter` and `heatmap`: `category` (names in `data`), \
`value`, `time` or `log`. A horizontal bar chart puts the `category` axis on `yAxis`.
- `radar` for `radar` series (its `indicator` spokes), `visualMap` for a `heatmap`, `grid`, \
`title`, `legend`, `tooltip` (`trigger`: `item` or `axis`) and `dataZoom`.

Not in the subset, so refused: every colour, font, background and style (the app draws a chart in \
its own palette, in light and dark, so a series' colour follows its order); every `formatter`, \
`rich` text and HTML tooltip (nothing in a chart renders as HTML: every string you give is drawn as \
plain text, with the marks of bold, inline code and the like taken off); anything that loads or opens an address \
(images, `link`); `dataset`, `toolbox`, `graphic`, `geo` and maps. Put numbers in the units you want \
shown, and name the unit in the axis `name` or the series `name`.

Every series names its `type`. A series on axes needs both `xAxis` and `yAxis`, and the two it is \
drawn on (`xAxisIndex` and `yAxisIndex`, the first of each when left out) must be in the same \
`grid`. A `radar` series needs `radar`, with its `indicator`. A `heatmap` needs a `visualMap`, and \
both its axes must be `\"type\": \"category\"`. Every `xAxisIndex`, `yAxisIndex`, `radarIndex`, \
`gridIndex` and `seriesIndex` must name one the option has. Otherwise the page is refused.

## Example

    { \"type\": \"chart\", \"summary\": \"Weekly builds: passes rose from 12 to 30 while failures stayed under 5.\",
      \"option\": {
        \"title\": { \"text\": \"Builds per week\" },
        \"tooltip\": { \"trigger\": \"axis\" },
        \"legend\": {},
        \"xAxis\": { \"type\": \"category\", \"data\": [\"W1\", \"W2\", \"W3\", \"W4\"] },
        \"yAxis\": { \"type\": \"value\", \"name\": \"Builds\" },
        \"series\": [
          { \"type\": \"bar\", \"name\": \"Passed\", \"stack\": \"all\", \"data\": [12, 18, 25, 30] },
          { \"type\": \"bar\", \"name\": \"Failed\", \"stack\": \"all\", \"data\": [4, 3, 5, 2] }
        ] } }";

/// Why a page takes no decision questions and what to do instead, where `tool` is the caller's own
/// name of `ask_questions`.
pub(crate) fn questions_moved(tool: &str) -> String {
    format!(
        "a page holds no decision questions; ask them with `{tool}`, which shows them in the \
         Questions card and returns the answers as a message"
    )
}

/// Why a page takes no input field or submitter and what to do instead, where `tool` is the
/// caller's own name of `ask_questions`.
pub(crate) fn forms_moved(tool: &str) -> String {
    format!(
        "a page is a report and takes no input: ask the user with `{tool}`, whose questions hold \
         the same input fields and come back as a message; what several buttons asked is a choice"
    )
}

/// The topic called `name`.
pub(crate) fn topic(name: &str) -> Option<&'static Topic> {
    TOPICS.iter().find(|topic| topic.name == name)
}

/// The input schema also covers the file bindings consumed before storage.
pub(crate) fn input_schema(name: &str) -> Option<Value> {
    let mut schema = schema_named(name)?;
    if matches!(name, "markdown" | "callout") {
        schema["properties"]["image_files"] = json!({
                "type": "object",
                "minProperties": 1,
                "maxProperties": 30,
                "propertyNames": { "pattern": "^[a-z0-9_-]{1,64}$" },
                "additionalProperties": { "type": "string", "minLength": 1 },
                "description": "Markdown image reference labels mapped to local image files. Use ![description][label] in this block's text; show_page embeds the file at publication.",
        });
    }
    Some(schema)
}

/// What `page_guide` answers for `topic`: its prose and the schema of each kind it covers, by name.
pub(crate) fn read(topic: &Topic) -> Value {
    let schemas: Map<String, Value> = topic
        .schemas
        .iter()
        .filter_map(|name| input_schema(name).map(|schema| ((*name).to_string(), schema)))
        .collect();
    json!({ "topic": topic.name, "guide": topic.guide, "schemas": schemas })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::protocol::SessionKind;
    use crate::protocol::{kind_names, FORM_KINDS};
    use crate::session_tools::catalogue::tool_by_name;

    /// Every kind of component a page takes, and the page object, has its schema in exactly one
    /// topic, and each topic's prose names the kinds whose schemas it hands over, so a new kind
    /// cannot be left out of the guide. The kinds of a form are in none, and the `forms` topic
    /// names each as refused.
    #[test]
    fn every_kind_is_covered_by_one_topic() {
        for name in kind_names().chain(["page"]) {
            let covering: Vec<&str> = TOPICS
                .iter()
                .filter(|topic| topic.schemas.contains(&name))
                .map(|topic| topic.name)
                .collect();
            let wanted = usize::from(!FORM_KINDS.contains(&name));
            assert_eq!(covering.len(), wanted, "{name}: {covering:?}");
        }
        let forms = topic("forms").unwrap().guide;
        for name in FORM_KINDS {
            assert!(kind_names().any(|kind| kind == name), "{name}");
            assert!(forms.contains(&format!("`{name}`")), "{name}");
        }
        for topic in TOPICS {
            for name in topic.schemas.iter().filter(|name| **name != "page") {
                assert!(
                    topic.guide.contains(&format!("`{name}`")),
                    "the `{}` topic does not describe `{name}`",
                    topic.name
                );
            }
        }
    }

    /// A topic answers with its prose and the schema of each kind it covers, by name.
    #[test]
    fn a_topic_answers_with_its_guide_and_schemas() {
        let pages = read(topic("pages").unwrap());
        assert_eq!(pages["topic"], "pages");
        assert!(pages["guide"].as_str().unwrap().contains("read-only"));
        let schemas = pages["schemas"].as_object().unwrap();
        assert_eq!(
            schemas.keys().collect::<Vec<_>>(),
            ["page", "section", "markdown"]
        );
        assert_eq!(
            schemas["markdown"]["properties"]["type"]["const"],
            "markdown"
        );

        let forms = read(topic("forms").unwrap());
        let guide = forms["guide"].as_str().unwrap();
        assert!(guide.contains("call `ask_questions`"));
        assert!(guide.contains("single-choice question"));
        assert!(forms["schemas"].as_object().unwrap().is_empty());

        let report = read(topic("report-components").unwrap());
        assert_eq!(report["schemas"].as_object().unwrap().len(), 10);
        assert_eq!(
            report["schemas"]["table"]["properties"]["type"]["const"],
            "table"
        );

        let charts = read(topic("charts").unwrap());
        assert!(charts["guide"].as_str().unwrap().contains("formatter"));
        assert_eq!(
            charts["schemas"]
                .as_object()
                .unwrap()
                .keys()
                .collect::<Vec<_>>(),
            ["chart"]
        );
    }

    /// The `pages` topic covers the report panel's other tools, which the role descriptions and
    /// the console instructions name only alongside `page_guide`.
    #[test]
    fn the_pages_topic_covers_reading_back_and_withdrawing() {
        let guide = topic("pages").unwrap().guide;
        assert!(guide.contains("`list_pages` lists the pages you pushed"));
        assert!(guide.contains("`delete_pages` withdraws pages you pushed"));
        assert!(!guide.contains("accepts a submission"));
    }

    /// Only the `pages` and `forms` topics speak of forms, to say a page takes none and where input
    /// goes: the guide of the components of a report and the one of charts say nothing of inputs,
    /// submitters or submissions. That no topic hands over an input kind's schema is
    /// `every_kind_is_covered_by_one_topic`'s.
    #[test]
    fn only_the_pages_and_forms_topics_speak_of_forms() {
        for name in ["report-components", "charts"] {
            let guide = topic(name).unwrap().guide.to_lowercase();
            for word in [
                "submit",
                "submission",
                "a form",
                "forms",
                "input field",
                "visible_when",
            ] {
                assert!(
                    !guide.contains(word),
                    "the `{name}` topic mentions {word:?}"
                );
            }
        }
        let pages = topic("pages").unwrap().guide;
        assert!(pages.contains("ask_questions") && pages.contains("`forms`"));
        let forms = topic("forms").unwrap().guide;
        assert!(forms.contains("ask_questions"));
    }

    #[test]
    fn report_tools_direct_ui_review_to_questions() {
        let pages = topic("pages").unwrap().guide;
        let forms = topic("forms").unwrap().guide;
        assert!(forms.contains("attach the relevant screenshots to each question"));
        let show = tool_by_name(SessionKind::Console, false, "show_page").unwrap();
        for text in [pages, show.description] {
            assert!(text.contains("need no reply"));
            assert!(text.contains("UI review"));
            assert!(text.contains("`ask_questions`"));
        }
    }

    /// The tool's description and its `topic` argument name every topic.
    #[test]
    fn the_tool_names_every_topic() {
        let tool = tool_by_name(SessionKind::Console, false, "page_guide").unwrap();
        let schema = (tool.schema)();
        let listed = schema["properties"]["topic"]["enum"].as_array().unwrap();
        assert_eq!(listed.len(), TOPICS.len());
        for topic in TOPICS {
            assert!(tool.description.contains(topic.name), "{}", topic.name);
            assert!(listed.contains(&json!(topic.name)));
        }
        assert_eq!(schema["required"], json!(["topic"]));
    }
}
