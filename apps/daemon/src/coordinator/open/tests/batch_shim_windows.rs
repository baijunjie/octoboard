//! Opening Claude Code on Windows where the `claude` on the `PATH` is a batch shim (`claude.cmd`,
//! as an npm install of it leaves), run for real over a native stand-in behind the shim: Octoboard's
//! additions pass the role text, whose line breaks a command `cmd` runs cannot hold, so the session
//! starts as the CLI does in a plain terminal and says why, instead of failing at the spawn. Where
//! the shim is npm's for the Claude Code package, which ships the native program the shim starts,
//! that program is started in the shim's place and the session keeps the additions.

use super::*;
use crate::coordinator::lifecycle::archive_session;
use crate::env_shell::LaunchEnv;
use crate::test_support::fixture::Steps;
use std::collections::HashMap;

/// The shell environment whose `PATH` holds `claude.cmd`, a shim that starts a native stand-in with
/// the arguments it was given: one in no package layout the daemon knows
/// ([`ShimmedClaude::in_front_of_stand_in`]), or the program of npm's package for Claude Code
/// ([`ShimmedClaude::npm_package`]).
struct ShimmedClaude {
    env: HashMap<String, String>,
}

impl ShimmedClaude {
    fn in_front_of_stand_in(dir: &std::path::Path) -> Self {
        let bin = dir.join("bin");
        std::fs::create_dir_all(&bin).unwrap();
        let binary = AgentId::CLAUDE.descriptor().binary;
        let program = format!("{binary}-program");
        let env = crate::test_support::fake_native_agent(
            &bin,
            &program,
            Steps::new().raw_input().record_input(&dir.join("heard")),
        );
        std::fs::write(
            bin.join(format!("{binary}.cmd")),
            format!("@\"%~dp0{program}.exe\" %*\r\n"),
        )
        .unwrap();
        Self { env }
    }

    /// The environment an `npm install --global` of `@anthropic-ai/claude-code` leaves under
    /// `dir/prefix`: `claude.cmd`, the shim npm writes, beside the package, whose `package.json`
    /// names `bin/claude.exe` as the `claude` command, which here is the native stand-in.
    fn npm_package(dir: &std::path::Path) -> Self {
        let prefix = dir.join("prefix");
        let package = prefix.join(r"node_modules\@anthropic-ai\claude-code");
        std::fs::create_dir_all(package.join("bin")).unwrap();
        std::fs::write(
            package.join("package.json"),
            r#"{"name": "@anthropic-ai/claude-code", "bin": {"claude": "bin/claude.exe"}}"#,
        )
        .unwrap();
        let mut env = crate::test_support::fake_native_agent(
            &package.join("bin"),
            AgentId::CLAUDE.descriptor().binary,
            Steps::new().raw_input().record_input(&dir.join("heard")),
        );
        let system = std::path::PathBuf::from(&env["SystemRoot"]);
        let path = std::env::join_paths([prefix.clone(), system.join("System32"), system])
            .expect("a PATH");
        env.insert("PATH".to_string(), path.to_string_lossy().into_owned());
        std::fs::write(
            prefix.join("claude.cmd"),
            "@ECHO off\r\nSETLOCAL\r\nSET dp0=%~dp0\r\n\
             \"%dp0%\\node_modules\\@anthropic-ai\\claude-code\\bin\\claude.exe\" %*\r\n",
        )
        .unwrap();
        Self { env }
    }

    /// The launch of `term::launch` on this environment.
    fn launch(&self) -> impl FnOnce(term::LaunchRequest) -> Result<term::Launch> + Send + 'static {
        let env = self.env.clone();
        move |mut request| {
            request.preresolved_shell_env = Some(LaunchEnv::captured(env));
            term::launch(request)
        }
    }
}

/// The standing notices the record a client receives of the session `id` holds.
fn standing_notices(state: &Arc<AppState>, id: &str) -> Vec<crate::protocol::StandingNotice> {
    state
        .wire_session(state.session_record(id).unwrap())
        .standing_notices
}

/// Asserts the session carries the standing `launch_enhancements_unavailable` naming Claude Code
/// and the shim.
fn assert_told_of_the_shim(state: &Arc<AppState>, id: &str) {
    let notices = standing_notices(state, id);
    let unavailable: Vec<_> = notices
        .iter()
        .filter(|notice| notice.code == notice_code::LAUNCH_ENHANCEMENTS_UNAVAILABLE.as_str())
        .collect();
    assert_eq!(unavailable.len(), 1, "{notices:?}");
    assert_eq!(unavailable[0].params["agent"], AgentId::CLAUDE.label());
    assert!(
        // The path lookup gives the extension in the case `PATHEXT` spells it.
        unavailable[0].params["reason"]
            .to_lowercase()
            .contains("claude.cmd"),
        "{:?}",
        unavailable[0].params
    );
}

/// A Claude Code session opened through a batch shim starts, its process up behind the shim, with
/// the standing notice that it started without Octoboard's additions; before the fix the spawn
/// failed on the role text's line breaks and no session opened.
#[tokio::test(flavor = "multi_thread")]
async fn a_claude_session_through_a_batch_shim_opens_without_the_additions_and_says_so() {
    let (state, dir) = state_for_opening("coordinator-open-batch-shim");
    let shim = ShimmedClaude::in_front_of_stand_in(&dir);

    let opened = open_session_with(&state, open_request(), shim.launch())
        .await
        .expect("the session opens");

    assert_eq!(opened.agent, AgentId::CLAUDE);
    assert_eq!(
        state.session_record(&opened.id).unwrap().status,
        SessionStatus::Idle
    );
    assert!(state.live_session(&opened.id).is_some());
    assert_told_of_the_shim(&state, &opened.id);
    archive_session(&state, &opened.id).ok();
}

/// A Claude Code session opened through npm's shim of the package starts the native program the
/// package ships in the shim's place, so it keeps Octoboard's additions: no notice that it started
/// without them, which a launch through the shim itself carries. The stand-in takes no notice of
/// its arguments, so that the role text reached it is not observed here; the notice is the
/// launch's own record of which of the two ways it started.
#[tokio::test(flavor = "multi_thread")]
async fn a_claude_session_through_npms_shim_starts_the_package_program_with_the_additions() {
    let (state, dir) = state_for_opening("coordinator-open-npm-shim");
    let shim = ShimmedClaude::npm_package(&dir);

    let opened = open_session_with(&state, open_request(), shim.launch())
        .await
        .expect("the session opens");

    assert_eq!(opened.agent, AgentId::CLAUDE);
    assert_eq!(
        state.session_record(&opened.id).unwrap().status,
        SessionStatus::Idle
    );
    assert!(state.live_session(&opened.id).is_some());
    let notices = standing_notices(&state, &opened.id);
    assert!(
        notices
            .iter()
            .all(|notice| notice.code != notice_code::LAUNCH_ENHANCEMENTS_UNAVAILABLE.as_str()),
        "{notices:?}"
    );
    archive_session(&state, &opened.id).ok();
}
