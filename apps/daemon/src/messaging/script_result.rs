//! What a session a scheduled task starts is told of the task's script: the block that follows the
//! task's prompt in the session's first task, with the whole of each output tail the run's record
//! keeps. A first task can be of any length: a provider whose command line has no room for it
//! gives it as the session's first message instead (`crate::adapter::place_first_task`).

use crate::protocol::{ScriptEnd, ScriptOutcome, SCRIPT_OUTPUT_TAIL_BYTES};

/// The heading of the block that tells a session of its task's script's result. It follows the
/// task's prompt, which is the user's own text and what the first task begins with, so it is no
/// opening of Octoboard's that `records::history::from_octoboard` would tell the message by.
pub(crate) const RESULT_HEADING: &str =
    "--- Result of the script this task ran before starting this session ---";

/// `prompt` followed by what `script` came to.
pub(crate) fn prompt_with_result(prompt: &str, script: &ScriptOutcome) -> String {
    let code = match &script.end {
        ScriptEnd::Exited { code: Some(code) } => code.to_string(),
        _ => "none (the script was ended by a signal)".to_string(),
    };
    format!(
        "{prompt}\n\n{RESULT_HEADING}\nExit code: {code}\n{}\n{}",
        stream("Standard output", &script.stdout_tail, script.stdout_cut),
        stream("Standard error", &script.stderr_tail, script.stderr_cut),
    )
}

/// One stream's label and text, the label saying where the run's record cut earlier output
/// (`was_cut`).
fn stream(name: &str, tail: &str, was_cut: bool) -> String {
    let text = tail.trim_end();
    let note = if was_cut {
        format!(
            " (the last {} KB; earlier output was cut)",
            SCRIPT_OUTPUT_TAIL_BYTES / 1024
        )
    } else {
        String::new()
    };
    let text = if text.is_empty() { "(empty)" } else { text };
    format!("{name}{note}:\n{text}")
}

#[cfg(test)]
mod tests {
    use super::*;

    fn outcome(code: Option<i32>, stdout: &str, stderr: &str) -> ScriptOutcome {
        ScriptOutcome {
            end: ScriptEnd::Exited { code },
            stdout_tail: stdout.to_string(),
            stderr_tail: stderr.to_string(),
            stdout_cut: false,
            stderr_cut: false,
            condition_held: true,
        }
    }

    #[test]
    fn the_block_gives_the_exit_code_and_both_tails() {
        assert_eq!(
            prompt_with_result("Do it", &outcome(Some(2), "found\n", "broke\n")),
            "Do it\n\n\
             --- Result of the script this task ran before starting this session ---\n\
             Exit code: 2\n\
             Standard output:\nfound\n\
             Standard error:\nbroke"
        );
    }

    #[test]
    fn the_block_names_a_signal_empty_streams_and_a_cut_of_the_record() {
        let outcome = ScriptOutcome {
            stderr_cut: true,
            ..outcome(None, "", "tail\n")
        };
        assert_eq!(
            prompt_with_result("Do it", &outcome),
            "Do it\n\n\
             --- Result of the script this task ran before starting this session ---\n\
             Exit code: none (the script was ended by a signal)\n\
             Standard output:\n(empty)\n\
             Standard error (the last 16 KB; earlier output was cut):\ntail"
        );
    }

    /// The tails the run's record keeps, the longest included, go into the first task whole and
    /// unchanged after a long prompt, nothing of either cut: a first task the command line has no
    /// room for is the session's first message instead.
    #[test]
    fn the_longest_tails_are_given_whole() {
        let stdout = format!("start-{}-end", "é".repeat(SCRIPT_OUTPUT_TAIL_BYTES / 2 - 5));
        let stderr = "\"".repeat(SCRIPT_OUTPUT_TAIL_BYTES);
        let outcome = ScriptOutcome {
            stdout_cut: true,
            stderr_cut: true,
            ..outcome(Some(1), &stdout, &stderr)
        };
        let prompt = "q".repeat(2_000);

        let text = prompt_with_result(&prompt, &outcome);

        assert!(text.starts_with(&format!("{prompt}\n\n{RESULT_HEADING}\nExit code: 1\n")));
        assert!(text.contains(&format!(
            "Standard output (the last 16 KB; earlier output was cut):\n{stdout}\n"
        )));
        assert!(text.ends_with(&format!(
            "Standard error (the last 16 KB; earlier output was cut):\n{stderr}"
        )));
    }
}
