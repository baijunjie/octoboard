//! Whether a session's conversation can still be resumed, and whether its records are there at all,
//! judged from the agent's own records in the session's account.

use std::path::Path;

use crate::adapter::provider;
use crate::hostfs::lexically_normalise;
use crate::protocol::{notice_code, Account, AgentId, Notice, Session};
use crate::providers::layout::layout;
use crate::records::locate::{
    account_roots, index_records_at, plausible_id, walk_records, Hints, Locator, Step,
};
use crate::records::removal::removable_record_paths;

/// The agent's id of the conversation a relaunch of this session resumes, or none when it has not
/// got one yet. Only a session that has had a turn has something to resume: without one the agent
/// stored no conversation, and resuming by id fails with "No conversation found" — so a launch
/// without an id opens a fresh conversation instead, in the same project and under the same
/// session. A switch relocates exactly the conversation a resume would ask for.
pub(crate) fn resumable_agent_session_id(session: &Session) -> Option<String> {
    if session.has_conversation {
        session.agent_session_id.clone()
    } else {
        None
    }
}

/// Whether finding `session`'s conversation record needs the shell snapshot: the default account
/// has no directory of its own, which is resolved from the environment.
pub(crate) fn record_needs_shell_env(session: &Session) -> bool {
    session.config_dir.is_none()
}

/// Whether all known account locations can prove the absence of the native records deleting this
/// session would remove ([`removable_record_paths`]). Missing ids, unreadable or linked directories,
/// a provider whose store recognises no record (`RecordStore::recognises_records`) and a version
/// installed for the session's account whose records were never seen recognised
/// (`crate::records::witness`) cannot establish absence. Rows are answered by the agent's own
/// listing, which needs no witness.
pub fn presence(
    hints: &Hints,
    locator: &mut Locator,
    accounts: &[Account],
    session: &Session,
) -> crate::protocol::SessionRecordPresence {
    use crate::protocol::SessionRecordPresence::{Absent, Present, Unknown};
    if crate::records::rows::shaped(session.agent).is_some() {
        // Rows are removed from the session's own account alone, so that is where they count.
        return match locator.holds_conversation(session) {
            Some(true) => Present,
            Some(false) => Absent,
            None => Unknown,
        };
    }
    if !provider(session.agent).records().recognises_records()
        || !session
            .agent_session_id
            .as_deref()
            .is_some_and(plausible_id)
    {
        return Unknown;
    }
    let (roots, mut complete) = account_roots(locator, accounts, session);
    for root in &roots {
        complete &= locator.index(session.agent, root).complete;
    }
    complete &= locator.alternate_roots_complete(session);
    for path in removable_record_paths(hints, locator, accounts, session) {
        match std::fs::symlink_metadata(&path) {
            Ok(meta) if meta.file_type().is_file() || meta.file_type().is_dir() => return Present,
            Err(err) if err.kind() == std::io::ErrorKind::NotFound => {}
            _ => complete = false,
        }
    }
    if complete && locator.witnessed(session) {
        Absent
    } else {
        Unknown
    }
}

/// Whether a session's conversation can still be resumed, judged from the agent's own records.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Resumability {
    Resumable,
    /// Proven gone: the record does not exist in the account that holds it, and the CLI version
    /// installed for that account was seen writing records the search recognises
    /// (`crate::records::witness`). Only this answer may be acted on destructively.
    Unresumable,
    /// Not provable either way: a location that cannot be resolved or read (a pinned account
    /// directory included), a linked records directory, or a record missing whose absence proves
    /// nothing (`RecordStore::absence_is_conclusive`): one the agent restores itself, as Grok does
    /// a session folder from its remote registry, one of a provider whose store recognises no
    /// record, or one of a CLI version whose records were never seen recognised.
    Unknown,
}

/// What [`judge`] found for a session.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Judgement {
    pub resumability: Resumability,
    /// Resuming first needs the record brought back (`RecordStore::unarchive`): it sits only where
    /// the agent archives records (`AgentLayout::archived_records_dir`), which a resume does not
    /// read, and the records directory does not show it present.
    pub needs_unarchive: bool,
    /// The record was looked for everywhere it could be and not found, but that proves nothing:
    /// the CLI version installed for the account was never seen writing records the search
    /// recognises. The verdict is then `Unknown`, and a resume goes ahead and tells the user
    /// (`conversation_record_not_found`). Never set where a location could not be searched whole
    /// or the store's absence is not conclusive, which stay silent.
    pub record_not_found: bool,
}

