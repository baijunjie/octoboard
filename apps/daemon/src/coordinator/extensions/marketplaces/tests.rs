//! Plugin marketplaces end to end, from local fixtures only: a Claude Code marketplace in a folder
//! and a Codex marketplace in a git repository are added, their plugins listed and installed; a
//! package is updated to a new version while a session still holds the old one, which goes once
//! every session that uses it is archived; the automatic update installs a newer version only for a package
//! whose flag is on; a marketplace is removed with exactly the packages installed from it, or not at all.

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::sync::Arc;

use crate::coordinator::handle;
use crate::protocol::{
    error_code, AgentId, ConnectorValueInput, Event, ExtensionMarketplace, ExtensionOrigin,
    ExtensionPackage, MarketplacePlugin, RequestBody, SessionStatus,
};
use crate::state::AppState;
use crate::test_support::{
    code_of, file_url, git, hub_session, param_of, workspace_with_project_and_accounts, ScratchDir,
};

fn write(dir: &Path, files: &[(&str, &str)]) {
    for (path, content) in files {
        let path = dir.join(path);
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(path, content).unwrap();
    }
}

fn plugin_json(name: &str, version: Option<&str>) -> String {
    match version {
        Some(version) => format!(r#"{{"name":"{name}","version":"{version}"}}"#),
        None => format!(r#"{{"name":"{name}","description":"The {name} plugin."}}"#),
    }
}

async fn ask(state: &Arc<AppState>, body: RequestBody) -> anyhow::Result<Option<Event>> {
    // Boxed: a test that asks many things would hold a whole request's future for each.
    Box::pin(handle(state, Some("r".to_string()), body)).await
}

async fn add(
    state: &Arc<AppState>,
    source: &str,
    format: Option<AgentId>,
) -> anyhow::Result<ExtensionMarketplace> {
    match ask(
        state,
        RequestBody::AddExtensionMarketplace {
            source: source.to_string(),
            format,
        },
    )
    .await?
    {
        Some(Event::ExtensionMarketplaceAdded { marketplace, .. }) => Ok(marketplace),
        other => panic!("an add is answered with extension_marketplace_added, not {other:?}"),
    }
}

async fn plugins(state: &Arc<AppState>, marketplace: &str) -> Vec<MarketplacePlugin> {
    match ask(
        state,
        RequestBody::ListMarketplacePlugins {
            marketplace: marketplace.to_string(),
        },
    )
    .await
    .unwrap()
    {
        Some(Event::MarketplacePluginsListed { plugins, .. }) => plugins,
        other => panic!("a listing is answered with marketplace_plugins_listed, not {other:?}"),
    }
}

async fn install(
    state: &Arc<AppState>,
    marketplace: &str,
    plugin: &str,
) -> anyhow::Result<ExtensionPackage> {
    match ask(
        state,
        RequestBody::InstallMarketplacePlugin {
            marketplace: marketplace.to_string(),
            plugin: plugin.to_string(),
        },
    )
    .await?
    {
        Some(Event::ExtensionInstalled { extension, .. }) => Ok(extension),
        other => panic!("an install is answered with extension_installed, not {other:?}"),
    }
}

async fn update(state: &Arc<AppState>, extension: &str) -> anyhow::Result<ExtensionPackage> {
    match ask(
        state,
        RequestBody::InstallExtensionUpdate {
            extension: extension.to_string(),
        },
    )
    .await?
    {
        Some(Event::ExtensionInstalled { extension, .. }) => Ok(extension),
        other => panic!("an update is answered with extension_installed, not {other:?}"),
    }
}

async fn set_auto_update(state: &Arc<AppState>, extension: &str, auto_update: bool) {
    let reply = ask(
        state,
        RequestBody::SetExtensionAutoUpdate {
            extension: extension.to_string(),
            auto_update,
        },
    )
    .await
    .unwrap();
    assert!(reply.is_none(), "setting the flag is answered with ack");
}

fn package(state: &AppState, id: &str) -> ExtensionPackage {
    state.store.require_extension(id).unwrap()
}

fn current_path(package: &ExtensionPackage) -> PathBuf {
    PathBuf::from(
        &package
            .versions
            .iter()
            .find(|version| version.id == package.current_version)
            .unwrap()
            .path,
    )
}

/// A session whose record says it runs, given the package's current version at its launch.
fn session_holding(state: &Arc<AppState>, session: &str, package: &ExtensionPackage) {
    state
        .store
        .insert_session(&hub_session(session, SessionStatus::Idle))
        .unwrap();
    state
        .store
        .record_extension_uses(session, std::slice::from_ref(&package.current_version))
        .unwrap();
}

#[tokio::test]
async fn a_claude_code_folder_marketplace_installs_and_updates_beside_a_running_session() {
    let (state, _dir) = workspace_with_project_and_accounts("extensions-marketplace-claude");
    let market = ScratchDir::new("extensions-marketplace-claude-folder");
    write(
        &market,
        &[
            (
                ".claude-plugin/marketplace.json",
                r#"{"name":"team-tools","owner":{"name":"t"},"plugins":[
                    {"name":"review-kit","source":"./plugins/review-kit","description":"Review helpers."},
                    {"name":"remote","source":{"source":"npm","package":"x"}}
                ]}"#,
            ),
            (
                "plugins/review-kit/.claude-plugin/plugin.json",
                &plugin_json("review-kit", Some("1.0.0")),
            ),
            (
                "plugins/review-kit/skills/review/SKILL.md",
                "---\nname: review\n---\nReview.\n",
            ),
        ],
    );
    let marketplace = add(&state, &market.to_string_lossy(), None).await.unwrap();
    assert_eq!(marketplace.name, "team-tools");
    assert_eq!(marketplace.format, AgentId::CLAUDE);
    assert_eq!(marketplace.revision, None);

    let listed = plugins(&state, &marketplace.id).await;
    assert_eq!(listed.len(), 2);
    assert_eq!(
        (listed[0].name.as_str(), listed[0].version.as_deref()),
        ("review-kit", Some("1.0.0"))
    );
    assert!(listed[0].installable && listed[0].extension.is_none());
    assert!(!listed[1].installable);
    assert_eq!(
        code_of(
            &install(&state, &marketplace.id, "remote")
                .await
                .unwrap_err()
        ),
        error_code::MARKETPLACE_PLUGIN_SOURCE_UNSUPPORTED
    );
    assert_eq!(
        code_of(
            &install(&state, &marketplace.id, "absent")
                .await
                .unwrap_err()
        ),
        error_code::UNKNOWN_MARKETPLACE_PLUGIN
    );

    let installed = install(&state, &marketplace.id, "review-kit")
        .await
        .unwrap();
    assert_eq!(installed.origin, ExtensionOrigin::Marketplace);
    assert_eq!(installed.version.as_deref(), Some("1.0.0"));
    assert_eq!(
        installed.marketplace.as_deref(),
        Some(marketplace.id.as_str())
    );
    assert_eq!(installed.marketplace_name.as_deref(), Some("team-tools"));
    assert!(!installed.auto_update);
    // An install gives the package the default rule: every workspace, hub and project sessions,
    // every agent.
    let everything = vec![crate::protocol::ExtensionRule {
        workspace_ids: None,
        session_kinds: crate::protocol::ExtensionSessionKinds::Both,
        agents: None,
    }];
    assert_eq!(
        state.store.extension_rules(&installed.id).unwrap(),
        everything
    );
    let old_dir = current_path(&installed);
    assert_eq!(
        old_dir,
        state
            .extensions
            .marketplace_package_dir("team-tools", "review-kit")
            .join("v-1.0.0")
    );
    assert!(old_dir.join("skills/review/SKILL.md").is_file());
    assert_eq!(
        plugins(&state, &marketplace.id).await[0]
            .extension
            .as_deref(),
        Some(installed.id.as_str())
    );
    let clash = install(&state, &marketplace.id, "review-kit")
        .await
        .unwrap_err();
    assert_eq!(code_of(&clash), error_code::EXTENSION_NAME_TAKEN);
    // The refusal names the kind of the package refused, which the wording of the message keys on.
    assert_eq!(crate::test_support::param_of(&clash, "kind"), "plugin");

    // Nothing newer: the update leaves the package as it is.
    assert_eq!(update(&state, &installed.id).await.unwrap(), installed);

    session_holding(&state, "hub", &installed);
    write(
        &market,
        &[(
            "plugins/review-kit/.claude-plugin/plugin.json",
            &plugin_json("review-kit", Some("1.1.0")),
        )],
    );
    match ask(&state, RequestBody::CheckExtensionUpdates)
        .await
        .unwrap()
    {
        Some(Event::ExtensionUpdatesChecked { updates, .. }) => {
            assert_eq!(updates.len(), 1);
            assert_eq!(updates[0].extension, installed.id);
            assert_eq!(updates[0].version.as_deref(), Some("1.0.0"));
            assert_eq!(updates[0].latest_version.as_deref(), Some("1.1.0"));
        }
        other => panic!("a check is answered with extension_updates_checked, not {other:?}"),
    }
    // A check installs nothing.
    assert_eq!(package(&state, &installed.id).versions.len(), 1);

    // Rules the user changed stay through an update.
    let project_only = vec![crate::protocol::ExtensionRule {
        session_kinds: crate::protocol::ExtensionSessionKinds::Project,
        ..everything[0].clone()
    }];
    state
        .store
        .set_extension_rules(&installed.id, &project_only)
        .unwrap();
    let updated = update(&state, &installed.id).await.unwrap();
    assert_eq!(
        state.store.extension_rules(&installed.id).unwrap(),
        project_only
    );
    assert_eq!(updated.version.as_deref(), Some("1.1.0"));
    assert_eq!(
        updated.versions.len(),
        2,
        "the old version stays for the session"
    );
    let new_dir = current_path(&updated);
    assert!(new_dir.ends_with("v-1.1.0") && new_dir.is_dir());
    assert!(old_dir.is_dir());

    // The session is still running: the old version stays.
    super::remove_unused_versions(&state);
    assert_eq!(package(&state, &installed.id).versions.len(), 2);
    assert!(old_dir.is_dir());

    // Interrupted, it may still be resumed into what its first launch was given: the old version
    // stays.
    state
        .store
        .update_session_status_if("hub", SessionStatus::Idle, SessionStatus::Interrupted)
        .unwrap()
        .unwrap();
    super::remove_unused_versions(&state);
    assert_eq!(package(&state, &installed.id).versions.len(), 2);
    assert!(old_dir.is_dir());

    // Once it is archived, the old version goes, record and files.
    state
        .store
        .update_session_status_if("hub", SessionStatus::Interrupted, SessionStatus::Archived)
        .unwrap()
        .unwrap();
    super::remove_unused_versions(&state);
    let left = package(&state, &installed.id);
    assert_eq!(left.versions.len(), 1);
    assert_eq!(left.current_version, updated.current_version);
    assert!(!old_dir.exists());
    assert!(new_dir.is_dir());
    assert!(state
        .store
        .extension_version_users(&installed.current_version)
        .unwrap()
        .is_empty());

    // Removing the marketplace leaves the package in place, no longer updatable.
    let reply = ask(
        &state,
        RequestBody::RemoveExtensionMarketplace {
            marketplace: marketplace.id.clone(),
        },
    )
    .await
    .unwrap();
    assert!(reply.is_none());
    let kept = package(&state, &installed.id);
    assert_eq!(kept.marketplace, None);
    assert_eq!(kept.marketplace_name.as_deref(), Some("team-tools"));
    assert!(new_dir.is_dir());
    assert_eq!(
        code_of(&update(&state, &installed.id).await.unwrap_err()),
        error_code::EXTENSION_NOT_UPDATABLE
    );
    assert_eq!(
        code_of(
            &ask(
                &state,
                RequestBody::SetExtensionAutoUpdate {
                    extension: installed.id.clone(),
                    auto_update: true,
                },
            )
            .await
            .unwrap_err()
        ),
        error_code::EXTENSION_NOT_UPDATABLE
    );
}

