use super::*;
use crate::adapter::skills::front_matter;
use crate::adapter::{ConfigLevel, Hindrance};
use crate::test_support::ScratchDir;

fn command(name: &str) -> FoundCommand {
    FoundCommand {
        name: name.to_string(),
        description: Some(format!("Does \"{name}\": all")),
        text: format!("Text of {name} $0"),
        reading: "1. Fill it in.".to_string(),
        level: ConfigLevel::User,
        hindrance: None,
    }
}

/// Each is a skill file of its name and description with what to do and the text, only the user's to
/// invoke; those of an earlier plan are gone.
#[test]
fn a_command_is_written_as_a_skill_only_the_user_invokes() {
    let scratch = ScratchDir::new("codex-commands");
    let dir = scratch.join("commands");
    skills(vec![command("a"), command("b")], &dir);
    let given = skills(vec![command("web:check")], &dir);
    assert!(!dir.join("2").exists());
    let [skill] = &given[..] else {
        panic!("one skill: {given:?}")
    };
    assert!(skill.user_only && skill.unusable.is_none());
    assert_eq!(skill.kind, SkippedItemKind::Command);
    assert_eq!(skill.skill.name, "web:check");
    let text = std::fs::read_to_string(skill.skill.skill_file()).unwrap();
    let (entries, body) = front_matter(&text).unwrap();
    assert_eq!(entries.len(), 2);
    assert!(text.contains("name: \"web:check\"\n"));
    assert!(text.contains(r#"description: "Does \"web:check\": all""#));
    assert!(body.contains("after `$web:check` in that message"));
    assert!(body.ends_with("1. Fill it in.\n\n---\n\nText of web:check $0\n"));
}

/// A character Codex stops reading a name at gives way to `-`; a name nothing is left of is told of.
#[test]
fn a_name_codex_cannot_read_is_changed_or_told_of() {
    assert_eq!(callable("speckit.plan").as_deref(), Some("speckit-plan"));
    assert_eq!(callable("kit:my cmd").as_deref(), Some("kit:my-cmd"));
    assert_eq!(callable("a_b-c:7up").as_deref(), Some("a_b-c:7up"));
    assert_eq!(callable("kit:日本"), None);
    let scratch = ScratchDir::new("codex-command-names");
    let given = skills(vec![command("a.b"), command("日本")], &scratch.join("c"));
    assert_eq!(given[0].skill.name, "a-b");
    let text = std::fs::read_to_string(given[0].skill.skill_file()).unwrap();
    assert!(text.contains("the command `a.b` by writing `$a-b`"));
    assert_eq!(given[1].skill.name, "日本");
    assert_eq!(given[1].unusable, Some((SkipReason::NameUnusable, None)));
}

/// One that relies on what Codex does not do is told of, and nothing is written for it.
#[test]
fn a_command_codex_cannot_run_is_not_written() {
    let scratch = ScratchDir::new("codex-command-hindered");
    let hindered = FoundCommand {
        hindrance: Some(Hindrance::RunsCommands),
        ..command("a")
    };
    let given = skills(vec![hindered], &scratch.join("c"));
    assert_eq!(given[0].unusable, Some((SkipReason::RunsCommands, None)));
    assert!(!given[0].skill.dir.exists());
}