impl Judgement {
    /// The judgement of a session whose conversation needs nothing looked for.
    pub(crate) fn resumable() -> Self {
        Self {
            resumability: Resumability::Resumable,
            needs_unarchive: false,
            record_not_found: false,
        }
    }
}

/// Where a session's record sits in its own account.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Located {
    Present,
    /// Where the agent archives records (`AgentLayout::archived_records_dir`).
    Archived,
    Missing,
    Uncertain,
}

/// Whether `session`'s conversation can be resumed, looking only at the session's own account
/// (`Session.config_dir`, the agent's default account when none) and its current agent session id.
/// A copy left in another account by an earlier switch does not count. A session with no
/// conversation always is: it relaunches into a fresh one.
///
/// What counts as the record is the provider's store's to say (`RecordStore::names_record`), in
/// the records directory and where the agent archives records, as far down as its layout's search
/// depth; a store's own rules are documented with it. File names are matched whatever the case of
/// the id.
pub fn resumability(locator: &Locator, session: &Session) -> Resumability {
    judge(locator, session).resumability
}

/// [`resumability`], with whether resuming first needs the record brought back from where the
/// agent archives records, from one look at the account's records.
///
/// An account sharing the default configuration reaches its records through linked records
/// directories, which leave the verdict `Unknown`, so that nothing is deleted on it. Whether a
/// record the agent archived has to be brought back before a resume is still decided, from where
/// those links lead (`RecordStore::archived_behind_links`).
pub fn judge(locator: &Locator, session: &Session) -> Judgement {
    let store = provider(session.agent).records();
    if store.rows().is_some() {
        return Judgement {
            resumability: resumability_of_rows(locator, session),
            ..Judgement::resumable()
        };
    }
    let unknown = Judgement {
        resumability: Resumability::Unknown,
        ..Judgement::resumable()
    };
    match locate_own_record(locator, session) {
        Err(resumability) => Judgement {
            resumability,
            ..Judgement::resumable()
        },
        Ok((Located::Present, _)) => Judgement::resumable(),
        Ok((Located::Archived, _)) => Judgement {
            needs_unarchive: true,
            ..Judgement::resumable()
        },
        Ok((Located::Missing, _))
            if !(store.recognises_records() && store.absence_is_conclusive()) =>
        {
            unknown
        }
        // A record not found is proof only where the reader was seen to recognise the records
        // the installed version writes; a release that renamed them leaves no witness.
        Ok((Located::Missing, _)) if !locator.witnessed(session) => Judgement {
            record_not_found: true,
            ..unknown
        },
        Ok((Located::Missing, _)) => Judgement {
            resumability: Resumability::Unresumable,
            ..Judgement::resumable()
        },
        Ok((Located::Uncertain, _)) => Judgement {
            needs_unarchive: store.archived_behind_links(locator, session),
            ..unknown
        },
    }
}

/// The record of `session` in the directory a resume reads, as [`judge`] looks for it, when it is
/// there: what a running session's record is looked for with before it witnesses its version
/// (`crate::records::witness::Watch`). `None` for a provider whose records are rows, which need
/// no witness, and wherever [`judge`] would not answer `Resumable` without an unarchive.
pub(crate) fn found_record(locator: &Locator, session: &Session) -> Option<std::path::PathBuf> {
    if provider(session.agent).records().rows().is_some() {
        return None;
    }
    match locate_own_record(locator, session) {
        Ok((Located::Present, found)) => found,
        _ => None,
    }
}

/// [`resumability`] for a provider whose records are rows (`crate::records::rows`): the
/// conversation is looked for in the listing of the session's own account, which the provider
/// gives. One the listing lacks is proven gone only for a store whose absence is conclusive
/// (`RecordStore::absence_is_conclusive`); an account that cannot be listed, or a session that
/// names no conversation of its agent's shape, proves nothing.
fn resumability_of_rows(locator: &Locator, session: &Session) -> Resumability {
    if !session.has_conversation {
        return Resumability::Resumable;
    }
    let conclusive = provider(session.agent).records().absence_is_conclusive();
    match locator.holds_conversation(session) {
        Some(true) => Resumability::Resumable,
        Some(false) if conclusive => Resumability::Unresumable,
        _ => Resumability::Unknown,
    }
}