/// A git repository in a scratch directory holding `files`, committed.
fn repository(label: &str, files: &[(&str, &str)]) -> ScratchDir {
    let dir = ScratchDir::new(label);
    git(&dir, &["init", "-q"]);
    commit(&dir, files);
    dir
}

/// Writes `files` into the repository at `dir` and commits them; returns the commit.
fn commit(dir: &Path, files: &[(&str, &str)]) -> String {
    write(dir, files);
    git(dir, &["add", "-A"]);
    git(dir, &["commit", "-q", "-m", "change"]);
    String::from_utf8(git(dir, &["rev-parse", "HEAD"]))
        .unwrap()
        .trim()
        .to_string()
}

#[tokio::test]
async fn a_codex_plugin_with_no_manifest_installs_the_version_its_entry_offers() {
    let (state, _dir) = workspace_with_project_and_accounts("extensions-marketplace-codex-version");
    let catalogue = r#"{"name":"versions-mkt","plugins":[
        {"name":"gamma","version":"3.0.0",
         "source":{"source":"local","path":"./plugins/gamma"}}]}"#;
    let market = repository(
        "extensions-marketplace-codex-version-repo",
        &[
            (".agents/plugins/marketplace.json", catalogue),
            ("plugins/gamma/skills/g/SKILL.md", "---\nname: g\n---\nG.\n"),
        ],
    );
    let marketplace = add(&state, &file_url(&market), None).await.unwrap();
    let listed = plugins(&state, &marketplace.id).await;
    assert_eq!(listed[0].version.as_deref(), Some("3.0.0"));
    let gamma = install(&state, &marketplace.id, "gamma").await.unwrap();
    assert_eq!(gamma.version.as_deref(), Some("3.0.0"));
}

