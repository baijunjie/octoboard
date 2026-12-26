//! Fixtures the store's tests share.

use super::*;
use crate::protocol::{
    Account, AgentId, PerAgent, Project, ProjectAccount, ProjectSource, Session, SessionKind,
    Workspace,
};
use crate::test_support::{bare_session, ScratchFile};

pub(super) fn temp_db(name: &str) -> ScratchFile {
    ScratchFile::new(&format!("store-{name}"), "octoboard.db")
}

pub(super) fn workspace(
    claude: Option<&str>,
    codex: Option<&str>,
    grok: Option<&str>,
) -> Workspace {
    Workspace {
        id: "workspace-1".to_string(),
        name: "Workspace".to_string(),
        workdir: "/tmp/workspace-1".to_string(),
        default_agent: AgentId::CLAUDE,
        accounts: PerAgent::default()
            .with(AgentId::CLAUDE, claude.map(str::to_string))
            .with(AgentId::CODEX, codex.map(str::to_string))
            .with(AgentId::GROK, grok.map(str::to_string)),
        launch: Default::default(),
        icon: None,
        hub_session_prompt: None,
        created_at: 0,
        project_session_agent: None,
        project_session_launch: Default::default(),
        versions: Default::default(),
    }
}

pub(super) fn account(id: &str, agent: AgentId, config_dir: &str) -> Account {
    Account {
        id: id.to_string(),
        agent,
        name: format!("{id}-name"),
        config_dir: config_dir.to_string(),
        share_default_config: false,
        share_default_config_incomplete: false,
        disabled: false,
        versions: Default::default(),
    }
}

pub(super) fn session(config_dir: Option<&str>) -> Session {
    Session {
        title: "Hub".to_string(),
        config_dir: config_dir.map(str::to_string),
        ..bare_session("session-1", SessionKind::Hub)
    }
}

pub(super) fn project(consent: bool) -> Project {
    Project {
        id: "project-1".to_string(),
        workspace_id: "workspace-1".to_string(),
        host_id: LOCAL_HOST_ID.to_string(),
        name: "Project".to_string(),
        path: "/tmp/project-1".to_string(),
        default_agent: None,
        source: ProjectSource::Local,
        remote_url: None,
        accounts: Default::default(),
        launch: Default::default(),
        trust_consent: consent,
        pinned: false,
        tags: Vec::new(),
        description: None,
        git_workflow: Default::default(),
        versions: Default::default(),
    }
}

pub(super) fn named(id: &str) -> ProjectAccount {
    ProjectAccount::Account { id: id.to_string() }
}

/// A hub session to feed [`Store::insert_hub_session`]: a plain `kind: Hub` record
/// whose colour, ordinal and title that call is going to overwrite, distinguished only by `id`.
pub(super) fn hub_session(id: &str) -> Session {
    let mut built = session(None);
    built.id = id.to_string();
    built
}