/// `Err` carries the answer when the record need not, or cannot, be looked for; with `Present`
/// comes the record found.
fn locate_own_record(
    locator: &Locator,
    session: &Session,
) -> Result<(Located, Option<std::path::PathBuf>), Resumability> {
    if !session.has_conversation {
        return Err(Resumability::Resumable);
    }
    let agent = session.agent;
    let Some(agent_id) = session
        .agent_session_id
        .as_deref()
        .filter(|id| plausible_id(id))
    else {
        return Err(Resumability::Unknown);
    };
    let (alternates, known) = locator.alternate_roots(session);
    let mut uncertain = !known;
    for (dir, depth) in &alternates {
        let index = index_records_at(agent, dir, *depth);
        if let Some(paths) = index.records.get(&agent_id.to_ascii_lowercase()) {
            return Ok((Located::Present, crate::records::locate::newest(paths)));
        }
        uncertain |= !index.complete;
    }
    let Some(root) = locator.root(agent, session.config_dir.as_deref()) else {
        return Err(Resumability::Unknown);
    };
    let root = lexically_normalise(&root);
    if !root.is_absolute() {
        return Err(Resumability::Unknown);
    }
    // An account directory that cannot be read (gone, unmounted, denied) says nothing about the
    // records in it.
    if std::fs::read_dir(&root).is_err() {
        return Err(Resumability::Unknown);
    }
    let layout = layout(agent);
    // An agent that keeps no records has no directory to look in.
    let Some(records) = layout.records() else {
        return Err(Resumability::Unknown);
    };
    let dirs: Vec<&str> = std::iter::once(records)
        .chain(layout.archived_records_dir)
        .collect();
    let depth = layout.search_depth;
    // An account directory with none of the agent's record directories (an unmounted mount point
    // leaves an empty one) has never shown any record to be missing from.
    if !dirs
        .iter()
        .any(|dir| std::fs::symlink_metadata(root.join(dir)).is_ok())
        && !alternates
            .iter()
            .any(|(dir, _)| std::fs::symlink_metadata(dir).is_ok())
    {
        return Err(Resumability::Unknown);
    }
    let agent_id = agent_id.to_ascii_lowercase();
    let store = provider(agent).records();
    let is_record = |name: &str, kind: std::fs::FileType| {
        store.names_record(&name.to_ascii_lowercase(), kind, &agent_id)
    };
    // The first directory is the one a resume reads; a record found only in a later one is
    // archived. A directory that cannot be searched does not stop the next from being.
    let mut archived = false;
    for (at, dir) in dirs.iter().enumerate() {
        match find_record(&root.join(dir), depth, &is_record) {
            (Located::Present, found) if at == 0 => return Ok((Located::Present, found)),
            (Located::Present, _) => archived = true,
            (Located::Uncertain, _) => uncertain = true,
            _ => {}
        }
    }
    Ok((
        if archived {
            Located::Archived
        } else if uncertain {
            Located::Uncertain
        } else {
            Located::Missing
        },
        None,
    ))
}

/// Looks for an entry `is_record` accepts in `dir`, at most `depth` levels down, without following
/// a link. A link anywhere, or anything unreadable, leaves a record that is not found `Uncertain`
/// rather than `Missing`, since it could be behind that.
pub(crate) fn scan_for_record(
    dir: &Path,
    depth: usize,
    is_record: &dyn Fn(&str, std::fs::FileType) -> bool,
) -> Located {
    find_record(dir, depth, is_record).0
}

/// [`scan_for_record`], with the entry found when it is `Present`.
fn find_record(
    dir: &Path,
    depth: usize,
    is_record: &dyn Fn(&str, std::fs::FileType) -> bool,
) -> (Located, Option<std::path::PathBuf>) {
    let mut found = None;
    let walked = walk_records(dir, depth, &mut |path, name, kind, _| {
        if is_record(name, kind) {
            found = Some(path.to_path_buf());
            Step::Stop
        } else {
            Step::Descend
        }
    });
    if walked.stopped {
        (Located::Present, found)
    } else if walked.complete {
        (Located::Missing, None)
    } else {
        (Located::Uncertain, None)
    }
}

/// The standing notice of a resume that went ahead although the conversation's record was not
/// found (`conversation_record_not_found`): by the launch's own look for it
/// (`crate::coordinator::resume`), or by a provider's check that could not ask the agent
/// (`crate::adapter::AgentProvider::check_launch`).
pub(crate) fn record_not_found_notice(agent: AgentId) -> Notice {
    Notice::new(
        notice_code::CONVERSATION_RECORD_NOT_FOUND,
        format!(
            "Octoboard could not find this conversation's record, so it asked {} to resume the \
             conversation anyway. What {} finds is shown in the conversation view.",
            agent.label(),
            agent.label()
        ),
        &[("agent", agent.label())],
    )
    .standing()
}

#[cfg(test)]
mod tests {
    use crate::protocol::AgentId;
    use std::collections::HashMap;

    use super::*;
    use crate::records::fixtures::*;