#[tokio::test]
async fn a_codex_git_marketplace_updates_by_itself_only_where_the_flag_is_on() {
    let (state, _dir) = workspace_with_project_and_accounts("extensions-marketplace-codex");
    let beta = repository(
        "extensions-marketplace-codex-beta",
        &[(
            ".codex-plugin/plugin.json",
            &plugin_json("beta", Some("2.0.0")),
        )],
    );
    let catalogue = format!(
        r#"{{"name":"probe-mkt","interface":{{"displayName":"Probe"}},"plugins":[
            {{"name":"alpha","source":{{"source":"local","path":"./plugins/alpha"}},
              "policy":{{"installation":"AVAILABLE"}}}},
            {{"name":"beta","source":{{"source":"url","url":"{}"}}}}
        ]}}"#,
        file_url(&beta)
    );
    let market = repository(
        "extensions-marketplace-codex-repo",
        &[
            (".agents/plugins/marketplace.json", &catalogue),
            (
                "plugins/alpha/.codex-plugin/plugin.json",
                &plugin_json("alpha", None),
            ),
            ("plugins/alpha/skills/a/SKILL.md", "---\nname: a\n---\nA.\n"),
        ],
    );
    let first = String::from_utf8(git(&market, &["rev-parse", "HEAD"]))
        .unwrap()
        .trim()
        .to_string();

    // A Codex catalogue asked for in Claude Code's format is not there.
    assert_eq!(
        code_of(
            &add(&state, &file_url(&market), Some(AgentId::CLAUDE))
                .await
                .unwrap_err()
        ),
        error_code::EXTENSION_MARKETPLACE_NOT_RECOGNISED
    );
    let marketplace = add(&state, &file_url(&market), None).await.unwrap();
    assert_eq!(marketplace.format, AgentId::CODEX);
    assert_eq!(marketplace.revision.as_deref(), Some(first.as_str()));
    assert_eq!(
        code_of(&add(&state, &file_url(&market), None).await.unwrap_err()),
        error_code::EXTENSION_MARKETPLACE_NAME_TAKEN
    );

    let listed = plugins(&state, &marketplace.id).await;
    let names: Vec<_> = listed
        .iter()
        .map(|plugin| (plugin.name.as_str(), plugin.installable))
        .collect();
    assert_eq!(names, vec![("alpha", true), ("beta", true)]);
    assert_eq!(listed[0].description.as_deref(), Some("The alpha plugin."));

    // A plugin inside the marketplace with no version of its own takes the marketplace's commit.
    let alpha = install(&state, &marketplace.id, "alpha").await.unwrap();
    assert_eq!(alpha.version.as_deref(), Some(&first[..12]));
    assert!(current_path(&alpha).join("skills/a/SKILL.md").is_file());
    // A plugin in a repository of its own is cloned, without its `.git`.
    let beta_package = install(&state, &marketplace.id, "beta").await.unwrap();
    assert_eq!(beta_package.version.as_deref(), Some("2.0.0"));
    assert!(current_path(&beta_package)
        .join(".codex-plugin/plugin.json")
        .is_file());
    assert!(!current_path(&beta_package).join(".git").exists());

    set_auto_update(&state, &alpha.id, true).await;
    commit(
        &beta,
        &[(
            ".codex-plugin/plugin.json",
            &plugin_json("beta", Some("2.1.0")),
        )],
    );
    let second = commit(&market, &[("plugins/alpha/README.md", "New.\n")]);

    // Only the package whose flag is on is brought up to date.
    let run = state.clone();
    tokio::task::spawn_blocking(move || super::run_automatic_updates(&run))
        .await
        .unwrap();
    let alpha_now = package(&state, &alpha.id);
    assert_eq!(alpha_now.version.as_deref(), Some(&second[..12]));
    assert!(current_path(&alpha_now).join("README.md").is_file());
    // No session held the old version, so it is gone.
    assert_eq!(alpha_now.versions.len(), 1);
    assert!(!current_path(&alpha).exists());
    let beta_now = package(&state, &beta_package.id);
    assert_eq!(beta_now, beta_package, "beta's flag is off");
    assert_eq!(
        state
            .store
            .require_extension_marketplace(&marketplace.id)
            .unwrap()
            .revision
            .as_deref(),
        Some(second.as_str())
    );

    set_auto_update(&state, &beta_package.id, true).await;
    let run = state.clone();
    tokio::task::spawn_blocking(move || super::run_automatic_updates(&run))
        .await
        .unwrap();
    assert_eq!(
        package(&state, &beta_package.id).version.as_deref(),
        Some("2.1.0")
    );
}

#[test]
fn an_automatic_update_is_due_a_day_after_the_last_and_at_once_after_a_clock_set_back() {
    let day = 24 * 60 * 60 * 1000;
    assert!(super::update_due(None, 5, day));
    assert!(!super::update_due(Some(100), 100 + day - 1, day));
    assert!(super::update_due(Some(100), 100 + day, day));
    assert!(super::update_due(Some(100), 50, day));
}

/// A Claude Code marketplace in a folder offering `review-kit` at 1.0.0, added and installed, with
/// a session of the workspace that was given that version at its launch.
async fn installed_and_held(
    label: &str,
) -> (Arc<AppState>, ScratchDir, ScratchDir, ExtensionPackage) {
    let (state, dir) = workspace_with_project_and_accounts(label);
    let market = ScratchDir::new(&format!("{label}-market"));
    write(
        &market,
        &[
            (
                ".claude-plugin/marketplace.json",
                r#"{"name":"team-tools","owner":{"name":"t"},"plugins":[
                    {"name":"review-kit","source":"./plugins/review-kit"}
                ]}"#,
            ),
            (
                "plugins/review-kit/.claude-plugin/plugin.json",
                &plugin_json("review-kit", Some("1.0.0")),
            ),
        ],
    );
    let marketplace = add(&state, &market.to_string_lossy(), None).await.unwrap();
    let installed = install(&state, &marketplace.id, "review-kit")
        .await
        .unwrap();
    session_holding(&state, "hub", &installed);
    (state, dir, market, installed)
}

fn release_new_version(market: &Path) {
    write(
        market,
        &[(
            "plugins/review-kit/.claude-plugin/plugin.json",
            &plugin_json("review-kit", Some("1.1.0")),
        )],
    );
}

/// Archiving the last session that holds an old version, through the request that archives, is
/// what lets the old version go; nothing else has to run for it.
#[tokio::test]
async fn archiving_the_last_session_holding_an_old_version_removes_it() {
    let (state, _dir, market, installed) = installed_and_held("extensions-archive-releases").await;
    let old_dir = current_path(&installed);
    release_new_version(&market);
    let updated = update(&state, &installed.id).await.unwrap();
    assert_eq!(updated.versions.len(), 2);
    assert!(old_dir.is_dir());

    crate::coordinator::lifecycle::archive_session(&state, "hub").unwrap();
    let probe = state.clone();
    let id = installed.id.clone();
    assert!(
        crate::test_support::within(crate::test_support::PATIENCE, move || {
            package(&probe, &id).versions.len() == 1
        })
        .await,
        "the old version is removed once its last session is archived"
    );
    assert!(!old_dir.exists());
    assert!(current_path(&package(&state, &installed.id)).is_dir());
}

/// Deleting a package removes every stored version of it, one a session still holds included,
/// and the session's record of it.
#[tokio::test]
async fn deleting_a_package_removes_every_version() {
    let (state, _dir, market, installed) = installed_and_held("extensions-delete-versions").await;
    let old_dir = current_path(&installed);
    release_new_version(&market);
    let updated = update(&state, &installed.id).await.unwrap();
    let new_dir = current_path(&updated);
    assert_eq!(updated.versions.len(), 2);

    let reply = ask(
        &state,
        RequestBody::DeleteExtension {
            extension: installed.id.clone(),
        },
    )
    .await
    .unwrap();
    assert!(reply.is_none());
    assert!(!old_dir.exists());
    assert!(!new_dir.exists());
    assert!(state.store.list_extensions().unwrap().is_empty());
    assert!(state
        .store
        .extension_version_users(&installed.current_version)
        .unwrap()
        .is_empty());
}