    #[test]
    fn native_presence_requires_a_complete_scan_and_counts_orphan_directories() {
        use crate::protocol::SessionRecordPresence::{Absent, Present, Unknown};
        let dir = crate::test_support::ScratchDir::new("agent-records-presence");
        let account = dir.join("account");
        let shell = || {
            HashMap::from([(
                "HOME".to_owned(),
                dir.join("home").to_string_lossy().into_owned(),
            )])
        };
        let hints = Hints::default();
        for agent in AgentId::ALL
            .into_iter()
            .filter(|agent| provider(*agent).records().rows().is_none())
        {
            let expected = if provider(agent).records().recognises_records() {
                Absent
            } else {
                Unknown
            };
            let mut native = session(agent, CLAUDE_ID, Some(&account));
            assert_eq!(
                presence(
                    &hints,
                    &mut Locator::with_shell(shell()).with_witnesses(witnessed()),
                    &[],
                    &native
                ),
                expected
            );
            native.agent_session_id = None;
            assert_eq!(
                presence(
                    &hints,
                    &mut Locator::with_shell(shell()).with_witnesses(witnessed()),
                    &[],
                    &native
                ),
                Unknown
            );
            native.agent_session_id = Some("invalid".to_owned());
            assert_eq!(
                presence(
                    &hints,
                    &mut Locator::with_shell(shell()).with_witnesses(witnessed()),
                    &[],
                    &native
                ),
                Unknown
            );
        }
        let claude = session(AgentId::CLAUDE, CLAUDE_ID, Some(&account));
        let orphan = account.join("projects/work").join(CLAUDE_ID);
        std::fs::create_dir_all(orphan.join("subagents")).unwrap();
        assert_eq!(
            presence(
                &hints,
                &mut Locator::with_shell(shell()).with_witnesses(witnessed()),
                &[],
                &claude
            ),
            Present
        );
        let grok = session(AgentId::GROK, CLAUDE_ID, Some(&account));
        std::fs::create_dir_all(account.join("sessions/work").join(CLAUDE_ID)).unwrap();
        assert_eq!(
            presence(
                &hints,
                &mut Locator::with_shell(shell()).with_witnesses(witnessed()),
                &[],
                &grok
            ),
            Present
        );

        std::fs::remove_dir_all(&orphan).unwrap();
        crate::test_support::symlink(dir.join("elsewhere"), account.join("projects/linked"))
            .unwrap();
        assert_eq!(
            presence(
                &hints,
                &mut Locator::with_shell(shell()).with_witnesses(witnessed()),
                &[],
                &claude
            ),
            Unknown
        );
        touch(
            &account
                .join("projects/work")
                .join(format!("{CLAUDE_ID}.jsonl")),
        );
        assert_eq!(
            presence(
                &hints,
                &mut Locator::with_shell(shell()).with_witnesses(witnessed()),
                &[],
                &claude
            ),
            Present
        );
        std::fs::remove_file(
            account
                .join("projects/work")
                .join(format!("{CLAUDE_ID}.jsonl")),
        )
        .unwrap();
        std::fs::remove_file(account.join("projects/linked")).unwrap();
        std::fs::remove_dir_all(account.join("projects")).unwrap();
        touch(&account.join("projects"));
        assert_eq!(
            presence(
                &hints,
                &mut Locator::with_shell(shell()).with_witnesses(witnessed()),
                &[],
                &claude
            ),
            Unknown
        );
    }

    /// A conversation kept as rows is judged from the listing its provider gives of the
    /// session's own account: held there it can be resumed, missing from a listing it is gone
    /// (the test-only provider's variant says its absence is conclusive), and an account that
    /// cannot be listed, or an id of another shape, proves nothing. Its presence, for the
    /// cleanup that removes it, is read the same way.
    #[test]
    fn a_conversation_kept_as_rows_is_judged_from_its_accounts_listing() {
        use crate::protocol::SessionRecordPresence::{Absent, Present};
        let _declared = crate::providers::test_provider::with_row_records();
        let dir = crate::test_support::ScratchDir::new("agent-records-resumability-rows");
        let account = dir.join("account");
        let own = session(AgentId::TEST, ROW_ID, Some(&account));
        let hints = Hints::default();
        let locator = || Locator::with_shell(HashMap::new()).with_witnesses(witnessed());

        // No database to list: nothing is proven.
        assert_eq!(resumability(&locator(), &own), Resumability::Unknown);
        assert_eq!(
            presence(&hints, &mut locator(), &[], &own),
            crate::protocol::SessionRecordPresence::Unknown
        );

        row_database(&account, &[(ROW_ID, ROW_TURNS)]);
        assert_eq!(judge(&locator(), &own), Judgement::resumable());
        assert_eq!(presence(&hints, &mut locator(), &[], &own), Present);

        row_database(&account, &[("row_other", ROW_TURNS)]);
        assert_eq!(resumability(&locator(), &own), Resumability::Unresumable);
        assert_eq!(presence(&hints, &mut locator(), &[], &own), Absent);

        // A session that has had no conversation relaunches into a fresh one; an id that is not
        // of the agent's shape is never looked up.
        let mut unused = own.clone();
        unused.has_conversation = false;
        assert_eq!(resumability(&locator(), &unused), Resumability::Resumable);
        let stranger = session(AgentId::TEST, CLAUDE_ID, Some(&account));
        assert_eq!(resumability(&locator(), &stranger), Resumability::Unknown);
    }

    /// A store whose record is a tree and whose conversations lie partly outside the records
    /// directory (the test-only provider's variant) is judged like any that recognises its
    /// records: a record missing from an account searched whole is a conversation gone, and what
    /// is kept beside the records counts as present for the cleanup that removes it.
    #[test]
    fn a_tree_shaped_store_proves_a_missing_record_gone_and_counts_what_lies_beside_it() {
        use crate::adapter::test_provider::TREE_STATE_DIR;
        use crate::protocol::SessionRecordPresence::{Absent, Present};
        let _declared = crate::providers::test_provider::with_tree_records();
        let dir = crate::test_support::ScratchDir::new("agent-records-tree-absence");
        let account = dir.join("account");
        let shell = || {
            HashMap::from([(
                "HOME".to_owned(),
                dir.join("home").to_string_lossy().into_owned(),
            )])
        };
        let own = session(AgentId::TEST, CLAUDE_ID, Some(&account));
        let judged = || {
            resumability(
                &Locator::with_shell(shell()).with_witnesses(witnessed()),
                &own,
            )
        };
        let present = || {
            presence(
                &Hints::default(),
                &mut Locator::with_shell(shell()).with_witnesses(witnessed()),
                &[],
                &own,
            )
        };

        // Another conversation's record shows the records directory is there to be searched.
        test_record(&account, CODEX_ID, TREE_TRUNK);
        assert_eq!(judged(), Resumability::Unresumable);
        assert_eq!(present(), Absent);

        // What the agent keeps of the conversation outside the records directory is not a record
        // a resume reads, but it is there to be removed.
        let state = account.join(TREE_STATE_DIR).join(format!("{CLAUDE_ID}.db"));
        touch(&state);
        assert_eq!(judged(), Resumability::Unresumable);
        assert_eq!(present(), Present);

        test_record(&account, CLAUDE_ID, TREE_TRUNK);
        assert_eq!(judged(), Resumability::Resumable);
        assert_eq!(present(), Present);
    }

    /// A provider whose store recognises no record (the test-only provider, on `NoRecords`) never
    /// has a record proven absent: a session of it is neither unresumable, which would refuse its
    /// resume and let an archived session's cleanup delete it, nor without records, and deleting
    /// it names no path; its history cannot be read, and an archived record cannot be brought
    /// back.
    #[test]
    fn a_store_that_recognises_no_record_never_proves_one_absent() {
        use crate::protocol::SessionRecordPresence;
        let dir = crate::test_support::ScratchDir::new("agent-records-no-store");
        let account = dir.join("account");
        let records = crate::providers::layout::layout(AgentId::TEST).records_dir;
        touch(&account.join(records).join("work").join("unrelated"));
        let shell = HashMap::from([(
            "HOME".to_owned(),
            dir.join("home").to_string_lossy().into_owned(),
        )]);
        let own = session(AgentId::TEST, CLAUDE_ID, Some(&account));
        let judgement = judge(
            &Locator::with_shell(shell.clone()).with_witnesses(witnessed()),
            &own,
        );
        assert_eq!(judgement.resumability, Resumability::Unknown);
        assert!(!judgement.needs_unarchive);
        // Nor can it bring an archived record back.
        assert!(provider(AgentId::TEST)
            .records()
            .unarchive(&HashMap::new(), Some(&account), CLAUDE_ID)
            .is_err());
        let hints = Hints::default();
        assert_eq!(
            presence(
                &hints,
                &mut Locator::with_shell(shell.clone()).with_witnesses(witnessed()),
                &[],
                &own
            ),
            SessionRecordPresence::Unknown
        );
        assert!(removable_record_paths(
            &hints,
            &mut Locator::with_shell(shell.clone()).with_witnesses(witnessed()),
            &[],
            &own
        )
        .is_empty());
        let history = |session: &Session| {
            crate::records::history::of_session(
                &hints,
                &mut Locator::with_shell(shell.clone()).with_witnesses(witnessed()),
                &[],
                session,
            )
        };
        assert_eq!(history(&own), None);
        let mut fresh = own.clone();
        fresh.has_conversation = false;
        assert_eq!(history(&fresh), Some(Vec::new()));
        assert_eq!(
            resumability(
                &Locator::with_shell(shell).with_witnesses(witnessed()),
                &fresh
            ),
            Resumability::Resumable
        );
    }