/// The daemon's automatic update runs as soon as it is started, and brings up to date a package
/// whose flag is on and no other.
#[tokio::test]
async fn the_automatic_update_runs_when_it_is_started() {
    let (state, _dir, market, installed) = installed_and_held("extensions-update-at-start").await;
    set_auto_update(&state, &installed.id, true).await;
    release_new_version(&market);

    super::spawn_automatic_updates(&state);
    let probe = state.clone();
    let id = installed.id.clone();
    assert!(
        crate::test_support::within(crate::test_support::PATIENCE, move || {
            package(&probe, &id).version.as_deref() == Some("1.1.0")
        })
        .await,
        "the package is updated at start"
    );
}

/// A plugin stating no version, in the catalogue or its manifest, is up to date with what it was
/// installed as: an update keeps the package as it is rather than refusing it or installing the
/// same unversioned directory over.
#[tokio::test]
async fn an_unversioned_plugin_is_up_to_date() {
    let (state, _dir) = workspace_with_project_and_accounts("extensions-update-unversioned");
    let market = ScratchDir::new("extensions-update-unversioned-folder");
    write(
        &market,
        &[
            (
                ".claude-plugin/marketplace.json",
                r#"{"name":"loose","owner":{"name":"t"},"plugins":[
                    {"name":"notes","source":"./plugins/notes"}
                ]}"#,
            ),
            (
                "plugins/notes/.claude-plugin/plugin.json",
                &plugin_json("notes", None),
            ),
        ],
    );
    let marketplace = add(&state, &market.to_string_lossy(), None).await.unwrap();
    let installed = install(&state, &marketplace.id, "notes").await.unwrap();
    assert_eq!(installed.version, None);
    assert_eq!(update(&state, &installed.id).await.unwrap(), installed);
    assert_eq!(package(&state, &installed.id).versions.len(), 1);
}

/// Once a stop is asked for, a step that cannot be undone (recording a marketplace, installing,
/// updating) is refused with `daemon_shutting_down` and changes nothing: the thread it would run on
/// is not waited for, and cut short it would leave the library half changed.
#[tokio::test]
async fn once_a_stop_is_asked_for_the_steps_that_cannot_be_undone_are_refused() {
    let (state, _dir, market, installed) = installed_and_held("extensions-stop-refuses").await;
    release_new_version(&market);
    let other = ScratchDir::new("extensions-stop-refuses-other");
    write(
        &other,
        &[(
            ".claude-plugin/marketplace.json",
            r#"{"name":"other-tools","owner":{"name":"t"},"plugins":[]}"#,
        )],
    );
    let marketplace_id = installed.marketplace.clone().unwrap();

    state.request_shutdown();

    for (what, err) in [
        (
            "adding a marketplace",
            add(&state, &other.to_string_lossy(), None)
                .await
                .unwrap_err(),
        ),
        (
            "installing a plugin",
            install(&state, &marketplace_id, "review-kit")
                .await
                .unwrap_err(),
        ),
        (
            "updating a package",
            update(&state, &installed.id).await.unwrap_err(),
        ),
    ] {
        assert_eq!(code_of(&err), error_code::DAEMON_SHUTTING_DOWN, "{what}");
    }
    assert_eq!(state.store.list_extension_marketplaces().unwrap().len(), 1);
    assert_eq!(package(&state, &installed.id), installed);
}

/// A stop asked for ends the automatic update before it reads a marketplace or installs a version,
/// and the removal of unused versions before it removes one: both leave what is there for the next
/// pass.
#[tokio::test]
async fn a_stop_asked_for_ends_the_automatic_update_and_the_clean_up_of_old_versions() {
    let (state, _dir, market, installed) = installed_and_held("extensions-stop-loops").await;
    set_auto_update(&state, &installed.id, true).await;
    release_new_version(&market);
    let updated = update(&state, &installed.id).await.unwrap();
    assert_eq!(updated.versions.len(), 2);
    release_new_version_again(&market);

    state.request_shutdown();
    // The only session holding the old version is archived: it could go, were no stop asked for.
    crate::coordinator::lifecycle::archive_session(&state, "hub").unwrap();
    super::run_automatic_updates(&state);
    super::remove_unused_versions(&state);

    let held = package(&state, &installed.id);
    assert_eq!(
        held.version.as_deref(),
        Some("1.1.0"),
        "no update installed"
    );
    assert_eq!(held.versions.len(), 2, "no version removed");
    assert!(Path::new(&installed.versions[0].path).is_dir());
}

/// A second newer version of `review-kit`, for a package already updated once.
fn release_new_version_again(market: &Path) {
    write(
        market,
        &[(
            "plugins/review-kit/.claude-plugin/plugin.json",
            &plugin_json("review-kit", Some("1.2.0")),
        )],
    );
}

/// A marketplace is added in the format of a provider that declares one; naming a provider that
/// declares none is refused with `provider_unsupported` for `marketplace_format`, and records nothing.
#[tokio::test]
async fn a_marketplace_is_not_added_in_a_provider_format_that_does_not_exist() {
    let (state, _dir) = workspace_with_project_and_accounts("extensions-format-unsupported");
    let market = ScratchDir::new("extensions-format-unsupported-folder");
    write(
        &market,
        &[(
            ".claude-plugin/marketplace.json",
            r#"{"name":"team-tools","owner":{"name":"t"},"plugins":[]}"#,
        )],
    );
    let err = add(&state, &market.to_string_lossy(), Some(AgentId::TEST))
        .await
        .unwrap_err();
    assert_eq!(code_of(&err), error_code::PROVIDER_UNSUPPORTED);
    assert_eq!(
        crate::test_support::param_of(&err, "operation"),
        "marketplace_format"
    );
    assert!(state
        .store
        .list_extension_marketplaces()
        .unwrap()
        .is_empty());
    let added = add(&state, &market.to_string_lossy(), Some(AgentId::CLAUDE))
        .await
        .unwrap();
    assert_eq!(added.format, AgentId::CLAUDE);
}

/// A plugin's MCP servers are listed with its package, one of them turned off stays off through
/// an update to a version that still declares it and to one that no longer does, and the list
/// follows the version installed: the servers a version declares are read when it is installed.
#[tokio::test]
async fn a_plugins_servers_are_listed_and_a_server_turned_off_stays_off_through_updates() {
    let (state, _dir) = workspace_with_project_and_accounts("extensions-marketplace-servers");
    let market = ScratchDir::new("extensions-marketplace-servers-folder");
    let servers = |names: &[&str]| {
        let entries: Vec<String> = names
            .iter()
            .map(|name| format!(r#""{name}":{{"command":"run-{name}"}}"#))
            .collect();
        format!(r#"{{"mcpServers":{{{}}}}}"#, entries.join(","))
    };
    write(
        &market,
        &[
            (
                ".claude-plugin/marketplace.json",
                r#"{"name":"team-tools","owner":{"name":"t"},"plugins":[
                    {"name":"kit","source":"./plugins/kit"}
                ]}"#,
            ),
            (
                "plugins/kit/.claude-plugin/plugin.json",
                &plugin_json("kit", Some("1.0.0")),
            ),
            ("plugins/kit/.mcp.json", &servers(&["alpha", "beta"])),
        ],
    );
    let marketplace = add(&state, &market.to_string_lossy(), None).await.unwrap();
    let installed = install(&state, &marketplace.id, "kit").await.unwrap();
    assert_eq!(installed.servers, ["alpha", "beta"]);
    assert!(installed.disabled_servers.is_empty());

    let toggle = |server: &str, enabled: bool| RequestBody::SetExtensionEnabled {
        extension: installed.id.clone(),
        skill: None,
        server: Some(server.to_string()),
        enabled,
    };
    assert!(ask(&state, toggle("beta", false)).await.unwrap().is_none());
    assert_eq!(package(&state, &installed.id).disabled_servers, ["beta"]);

    // A new version that still declares both servers keeps the one turned off.
    write(
        &market,
        &[(
            "plugins/kit/.claude-plugin/plugin.json",
            &plugin_json("kit", Some("1.1.0")),
        )],
    );
    let updated = update(&state, &installed.id).await.unwrap();
    assert_eq!(updated.version.as_deref(), Some("1.1.0"));
    assert_eq!(updated.servers, ["alpha", "beta"]);
    assert_eq!(updated.disabled_servers, ["beta"]);

    // A version that names other servers lists them, and the turned-off name that no server of it
    // bears does nothing but stays recorded, applying again where a later version declares it.
    write(
        &market,
        &[
            (
                "plugins/kit/.claude-plugin/plugin.json",
                &plugin_json("kit", Some("1.2.0")),
            ),
            ("plugins/kit/.mcp.json", &servers(&["alpha", "gamma"])),
        ],
    );
    let updated = update(&state, &installed.id).await.unwrap();
    assert_eq!(updated.version.as_deref(), Some("1.2.0"));
    assert_eq!(updated.servers, ["alpha", "gamma"]);
    assert_eq!(package(&state, &installed.id).disabled_servers, ["beta"]);
    write(
        &market,
        &[
            (
                "plugins/kit/.claude-plugin/plugin.json",
                &plugin_json("kit", Some("1.3.0")),
            ),
            ("plugins/kit/.mcp.json", &servers(&["alpha", "beta"])),
        ],
    );
    let updated = update(&state, &installed.id).await.unwrap();
    assert_eq!(updated.servers, ["alpha", "beta"]);
    assert_eq!(updated.disabled_servers, ["beta"]);
}

/// A marketplace shaped like a collection of skills: entries that are the plugin's manifest
/// (`strict: false`, source `./`, skill paths two levels deep) and an entry whose folder has no
/// manifest, only a `skills/` directory. Each installs as a plugin holding exactly the skills the
/// entry lists, the generated manifest in the installed copy only.
#[tokio::test]
async fn a_catalogue_entry_stands_in_for_the_plugin_manifest() {
    let (state, _dir) = workspace_with_project_and_accounts("extensions-marketplace-entries");
    let market = ScratchDir::new("extensions-marketplace-entries-folder");
    write(
        &market,
        &[
            (
                ".claude-plugin/marketplace.json",
                r#"{"name":"skill-hub","plugins":[
                    {"name":"router","source":"./","description":"Routes.","strict":false,"skills":["./router"]},
                    {"name":"everything","source":"./","strict":false,"version":"2.0.0",
                     "skills":["./router","./skills/godot/gdscript","./skills/godot/shaders"]},
                    {"name":"plain","source":"./plain","description":"Plain skills."}
                ]}"#,
            ),
            ("router/SKILL.md", "---\nname: router\n---\n"),
            (
                "skills/godot/gdscript/SKILL.md",
                "---\nname: gdscript\n---\n",
            ),
            ("skills/godot/shaders/SKILL.md", "---\nname: shaders\n---\n"),
            ("plain/skills/only/SKILL.md", "---\nname: only\n---\n"),
        ],
    );
    let marketplace = add(&state, &market.to_string_lossy(), None).await.unwrap();
    let listed = plugins(&state, &marketplace.id).await;
    assert_eq!(
        listed
            .iter()
            .map(|plugin| (
                plugin.name.as_str(),
                plugin.description.as_deref(),
                plugin.version.as_deref()
            ))
            .collect::<Vec<_>>(),
        [
            ("router", Some("Routes."), None),
            ("everything", None, Some("2.0.0")),
            ("plain", Some("Plain skills."), None),
        ]
        .map(|(name, description, version)| (name, description, version)),
    );

    let skills_of = |package: &ExtensionPackage| {
        let mut names: Vec<String> = package
            .skills
            .iter()
            .map(|skill| skill.name.clone())
            .collect();
        names.sort();
        names
    };
    let router = install(&state, &marketplace.id, "router").await.unwrap();
    assert_eq!(router.kind, crate::protocol::ExtensionKind::Plugin);
    assert_eq!(skills_of(&router), ["router"]);
    let everything = install(&state, &marketplace.id, "everything")
        .await
        .unwrap();
    assert_eq!(everything.kind, crate::protocol::ExtensionKind::Plugin);
    assert_eq!(skills_of(&everything), ["gdscript", "router", "shaders"]);
    assert_eq!(everything.version.as_deref(), Some("2.0.0"));
    let plain = install(&state, &marketplace.id, "plain").await.unwrap();
    assert_eq!(plain.kind, crate::protocol::ExtensionKind::Plugin);
    assert_eq!(skills_of(&plain), ["only"]);

    assert!(
        current_path(&router)
            .join(".claude-plugin/plugin.json")
            .is_file(),
        "the installed copy holds the generated manifest"
    );
    assert!(
        !market.join(".claude-plugin/plugin.json").exists()
            && !market.join("plain/.claude-plugin").exists(),
        "the marketplace's folder is not written into"
    );
}