    /// An agent that keeps no record files has nothing to look for, and its account directory is
    /// never searched as a records directory: even where the store would take any file it is shown
    /// for the record (the test-only provider's variant), and the account directory holds one named
    /// for the conversation, the verdict is `Unknown`, not `Resumable`.
    #[test]
    fn a_layout_with_no_records_directory_is_never_judged_from_the_account_directory() {
        let _declared = crate::providers::test_provider::without_records();
        let dir = crate::test_support::ScratchDir::new("agent-records-resume-none");
        let account = dir.join("account");
        touch(&account.join(format!("{CLAUDE_ID}.jsonl")));
        touch(&account.join(CLAUDE_ID).join("usage.json"));
        let shell = HashMap::from([(
            "HOME".to_owned(),
            dir.join("home").to_string_lossy().into_owned(),
        )]);
        let locator = Locator::with_shell(shell).with_witnesses(witnessed());
        let own = session(AgentId::TEST, CLAUDE_ID, Some(&account));
        let judgement = judge(&locator, &own);
        assert_eq!(judgement.resumability, Resumability::Unknown);
        assert!(!judgement.needs_unarchive);
        // An empty account directory is the same.
        let empty = dir.join("empty");
        std::fs::create_dir_all(&empty).unwrap();
        let judgement = judge(&locator, &session(AgentId::TEST, CLAUDE_ID, Some(&empty)));
        assert_eq!(judgement.resumability, Resumability::Unknown);
        assert!(!judgement.needs_unarchive);
    }

    fn judged(session: &Session) -> Resumability {
        resumability(&Locator::default().with_witnesses(witnessed()), session)
    }

    fn needs_unarchive(session: &Session) -> bool {
        judge(&Locator::default().with_witnesses(witnessed()), session).needs_unarchive
    }

    #[test]
    fn claude_is_resumable_only_with_its_main_transcript_in_its_own_account() {
        let dir = crate::test_support::ScratchDir::new("agent-records-resume-claude");
        let (account, other) = (dir.join("account"), dir.join("other"));
        let own = session(AgentId::CLAUDE, CLAUDE_ID, Some(&account));
        std::fs::create_dir_all(account.join("projects")).unwrap();
        assert_eq!(judged(&own), Resumability::Unresumable);

        // A subagent folder left without its main transcript is not a record.
        std::fs::create_dir_all(account.join("projects/work").join(CLAUDE_ID)).unwrap();
        assert_eq!(judged(&own), Resumability::Unresumable);

        // Another account's copy, left by an earlier switch, does not count.
        touch(
            &other
                .join("projects/work")
                .join(format!("{CLAUDE_ID}.jsonl")),
        );
        assert_eq!(judged(&own), Resumability::Unresumable);

        // Any project folder of the account will do.
        touch(
            &account
                .join("projects/elsewhere")
                .join(format!("{CLAUDE_ID}.jsonl")),
        );
        assert_eq!(judged(&own), Resumability::Resumable);
    }

    #[test]
    fn a_session_without_a_conversation_is_resumable_and_an_unusable_id_is_unknown() {
        let dir = crate::test_support::ScratchDir::new("agent-records-resume-fresh");
        let account = dir.join("account");
        for agent in AgentId::ALL {
            let mut fresh = session(agent, CLAUDE_ID, Some(&account));
            fresh.has_conversation = false;
            assert_eq!(judged(&fresh), Resumability::Resumable);
            let mut no_id = session(agent, CLAUDE_ID, Some(&account));
            no_id.agent_session_id = None;
            assert_eq!(judged(&no_id), Resumability::Unknown);
            no_id.agent_session_id = Some("../x".to_owned());
            assert_eq!(judged(&no_id), Resumability::Unknown);
        }
    }