/// An entry that is the plugin's manifest (`strict: false`) names the version first and replaces
/// what the plugin's own manifest and another format's state, in the installed copy only; a strict
/// entry leaves the plugin's own manifest, and so its version, the say. An update follows the entry.
#[tokio::test]
async fn an_entry_that_is_the_manifest_outranks_the_folders_own_in_name_and_version() {
    let (state, _dir) = workspace_with_project_and_accounts("extensions-marketplace-entry-wins");
    let market = ScratchDir::new("extensions-marketplace-entry-wins-folder");
    let catalogue = |version: &str| {
        format!(
            r#"{{"name":"hub","plugins":[
                {{"name":"listed","source":"./kit","strict":false,"version":"{version}"}},
                {{"name":"loyal","source":"./loyal","version":"2.0.0"}},
                {{"name":"silent","source":"./silent","strict":false}}
            ]}}"#
        )
    };
    write(
        &market,
        &[
            (".claude-plugin/marketplace.json", &catalogue("2.0.0")),
            (
                "kit/.claude-plugin/plugin.json",
                r#"{"name":"own","version":"9.0.0"}"#,
            ),
            ("kit/.codex-plugin/plugin.json", r#"{"name":"foreign"}"#),
            ("kit/skills/a/SKILL.md", "---\nname: a\n---\n"),
            (
                "loyal/.claude-plugin/plugin.json",
                r#"{"name":"loyal","version":"9.0.0"}"#,
            ),
            (
                "silent/.claude-plugin/plugin.json",
                r#"{"name":"silent","version":"9.0.0","description":"The folder's own."}"#,
            ),
            ("silent/skills/s/SKILL.md", "---\nname: s\n---\n"),
        ],
    );
    let marketplace = add(&state, &market.to_string_lossy(), None).await.unwrap();
    let listed = plugins(&state, &marketplace.id).await;
    let versions: Vec<_> = listed
        .iter()
        .map(|plugin| (plugin.name.as_str(), plugin.version.as_deref()))
        .collect();
    // An entry that says nothing of its version or description is not given the folder's: the
    // installed copy holds only what the entry says.
    assert_eq!(
        versions,
        [
            ("listed", Some("2.0.0")),
            ("loyal", Some("9.0.0")),
            ("silent", None)
        ]
    );
    assert_eq!(listed[2].description, None);
    let silent = install(&state, &marketplace.id, "silent").await.unwrap();
    assert_eq!(silent.version, None);
    assert_eq!(silent.description, None);
    assert_eq!(
        update(&state, &silent.id).await.unwrap().version,
        None,
        "nothing is offered as an update"
    );

    let installed = install(&state, &marketplace.id, "listed").await.unwrap();
    assert_eq!(installed.name, "listed");
    assert_eq!(installed.version.as_deref(), Some("2.0.0"));
    let copy = current_path(&installed);
    let copy_manifest: serde_json::Value = serde_json::from_str(
        &std::fs::read_to_string(copy.join(".claude-plugin/plugin.json")).unwrap(),
    )
    .unwrap();
    assert_eq!(copy_manifest["name"], "listed");
    assert!(
        !copy.join(".codex-plugin/plugin.json").exists(),
        "another format's manifest is not in the copy"
    );
    assert!(
        market.join("kit/.codex-plugin/plugin.json").is_file(),
        "but is still in the marketplace's folder"
    );
    assert_eq!(
        std::fs::read_to_string(market.join("kit/.claude-plugin/plugin.json")).unwrap(),
        r#"{"name":"own","version":"9.0.0"}"#,
        "the marketplace's folder is not written into"
    );

    write(
        &market,
        &[(".claude-plugin/marketplace.json", &catalogue("3.0.0"))],
    );
    let updated = update(&state, &installed.id).await.unwrap();
    assert_eq!(updated.version.as_deref(), Some("3.0.0"));
}

async fn remove_with_plugins(
    state: &Arc<AppState>,
    marketplace: &str,
    extensions: &[&str],
) -> anyhow::Result<Option<Event>> {
    ask(
        state,
        RequestBody::RemoveExtensionMarketplaceWithPlugins {
            marketplace: marketplace.to_string(),
            extensions: extensions.iter().map(|id| id.to_string()).collect(),
        },
    )
    .await
}