    #[test]
    fn an_account_directory_that_cannot_be_read_is_unknown_for_every_agent() {
        let dir = crate::test_support::ScratchDir::new("agent-records-resume-gone");
        for agent in AgentId::ALL {
            let gone = session(agent, CLAUDE_ID, Some(&dir.join("gone")));
            assert_eq!(judged(&gone), Resumability::Unknown);
        }
        // Present but not a directory, so it cannot be read either.
        touch(&dir.join("file"));
        let file = session(AgentId::CLAUDE, CLAUDE_ID, Some(&dir.join("file")));
        assert_eq!(judged(&file), Resumability::Unknown);
    }

    #[test]
    fn an_account_directory_without_any_records_directory_is_unknown_for_every_agent() {
        let dir = crate::test_support::ScratchDir::new("agent-records-resume-empty");
        std::fs::create_dir_all(dir.join("account")).unwrap();
        for agent in AgentId::ALL {
            let empty = session(agent, CLAUDE_ID, Some(&dir.join("account")));
            assert_eq!(judged(&empty), Resumability::Unknown);
        }
    }

    #[test]
    fn the_default_account_is_judged_through_the_shell_and_unknown_when_it_cannot_be_resolved() {
        let dir = crate::test_support::ScratchDir::new("agent-records-resume-default");
        let default = session(AgentId::CLAUDE, CLAUDE_ID, None);
        let shell = HashMap::from([(
            "CLAUDE_CONFIG_DIR".to_owned(),
            dir.join("default").to_string_lossy().into_owned(),
        )]);
        let locator = Locator::with_shell(shell).with_witnesses(witnessed());
        std::fs::create_dir_all(dir.join("default/projects")).unwrap();
        assert_eq!(resumability(&locator, &default), Resumability::Unresumable);
        touch(
            &dir.join("default/projects/work")
                .join(format!("{CLAUDE_ID}.jsonl")),
        );
        assert_eq!(resumability(&locator, &default), Resumability::Resumable);

        // A location that is not absolute is not a place to look.
        let relative = Locator::with_shell(HashMap::from([(
            "CLAUDE_CONFIG_DIR".to_owned(),
            "relative".to_owned(),
        )]));
        assert_eq!(resumability(&relative, &default), Resumability::Unknown);
    }

    #[test]
    fn codex_counts_compressed_and_archived_rollouts_and_archived_ones_need_unarchiving() {
        let dir = crate::test_support::ScratchDir::new("agent-records-resume-codex");
        let account = dir.join("account");
        let own = session(AgentId::CODEX, CODEX_ID, Some(&account));
        std::fs::create_dir_all(account.join("sessions")).unwrap();
        assert_eq!(judged(&own), Resumability::Unresumable);
        assert!(!needs_unarchive(&own));

        // Another thread's rollout is not this one's.
        touch(&account.join("sessions/2026/10/01/rollout-2026-10-01T00-00-00-019a0000-0000-7000-8000-000000000002.jsonl"));
        assert_eq!(judged(&own), Resumability::Unresumable);

        let name = format!("rollout-2026-10-01T00-00-00-{CODEX_ID}.jsonl");
        touch(
            &account
                .join("archived_sessions")
                .join(format!("{name}.zst")),
        );
        assert_eq!(judged(&own), Resumability::Resumable);
        assert!(needs_unarchive(&own));

        touch(
            &account
                .join("sessions/2026/10/01")
                .join(format!("{name}.zst")),
        );
        assert_eq!(judged(&own), Resumability::Resumable);
        assert!(!needs_unarchive(&own));

        let plain = dir.join("plain");
        touch(&plain.join("sessions/2026/10/01").join(&name));
        assert_eq!(
            judged(&session(AgentId::CODEX, CODEX_ID, Some(&plain))),
            Resumability::Resumable
        );
    }

    /// A reverted Codex thread is one record: while any file of its chain is there the thread is
    /// not proven gone, whichever of the first rollout and the segments survive, and a chain kept
    /// only in `archived_sessions/` needs unarchiving.
    #[test]
    fn a_reverted_codex_thread_is_not_gone_while_any_of_its_chain_is_there() {
        let dir = crate::test_support::ScratchDir::new("agent-records-resume-chain");
        let account = dir.join("account");
        let own = session(AgentId::CODEX, CODEX_ID, Some(&account));
        let chain = crate::test_support::codex_chain(&account, CODEX_ID, false);
        assert_eq!(judged(&own), Resumability::Resumable);

        // Only the segments, then only the first rollout.
        std::fs::remove_file(&chain.first).unwrap();
        assert_eq!(judged(&own), Resumability::Resumable);
        std::fs::remove_file(&chain.middle).unwrap();
        assert_eq!(judged(&own), Resumability::Resumable);
        touch(&chain.first);
        std::fs::remove_file(&chain.head).unwrap();
        assert_eq!(judged(&own), Resumability::Resumable);

        // A segment on its own in the archive.
        std::fs::remove_file(&chain.first).unwrap();
        assert_eq!(judged(&own), Resumability::Unresumable);
        let archived = account
            .join("archived_sessions")
            .join(chain.middle.file_name().unwrap());
        touch(&archived);
        assert_eq!(judged(&own), Resumability::Resumable);
        assert!(needs_unarchive(&own));
    }