/// A Claude Code marketplace named `name` in a folder of its own, offering the plugins `offered`
/// at 1.0.0, each declaring the local MCP server `tool`.
fn folder_market(label: &str, name: &str, offered: &[&str]) -> ScratchDir {
    let market = ScratchDir::new(label);
    let entries: Vec<String> = offered
        .iter()
        .map(|plugin| format!(r#"{{"name":"{plugin}","source":"./plugins/{plugin}"}}"#))
        .collect();
    let catalogue = format!(
        r#"{{"name":"{name}","owner":{{"name":"t"}},"plugins":[{}]}}"#,
        entries.join(",")
    );
    write(&market, &[(".claude-plugin/marketplace.json", &catalogue)]);
    for plugin in offered {
        let dir = market.join("plugins").join(plugin);
        write(
            &dir,
            &[
                (
                    ".claude-plugin/plugin.json",
                    &plugin_json(plugin, Some("1.0.0")),
                ),
                (".mcp.json", r#"{"mcpServers":{"tool":{"command":"t"}}}"#),
            ],
        );
    }
    market
}

/// The library as clients list it: the marketplaces and every package.
fn library(state: &AppState) -> (Vec<ExtensionMarketplace>, Vec<ExtensionPackage>) {
    (
        state.store.list_extension_marketplaces().unwrap(),
        state.store.list_extensions().unwrap(),
    )
}

/// The library changes `events` has announced, by their event's name.
fn announced(events: &mut tokio::sync::broadcast::Receiver<Event>) -> Vec<&'static str> {
    let mut names = Vec::new();
    while let Ok(event) = events.try_recv() {
        match event {
            Event::ExtensionMarketplaceList { .. } => names.push("extension_marketplace_list"),
            Event::ExtensionList { .. } => names.push("extension_list"),
            _ => {}
        }
    }
    names
}

/// What a removal set aside and did not put back or remove.
fn left_aside(state: &AppState) -> usize {
    std::fs::read_dir(state.extensions.root().join(".removing"))
        .map(|entries| entries.count())
        .unwrap_or_default()
}

/// The marketplace goes with every package installed from it, each with all its versions, rules
/// and uses. A package of the same name from another marketplace, one that stayed from an earlier
/// marketplace of this name, and the marketplace's own folder are left as they are.
#[tokio::test]
async fn removing_a_marketplace_with_its_plugins_deletes_exactly_those() {
    let (state, _dir) = workspace_with_project_and_accounts("extensions-cascade");
    let earlier = folder_market("extensions-cascade-earlier", "team-tools", &["relic"]);
    let gone = add(&state, &earlier.to_string_lossy(), None).await.unwrap();
    let relic = install(&state, &gone.id, "relic").await.unwrap();
    ask(
        &state,
        RequestBody::RemoveExtensionMarketplace {
            marketplace: gone.id,
        },
    )
    .await
    .unwrap();

    let market = folder_market(
        "extensions-cascade-market",
        "team-tools",
        &["review-kit", "notes"],
    );
    let other_market = folder_market("extensions-cascade-other", "other-tools", &["review-kit"]);
    let marketplace = add(&state, &market.to_string_lossy(), None).await.unwrap();
    let other = add(&state, &other_market.to_string_lossy(), None)
        .await
        .unwrap();
    let kit = install(&state, &marketplace.id, "review-kit")
        .await
        .unwrap();
    let notes = install(&state, &marketplace.id, "notes").await.unwrap();
    let other_kit = install(&state, &other.id, "review-kit").await.unwrap();
    session_holding(&state, "hub", &kit);
    release_new_version(&market);
    let kit = update(&state, &kit.id).await.unwrap();
    assert_eq!(kit.versions.len(), 2);
    let deleted_dirs: Vec<PathBuf> = kit
        .versions
        .iter()
        .chain(&notes.versions)
        .map(|version| PathBuf::from(&version.path))
        .collect();
    let relic = package(&state, &relic.id);

    let mut events = state.subscribe();
    // Neither the order nor a repeated id matters.
    let reply = remove_with_plugins(&state, &marketplace.id, &[&notes.id, &kit.id, &notes.id])
        .await
        .unwrap();
    assert!(reply.is_none(), "it is answered with ack");

    let (marketplaces, packages) = library(&state);
    assert_eq!(marketplaces, vec![other]);
    let left: Vec<&str> = packages.iter().map(|package| package.id.as_str()).collect();
    assert_eq!(left.len(), 2);
    assert!(left.contains(&relic.id.as_str()) && left.contains(&other_kit.id.as_str()));
    assert_eq!(package(&state, &relic.id), relic);
    assert_eq!(package(&state, &other_kit.id), other_kit);
    assert!(current_path(&relic).is_dir() && current_path(&other_kit).is_dir());
    assert!(!state
        .store
        .extension_rules(&other_kit.id)
        .unwrap()
        .is_empty());

    for dir in &deleted_dirs {
        assert!(!dir.exists(), "{}", dir.display());
    }
    assert_eq!(left_aside(&state), 0);
    for id in [&kit.id, &notes.id] {
        let gone: anyhow::Error = state.store.extension_rules(id).unwrap_err().into();
        assert_eq!(code_of(&gone), error_code::UNKNOWN_EXTENSION);
    }
    for version in &kit.versions {
        assert!(state
            .store
            .extension_version_users(&version.id)
            .unwrap()
            .is_empty());
    }
    assert!(state.store.get_session("hub").unwrap().is_some());
    assert!(market
        .join("plugins/review-kit/.claude-plugin/plugin.json")
        .is_file());
    let told = announced(&mut events);
    assert!(told.contains(&"extension_marketplace_list") && told.contains(&"extension_list"));
}

/// Where the packages named are not the ones the marketplace has now, whichever way they differ,
/// nothing is removed and no client is told of a change. A marketplace that is not recorded is
/// refused as such.
#[tokio::test]
async fn removing_a_marketplace_with_other_plugins_than_it_has_changes_nothing() {
    let (state, _dir) = workspace_with_project_and_accounts("extensions-cascade-changed");
    let market = folder_market(
        "extensions-cascade-changed-market",
        "team-tools",
        &["review-kit", "notes"],
    );
    let other_market = folder_market(
        "extensions-cascade-changed-other",
        "other-tools",
        &["review-kit"],
    );
    let marketplace = add(&state, &market.to_string_lossy(), None).await.unwrap();
    let other = add(&state, &other_market.to_string_lossy(), None)
        .await
        .unwrap();
    let kit = install(&state, &marketplace.id, "review-kit")
        .await
        .unwrap();
    let notes = install(&state, &marketplace.id, "notes").await.unwrap();
    let foreign = install(&state, &other.id, "review-kit").await.unwrap();
    let before = library(&state);
    let mut events = state.subscribe();

    for (what, named) in [
        ("none", vec![]),
        ("one installed since", vec![kit.id.as_str()]),
        (
            "one deleted since",
            vec![kit.id.as_str(), notes.id.as_str(), "deleted"],
        ),
        (
            "one of another marketplace too",
            vec![kit.id.as_str(), notes.id.as_str(), foreign.id.as_str()],
        ),
        (
            "one swapped for another marketplace's",
            vec![kit.id.as_str(), foreign.id.as_str()],
        ),
    ] {
        let refused = remove_with_plugins(&state, &marketplace.id, &named)
            .await
            .unwrap_err();
        assert_eq!(
            code_of(&refused),
            error_code::EXTENSION_MARKETPLACE_PLUGINS_CHANGED,
            "{what}"
        );
        assert_eq!(param_of(&refused, "marketplace"), marketplace.id, "{what}");
        assert_eq!(param_of(&refused, "name"), "team-tools", "{what}");
        assert_eq!(library(&state), before, "{what}");
    }
    for package in &before.1 {
        assert!(current_path(package).is_dir(), "{}", package.name);
    }
    assert_eq!(
        code_of(
            &remove_with_plugins(&state, "missing", &[&kit.id])
                .await
                .unwrap_err()
        ),
        error_code::UNKNOWN_EXTENSION_MARKETPLACE
    );
    assert!(announced(&mut events).is_empty());
}

/// Gives `package`'s MCP server `tool` the secret `value`.
async fn give_secret(state: &Arc<AppState>, package: &ExtensionPackage, value: &str) {
    ask(
        state,
        RequestBody::UpdatePluginServer {
            extension: package.id.clone(),
            server: "tool".to_string(),
            variables: None,
            env: Some(Some(BTreeMap::from([(
                "TOKEN".to_string(),
                ConnectorValueInput::Secret {
                    value: Some(value.to_string()),
                    set: true,
                },
            )]))),
            headers: None,
            oauth: None,
            base_revision: None,
        },
    )
    .await
    .unwrap();
}

/// A store that refuses the last of the removal's writes leaves the marketplace, every package with
/// its versions, rules, uses and secrets, and the files as they were, and the same request goes
/// through once the store takes writes again.
#[tokio::test]
async fn a_failed_removal_of_a_marketplace_with_its_plugins_puts_everything_back() {
    let (state, dir) = workspace_with_project_and_accounts("extensions-cascade-fails");
    let market = folder_market(
        "extensions-cascade-fails-market",
        "team-tools",
        &["review-kit", "notes"],
    );
    let marketplace = add(&state, &market.to_string_lossy(), None).await.unwrap();
    let kit = install(&state, &marketplace.id, "review-kit")
        .await
        .unwrap();
    let notes = install(&state, &marketplace.id, "notes").await.unwrap();
    session_holding(&state, "hub", &kit);
    give_secret(&state, &kit, "one").await;
    release_new_version(&market);
    let held_version = kit.current_version.clone();
    let kit = update(&state, &kit.id).await.unwrap();
    assert_eq!(kit.versions.len(), 2);
    let before = library(&state);
    let rules = state.store.extension_rules(&kit.id).unwrap();
    let secrets = state.secrets.memory().items();
    assert_eq!(secrets.len(), 1);
    let connection = rusqlite::Connection::open(dir.join("octoboard.db")).unwrap();
    connection
        .execute_batch(
            "CREATE TRIGGER refuse_marketplace_delete BEFORE DELETE ON extension_marketplaces
             BEGIN SELECT RAISE(ABORT, 'refused'); END;",
        )
        .unwrap();
    let mut events = state.subscribe();

    remove_with_plugins(&state, &marketplace.id, &[&kit.id, &notes.id])
        .await
        .unwrap_err();
    assert_eq!(library(&state), before);
    assert_eq!(state.store.extension_rules(&kit.id).unwrap(), rules);
    assert_eq!(
        state.store.extension_version_users(&held_version).unwrap(),
        ["hub"]
    );
    assert_eq!(state.secrets.memory().items(), secrets);
    for version in kit.versions.iter().chain(&notes.versions) {
        assert!(
            Path::new(&version.path)
                .join(".claude-plugin/plugin.json")
                .is_file(),
            "{}",
            version.path
        );
    }
    assert_eq!(left_aside(&state), 0);
    assert!(announced(&mut events).is_empty());

    connection
        .execute_batch("DROP TRIGGER refuse_marketplace_delete;")
        .unwrap();
    remove_with_plugins(&state, &marketplace.id, &[&kit.id, &notes.id])
        .await
        .unwrap();
    assert_eq!(library(&state), (Vec::new(), Vec::new()));
    assert!(!current_path(&kit).exists() && !current_path(&notes).exists());
    assert!(state.secrets.memory().items().is_empty());
}

/// When one package's files cannot be set aside after another's were, those are put back and no
/// record is touched; the same request goes through once the files can be moved.
///
/// Unix only: the move is made to fail by a file standing where the package's directory was, which
/// Windows reports as a path that is not there, and such a version is passed over.
#[cfg(unix)]
#[tokio::test]
async fn a_removal_that_fails_after_setting_some_files_aside_puts_them_back() {
    let (state, dir) = workspace_with_project_and_accounts("extensions-cascade-partway");
    let market = folder_market(
        "extensions-cascade-partway-market",
        "team-tools",
        &["review-kit", "notes"],
    );
    let marketplace = add(&state, &market.to_string_lossy(), None).await.unwrap();
    let mut packages = [
        install(&state, &marketplace.id, "review-kit")
            .await
            .unwrap(),
        install(&state, &marketplace.id, "notes").await.unwrap(),
    ];
    // The packages are set aside in the order of their ids: the last one is made to fail.
    packages.sort_by(|a, b| a.id.cmp(&b.id));
    let [moved, stuck] = &packages;
    let before = library(&state);
    let stuck_dir = current_path(stuck).parent().unwrap().to_path_buf();
    let elsewhere = dir.join("elsewhere");
    std::fs::rename(&stuck_dir, &elsewhere).unwrap();
    std::fs::write(&stuck_dir, "in the way").unwrap();
    let mut events = state.subscribe();

    remove_with_plugins(&state, &marketplace.id, &[&moved.id, &stuck.id])
        .await
        .unwrap_err();
    assert_eq!(library(&state), before);
    assert!(current_path(moved)
        .join(".claude-plugin/plugin.json")
        .is_file());
    assert_eq!(left_aside(&state), 0);
    assert!(announced(&mut events).is_empty());

    std::fs::remove_file(&stuck_dir).unwrap();
    std::fs::rename(&elsewhere, &stuck_dir).unwrap();
    remove_with_plugins(&state, &marketplace.id, &[&moved.id, &stuck.id])
        .await
        .unwrap();
    assert_eq!(library(&state), (Vec::new(), Vec::new()));
    assert!(!current_path(moved).exists() && !stuck_dir.exists());
}

/// Files that cannot be set aside refuse the removal before any record is touched.
#[tokio::test]
async fn plugins_whose_files_cannot_be_set_aside_keep_their_marketplace() {
    let (state, _dir) = workspace_with_project_and_accounts("extensions-cascade-files");
    let market = folder_market("extensions-cascade-files-market", "team-tools", &["notes"]);
    let marketplace = add(&state, &market.to_string_lossy(), None).await.unwrap();
    let notes = install(&state, &marketplace.id, "notes").await.unwrap();
    let before = library(&state);
    let aside = state.extensions.root().join(".removing");
    let _ = std::fs::remove_dir_all(&aside);
    std::fs::write(&aside, "in the way").unwrap();

    remove_with_plugins(&state, &marketplace.id, &[&notes.id])
        .await
        .unwrap_err();
    assert_eq!(library(&state), before);
    assert!(current_path(&notes).is_dir());
}

/// The secrets the marketplace's plugins were given leave the credential store with them, and
/// those of another marketplace's plugin stay.
#[tokio::test]
async fn removing_a_marketplace_with_its_plugins_removes_their_secrets() {
    let (state, _dir) = workspace_with_project_and_accounts("extensions-cascade-secrets");
    let market = folder_market(
        "extensions-cascade-secrets-market",
        "team-tools",
        &["review-kit", "notes"],
    );
    let other_market = folder_market(
        "extensions-cascade-secrets-other",
        "other-tools",
        &["review-kit"],
    );
    let marketplace = add(&state, &market.to_string_lossy(), None).await.unwrap();
    let other = add(&state, &other_market.to_string_lossy(), None)
        .await
        .unwrap();
    let kit = install(&state, &marketplace.id, "review-kit")
        .await
        .unwrap();
    let notes = install(&state, &marketplace.id, "notes").await.unwrap();
    let foreign = install(&state, &other.id, "review-kit").await.unwrap();
    for (package, value) in [(&kit, "one"), (&notes, "two"), (&foreign, "kept")] {
        give_secret(&state, package, value).await;
    }
    assert_eq!(state.secrets.memory().items().len(), 3);

    remove_with_plugins(&state, &marketplace.id, &[&kit.id, &notes.id])
        .await
        .unwrap();
    let left: Vec<String> = state.secrets.memory().items().values().cloned().collect();
    assert_eq!(left, ["kept"]);
}

/// A git marketplace's copy goes with it and its plugins; the repository it was cloned from is
/// not touched.
#[tokio::test]
async fn removing_a_git_marketplace_with_its_plugins_leaves_the_repository_alone() {
    let (state, _dir) = workspace_with_project_and_accounts("extensions-cascade-git");
    let market = repository(
        "extensions-cascade-git-repo",
        &[
            (
                ".agents/plugins/marketplace.json",
                r#"{"name":"versions-mkt","plugins":[
                    {"name":"gamma","version":"3.0.0",
                     "source":{"source":"local","path":"./plugins/gamma"}}]}"#,
            ),
            ("plugins/gamma/skills/g/SKILL.md", "---\nname: g\n---\nG.\n"),
        ],
    );
    let marketplace = add(&state, &file_url(&market), None).await.unwrap();
    let gamma = install(&state, &marketplace.id, "gamma").await.unwrap();
    let copy = state.extensions.marketplace_copy_dir(&marketplace.id);
    assert!(copy.is_dir());

    remove_with_plugins(&state, &marketplace.id, &[&gamma.id])
        .await
        .unwrap();
    assert!(!copy.exists());
    assert!(!current_path(&gamma).exists());
    assert_eq!(library(&state), (Vec::new(), Vec::new()));
    assert!(market.join("plugins/gamma/skills/g/SKILL.md").is_file());
    assert!(market.join(".git").is_dir());
}

/// Of two clients that confirm the same removal at once, one removes it and the other is told the
/// marketplace is gone.
#[tokio::test]
async fn two_removals_of_a_marketplace_with_its_plugins_do_not_interleave() {
    let (state, _dir) = workspace_with_project_and_accounts("extensions-cascade-twice");
    let market = folder_market(
        "extensions-cascade-twice-market",
        "team-tools",
        &["review-kit", "notes"],
    );
    let marketplace = add(&state, &market.to_string_lossy(), None).await.unwrap();
    let kit = install(&state, &marketplace.id, "review-kit")
        .await
        .unwrap();
    let notes = install(&state, &marketplace.id, "notes").await.unwrap();
    let named = [kit.id.as_str(), notes.id.as_str()];

    let (first, second) = tokio::join!(
        remove_with_plugins(&state, &marketplace.id, &named),
        remove_with_plugins(&state, &marketplace.id, &named),
    );
    let refused = match (first, second) {
        (Ok(_), Err(refused)) | (Err(refused), Ok(_)) => refused,
        other => panic!("exactly one of them removes it, not {other:?}"),
    };
    assert_eq!(code_of(&refused), error_code::UNKNOWN_EXTENSION_MARKETPLACE);
    assert_eq!(library(&state), (Vec::new(), Vec::new()));
}