    #[test]
    fn an_archived_codex_rollout_is_found_although_sessions_cannot_be_searched() {
        let dir = crate::test_support::ScratchDir::new("agent-records-resume-codex-uncertain");
        let account = dir.join("account");
        let own = session(AgentId::CODEX, CODEX_ID, Some(&account));
        std::fs::create_dir_all(dir.join("elsewhere")).unwrap();
        std::fs::create_dir_all(&account).unwrap();
        #[cfg(unix)]
        crate::test_support::symlink(dir.join("elsewhere"), account.join("sessions")).unwrap();
        assert_eq!(judged(&own), Resumability::Unknown);
        assert!(!needs_unarchive(&own));

        touch(
            &account
                .join("archived_sessions")
                .join(format!("rollout-2026-10-01T00-00-00-{CODEX_ID}.jsonl")),
        );
        assert_eq!(judged(&own), Resumability::Resumable);
        assert!(needs_unarchive(&own));
    }

    #[test]
    fn record_names_match_the_id_whatever_its_case() {
        let dir = crate::test_support::ScratchDir::new("agent-records-resume-case");
        let (claude, codex) = (dir.join("claude"), dir.join("codex"));
        touch(
            &claude
                .join("projects/work")
                .join(format!("{}.jsonl", CLAUDE_ID.to_uppercase())),
        );
        assert_eq!(
            judged(&session(AgentId::CLAUDE, CLAUDE_ID, Some(&claude))),
            Resumability::Resumable
        );
        touch(&codex.join("sessions/2026/10/01").join(format!(
            "rollout-2026-10-01T00-00-00-{}.jsonl",
            CODEX_ID.to_uppercase()
        )));
        assert_eq!(
            judged(&session(AgentId::CODEX, CODEX_ID, Some(&codex))),
            Resumability::Resumable
        );
        // And an id recorded in capitals finds a lower-case file.
        let upper = session(AgentId::CODEX, &CODEX_ID.to_uppercase(), Some(&codex));
        assert_eq!(judged(&upper), Resumability::Resumable);
    }

    #[test]
    fn a_codex_rollout_in_a_deep_date_tree_is_found() {
        let dir = crate::test_support::ScratchDir::new("agent-records-resume-codex-deep");
        let account = dir.join("account");
        touch(
            &account
                .join("sessions/a/b/c/d/e")
                .join(format!("rollout-x-{CODEX_ID}.jsonl")),
        );
        assert_eq!(
            judged(&session(AgentId::CODEX, CODEX_ID, Some(&account))),
            Resumability::Resumable
        );
    }

    #[test]
    fn grok_is_resumable_with_its_folder_and_only_unknown_without() {
        let dir = crate::test_support::ScratchDir::new("agent-records-resume-grok");
        let account = dir.join("account");
        let own = session(AgentId::GROK, CLAUDE_ID, Some(&account));
        std::fs::create_dir_all(account.join("sessions")).unwrap();
        assert_eq!(judged(&own), Resumability::Unknown);
        touch(
            &account
                .join("sessions/work")
                .join(CLAUDE_ID)
                .join("usage.json"),
        );
        assert_eq!(judged(&own), Resumability::Resumable);
    }

    #[cfg(unix)]
    #[test]
    fn a_linked_records_directory_is_unknown_not_unresumable() {
        let dir = crate::test_support::ScratchDir::new("agent-records-resume-link");
        let account = dir.join("account");
        std::fs::create_dir_all(dir.join("elsewhere")).unwrap();
        std::fs::create_dir_all(&account).unwrap();
        crate::test_support::symlink(dir.join("elsewhere"), account.join("projects")).unwrap();
        assert_eq!(
            judged(&session(AgentId::CLAUDE, CLAUDE_ID, Some(&account))),
            Resumability::Unknown
        );
        // A link inside the records directory could hide the record as well.
        let inner = dir.join("inner");
        std::fs::create_dir_all(inner.join("projects")).unwrap();
        crate::test_support::symlink(dir.join("elsewhere"), inner.join("projects/work")).unwrap();
        assert_eq!(
            judged(&session(AgentId::CLAUDE, CLAUDE_ID, Some(&inner))),
            Resumability::Unknown
        );
    }
}
