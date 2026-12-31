import React, { useId, useMemo, useRef, useState } from "react";

import { settingText } from "../settings/accounts/providerSettingCopy";
import { applyCompatibility } from "../agents/launchCompatibility";
import { orderedAccounts } from "../accounts/accountOrder";
import { accountDisabled } from "../accounts/choiceEntries";
import { workspaceAccount, resolveProjectAccount, settledProjectAccount } from "../accounts/accountInheritance";
import { changedLaunch, changedProjectAccounts, readLaunch, readProjectAccounts, withAgent, restoreLaunchField, launchFieldValue } from "../agents/agentFields";
import { workspaceProjectLaunch, defaultAccountName, projectSessionAgent, servedAgents } from "../agents/agents";
import { detectionMarkers, providerLabel } from "../agents/providers";
import { agentIconPickerOptions, AgentIcon } from "../components/icons/AgentIcon";
import { DaemonErrorMessage } from "../components/alerts/DaemonErrorMessage";
import { FailureAlert } from "../components/alerts/FailureAlert";
import { useFocusHandoff } from "../components/focus/useFocusHandoff";
import { HelpTip } from "../components/hint/HelpTip";
import { InlineReference } from "../i18n/InlineReference";
import { joinNodes } from "../i18n/joinPhrases";
import { changedGitWorkflowItems, FOLLOWING_GIT_WORKFLOW } from "../git/gitWorkflow";
import type { PlainMessageKey } from "../i18n/catalog";
import { isolate } from "../i18n/isolate";
import { Message, useCurrentLanguage, useT } from "../i18n/react";
import type { Agent, GitWorkflowOverride, Project, ProjectAccount, ProjectSource } from "../protocol";
import { useDaemon, useDaemonStore, useProviders } from "../store";
import { useHostPaths } from "../components/hooks/useHostPaths";
import { ChangedElsewhereAnnouncer } from "../components/announce/ChangedElsewhereAnnouncer";
import { useCheckedEdit } from "../components/hooks/useCheckedEdit";
import { agentFieldPaths, agentPaths } from "../errors/writeConflict";
import { sameValue } from "../values/sameValue";
import { offeredAccountOptions } from "./accountOptions";
import { AdvancedSection } from "../components/form/AdvancedSection";
import { AgentAccountField } from "./AgentAccountField";
import { Dialog } from "../components/dialog/Dialog";
import { useDialogAction, useSubmitValidation } from "../components/dialog/dialogHooks";
import { useDirectoryBrowse } from "../components/dialog/DirectoryPicker";
import { GitWorkflowField } from "./GitWorkflowField";
import { AgentLaunchSection } from "./AgentLaunchSection";
import { LaunchPickers } from "./LaunchSettingsFields";
import { OptionSelect, type Option } from "../components/form/OptionSelect";
import { TagsInput } from "../components/form/TagsInput";
import { tagVocabulary } from "../components/form/tagVocabulary";
import { TextAreaInput } from "../components/form/TextAreaInput";
import { TextInput } from "../components/form/TextInput";
import { fieldHasText } from "../components/form/useTrimmedField";
import { useDetectedAgent } from "./useDetectedAgent";
import { projectNameDefault } from "./projectNameDefault";
import { exceedsTextLimit, PROJECT_DESCRIPTION_LIMIT, PROJECT_NAME_LIMIT } from "../components/form/textLength";
import { knownValues } from "../values/knownValue";

/** Whether a project's `source` is one this build knows; a project of another (a newer daemon's) is edited as a local
 * one, as the source is only chosen when adding. */
const isProjectSource = knownValues<ProjectSource>({ local: true, parent: true, git: true });

const SOURCE_OPTIONS: { value: ProjectSource; label: PlainMessageKey }[] = [
  { value: "local", label: "dialog.project.source.local" },
  { value: "parent", label: "dialog.project.source.parent" },
  { value: "git", label: "dialog.project.source.git" },
];

/** The account picker's option values: `""` inherits the workspace's, which the picker opens on;
 * `"default"` and `"account:<id>"` cannot be taken for one another or for an id. */
const accountValue = (account: ProjectAccount): string =>
  account.kind === "account" ? `account:${account.id}` : account.kind === "default" ? "default" : "";
const accountOfValue = (value: string): ProjectAccount =>
  value.startsWith("account:") ? { kind: "account", id: value.slice("account:".length) } : value === "default" ? { kind: "default" } : { kind: "inherit" };

const INHERIT: ProjectAccount = { kind: "inherit" };

/** How long the path or URL must stay unchanged before the daemon is asked about it; a repository
 * is asked about later, since each ask reaches over the network. */
export const DETECT_DELAY_MS = { local: 400, git: 800 };

/** The refusals of a directory's check that say the path entered is wrong, where any other says the check could not run. */
const LOCATION_PROBLEMS: ReadonlySet<string> = new Set(["path_not_found", "path_not_a_directory"]);

export function ProjectDialog({
  workspaceId,
  project: editing,
  onClose,
}: {
  workspaceId: string;
  /** Editing an existing project when set; association details (source, directory, remote) are
   * managed outside the settings form. */
  project?: Project;
  onClose: () => void;
}): React.ReactElement {
  const t = useT();
  const language = useCurrentLanguage();
  const providers = useProviders();
  const { request } = useDaemon();
  const owner = useDaemonStore((s) => s.workspaces.get(workspaceId));
  // The agent "Same as workspace" resolves to: what a project session of the workspace is of when
  // its project names none.
  const workspaceAgent = owner && projectSessionAgent(owner);
  const agentAvailability = useDaemonStore((s) => s.agentAvailability);
  const served = servedAgents(providers);
  const addedAgents = useDaemonStore((s) => s.settings.added_agents);
  const accounts = useDaemonStore((s) => s.settings.accounts);
  const accountOrder = useDaemonStore((s) => s.settings.account_order);
  const defaultNames = useDaemonStore((s) => s.settings.default_account_names);
  const disabledDefaults = useDaemonStore((s) => s.settings.disabled_default_accounts);
  const [source, setSource] = useState<ProjectSource>(isProjectSource(editing?.source) ? editing.source : "local");
  const defaultCloneDir = useDaemonStore((s) => s.settings.default_clone_dir);
  const { home, style } = useHostPaths();
  // The clone directory is kept apart from the other sources' directory, so switching the source
  // back and forth loses neither; it starts at the default clone directory, which the user may change.
  const [directory, setDirectory] = useState(editing?.path ?? "");
  const [cloneDir, setCloneDir] = useState(defaultCloneDir);
  const path = source === "git" ? cloneDir : directory;
  const setPath = source === "git" ? setCloneDir : setDirectory;
  const [remoteUrl, setRemoteUrl] = useState(editing?.remote_url ?? "");
  // What the form read of the project, which an edit is judged against: only a field the user changed is sent, so a
  // change another client made to a field they left alone is not overwritten, nor conflicts.
  const [read, setRead] = useState(() => ({
    name: editing?.name ?? "",
    default_agent: editing?.default_agent ?? null,
    description: editing?.description ?? "",
    tags: editing?.tags ?? [],
  }));
  const [name, setName] = useState(read.name);
  const [defaultAgent, setDefaultAgent] = useState<Agent | "" | "detect">(read.default_agent ?? "");
  // `"detect"` is the choice only a parent directory offers: each repository found is detected on
  // its own. It is selected on arriving at that source and given up on leaving it.
  const changeSource = (next: ProjectSource) => {
    setSource(next);
    if (next === "parent") setDefaultAgent("detect");
    else if (defaultAgent === "detect") setDefaultAgent("");
  };
  // What the project holds for each agent when the dialog opens, and the edits since: the model and
  // effort, `null` being unset (the agent's own), and the account, which may be inheriting the
  // workspace's. Kept per agent as the values are the agent's own, so a value set for one says nothing
  // about another.
  const [initialLaunch, setInitialLaunch] = useState(() => readLaunch(editing?.launch, served));
  const [launch, setLaunch] = useState(initialLaunch);
  const [initialAccounts, setInitialAccounts] = useState(() => readProjectAccounts(editing?.accounts, served));
  const [accountFields, setAccountFields] = useState(initialAccounts);
  // The project's own git workflow settings when the dialog opens, and the edits since; `null` follows the application-wide value.
  const [initialGitWorkflow, setInitialGitWorkflow] = useState(() => editing?.git_workflow ?? FOLLOWING_GIT_WORKFLOW);
  const [gitWorkflow, setGitWorkflow] = useState(initialGitWorkflow);
  // Whether the Advanced section is open, kept here so it stays open as the section with launch settings and the
  // one without them take each other's place.
  const [advancedExpanded, setAdvancedExpanded] = useState(false);
  const [description, setDescription] = useState(read.description);
  const [tags, setTags] = useState<string[]>(read.tags);
  const stored = useDaemonStore((s) => (editing ? s.projects.get(editing.id) : undefined));
  // Whether the store holds `path` as the form read it: a version that moved over the same value (every one does after a
  // daemon restart) changes nothing of what the form shows.
  const sameAsRead = (path: string) => {
    if (!stored) return true;
    const [field, member = "", key = "", setting = ""] = path.split(".");
    if (field === "name") return stored.name === read.name;
    if (field === "default_agent") return (stored.default_agent ?? "") === (read.default_agent ?? "");
    if (field === "description") return (stored.description ?? "") === read.description;
    if (field === "tags") return sameValue(stored.tags, read.tags);
    if (field === "accounts") return sameValue(stored.accounts?.[member] ?? INHERIT, initialAccounts[member] ?? INHERIT);
    if (field === "launch") return launchFieldValue(stored.launch?.[member], key, setting) === launchFieldValue(initialLaunch[member], key, setting);
    if (field === "git_workflow") {
      return (stored.git_workflow[member as keyof GitWorkflowOverride] ?? null) === (initialGitWorkflow[member as keyof GitWorkflowOverride] ?? null);
    }
    return true;
  };
  // Whether the user changed `path`'s field from what the form read, which is what makes its replacement worth announcing.
  const editedFromRead = (path: string) => {
    const [field, member = "", key = "", setting = ""] = path.split(".");
    if (field === "name") return name !== read.name;
    if (field === "default_agent") return (defaultAgent === "" || defaultAgent === "detect" ? null : defaultAgent) !== read.default_agent;
    if (field === "description") return description.trim() !== read.description;
    if (field === "tags") return !sameValue(tags, read.tags);
    if (field === "accounts") return !sameValue(accountFields[member] ?? INHERIT, initialAccounts[member] ?? INHERIT);
    if (field === "launch") return launchFieldValue(launch[member], key, setting) !== launchFieldValue(initialLaunch[member], key, setting);
    if (field === "git_workflow") return (gitWorkflow[member as keyof GitWorkflowOverride] ?? null) !== (initialGitWorkflow[member as keyof GitWorkflowOverride] ?? null);
    return false;
  };
  // The label of the field a path belongs to, as the dialog shows it.
  const fieldLabel = (path: string) => {
    const [field, member = "", key = "", setting = ""] = path.split(".");
    if (field === "name") return t("common.name");
    if (field === "default_agent") return t("dialog.project.defaultAgent");
    if (field === "description") return t("dialog.project.description");
    if (field === "tags") return t("dialog.project.tags");
    if (field === "accounts") return t("dialog.agentSettings.account", { agent: isolate(providerLabel(t, providers, member)) });
    // Named with its agent, since the form shows one agent's launch settings and a replaced one may be another's.
    if (field === "launch" && key === "compatibility") {
      return settingText(t, providers, member, setting, "label") ?? settingText(t, providers, member, setting, "heading") ?? setting;
    }
    if (field === "launch") return t(key === "effort" ? "dialog.agentSettings.agentEffort" : "dialog.agentSettings.agentModel", { agent: isolate(providerLabel(t, providers, member)) });
    return t("dialog.project.gitWorkflow.title");
  };
  const resetToStored = (paths: readonly string[]) => {
    if (!stored) return;
    let nextRead = read;
    let nextInitialLaunch = initialLaunch;
    let nextLaunch = launch;
    let nextInitialAccounts = initialAccounts;
    let nextAccounts = accountFields;
    let nextInitialGitWorkflow = initialGitWorkflow;
    let nextGitWorkflow = gitWorkflow;
    for (const path of paths) {
      // The path names the field, then the agent (or the git workflow item) and, for a launch setting, its key.
      const [field, member = "", key = "", setting = ""] = path.split(".");
      if (field === "name") {
        setName(stored.name);
        nextRead = { ...nextRead, name: stored.name };
      } else if (field === "default_agent") {
        setDefaultAgent(stored.default_agent ?? "");
        nextRead = { ...nextRead, default_agent: stored.default_agent };
      } else if (field === "description") {
        setDescription(stored.description ?? "");
        nextRead = { ...nextRead, description: stored.description ?? "" };
      } else if (field === "tags") {
        setTags(stored.tags);
        nextRead = { ...nextRead, tags: stored.tags };
      } else if (field === "accounts") {
        const account = stored.accounts?.[member] ?? INHERIT;
        nextInitialAccounts = withAgent(nextInitialAccounts, member, account);
        nextAccounts = withAgent(nextAccounts, member, account);
      } else if (field === "launch") {
        nextInitialLaunch = restoreLaunchField(nextInitialLaunch, member, stored.launch?.[member], key, setting);
        nextLaunch = restoreLaunchField(nextLaunch, member, stored.launch?.[member], key, setting);
      } else if (field === "git_workflow") {
        const value = stored.git_workflow[member as keyof GitWorkflowOverride] ?? null;
        nextInitialGitWorkflow = { ...nextInitialGitWorkflow, [member]: value };
        nextGitWorkflow = { ...nextGitWorkflow, [member]: value };
      }
    }
    setRead(nextRead);
    setInitialLaunch(nextInitialLaunch);
    setLaunch(nextLaunch);
    setInitialAccounts(nextInitialAccounts);
    setAccountFields(nextAccounts);
    setInitialGitWorkflow(nextInitialGitWorkflow);
    setGitWorkflow(nextGitWorkflow);
  };
  // The tags to offer are the ones this workspace's projects carry now; there is no registry of them.
  const projects = useDaemonStore((s) => s.projects);
  const knownTags = useMemo(
    () => tagVocabulary([...projects.values()].filter((p) => p.workspace_id === workspaceId).map((p) => p.tags)),
    [projects, workspaceId],
  );
  const directoryBrowse = useDirectoryBrowse(path, setPath);
  const { busy, run } = useDialogAction(undefined, t(editing ? "dialog.project.saveFailedTitle" : "dialog.project.addFailedTitle"));
  const edit = useCheckedEdit(editing?.versions ?? {}, stored?.versions, { same: sameAsRead, edited: editedFromRead, reset: resetToStored, writing: busy });

  // A single directory's agent is read as its path is entered, a git remote's by probing it, which
  // also checks the remote can be read. A parent directory has no pre-read: each repository found
  // is detected on adding.
  const { detection, retry: retryDetection } = useDetectedAgent(
    request,
    editing
      ? undefined
      : source === "local" && path
        ? { type: "detect_directory_agent", path }
        : source === "git" && remoteUrl
          ? { type: "probe_git_remote", remote_url: remoteUrl }
          : undefined,
    source === "git" ? DETECT_DELAY_MS.git : DETECT_DELAY_MS.local,
    setDefaultAgent,
  );
  // Whatever the form asks the daemon about locks the fields below it until the answer for what is
  // entered now has arrived: a failure keeps them locked, and a git URL is asked about from the
  // first character, so it stays locked while empty too.
  const detectionAlertId = useId();
  // A retry of the remote's check that succeeds takes the alert, and the Try again focused in it, away: focus goes
  // back to the Repository URL, the field the alert was about.
  const urlFieldRef = useRef<HTMLDivElement>(null);
  const pathFieldRef = useRef<HTMLDivElement>(null);
  const urlFieldHandoff = useFocusHandoff(() => urlFieldRef.current?.querySelector("input")?.focus());
  const directoryDescriptionId = useId();
  const directoryDescription = source === "local" ? detection.status === "checking" ? t("dialog.project.pathChecking")
    : detection.status === "ready" && detection.directoryExists === false ? t("dialog.project.createEmptyHint") : undefined : undefined;
  // The lookup found the location wrong (no such path, not a directory): that is the location field's own error.
  const locationProblem = source === "local" && detection.status === "failed" && typeof detection.error !== "string" && LOCATION_PROBLEMS.has(detection.error.code) ? detection.error : undefined;
  const detectionAlert = detection.status === "failed" && !locationProblem ? (
    // A lookup the form makes on its own that could not run, so its failure is an Alert directly under the field
    // it is about, whose text describes that field. Where the lookup is a git remote's, Try again asks it again as a
    // person (`useDetectedAgent`): the typed lookups keep to the daemon's cached look for a `git`, so one installed
    // since is found only by this.
    <FailureAlert
      textId={detectionAlertId}
      announce
      title={t("dialog.project.detectFailedTitle")}
      message={detection.error}
      onRetry={source === "git" ? retryDetection : undefined}
      pending={detection.retrying}
      focusFallback={() => (source === "git" ? urlFieldRef : pathFieldRef).current?.querySelector("input")}
      attempt={detection.attempt}
    />
  ) : undefined;
  const locked = !editing && (source === "git" ? detection.status !== "ready" : detection.status === "checking" || detection.status === "failed");

  // `path` is required for the `local` and `parent` sources; `git` needs no check here, since its
  // `path` the daemon defaults when blank and a blank URL keeps the form locked. Checked here so an
  // obviously incomplete request never reaches the daemon only to come back as a raw "`path` is
  // required" field-name error.
  // A parent directory adds a project per repository it finds, so the name and the description,
  // which each belong to one project, are neither shown nor sent.
  const addsParent = !editing && source === "parent";
  const pathError = !editing && source !== "git" && !path ? t("dialog.project.directoryRequired") : undefined;
  // `name: name || undefined` below means "blank leaves it alone" everywhere else this pattern is
  // used (the field is genuinely optional on creation), but here blanking it out and saving would
  // silently keep the old name instead of doing what the empty field visually suggests.
  const nameError = addsParent ? undefined : editing && !fieldHasText(name) ? t("dialog.nameRequired")
    : exceedsTextLimit(name, PROJECT_NAME_LIMIT, read.name) ? t("daemon.field_too_long.name", { limit: PROJECT_NAME_LIMIT }) : undefined;
  const descriptionError = !addsParent && exceedsTextLimit(description, PROJECT_DESCRIPTION_LIMIT, read.description)
    ? t("daemon.field_too_long.description", { limit: PROJECT_DESCRIPTION_LIMIT }) : undefined;
  const { shown, attempt } = useSubmitValidation();

  // The agent the account picker belongs to: the one picked, else the workspace's
  // project session agent for "Same as workspace", and none for "Detect from files", which
  // stands for a different agent per repository.
  const agent = defaultAgent === "detect" ? undefined : defaultAgent === "" ? workspaceAgent : defaultAgent;
  // Offered only where there is something to choose between: an agent with no account of its own
  // has the workspace's reference to inherit and nothing else.
  const ownAccounts = agent ? accounts.filter((account) => account.agent === agent) : [];
  const workspaceAccountId = owner && agent ? workspaceAccount(owner, agent, accounts) : null;
  const picked = agent ? settledProjectAccount(accountFields[agent], agent, accounts) : INHERIT;
  const saved = agent ? settledProjectAccount(initialAccounts[agent], agent, accounts) : INHERIT;
  const accountFor = (tab: Agent) => resolveProjectAccount(
    settledProjectAccount(accountFields[tab], tab, accounts),
    owner ? workspaceAccount(owner, tab, accounts) : null,
  );

  const submit = () => {
    if (locked || !attempt(pathError, nameError, descriptionError)) return;
    void run(async () => {
      // Under "Detect from files" the controls are out of sight, so what was set in them is not sent.
      const sent = defaultAgent === "detect" ? initialLaunch : launch;
      const sentAccounts = defaultAgent === "detect" ? initialAccounts : accountFields;
      const trimmedDescription = addsParent ? "" : description.trim();
      // On add every item starts out following, so what changed is what the project holds a value of its own for.
      const gitWorkflowChanges = changedGitWorkflowItems(gitWorkflow, initialGitWorkflow);
      const gitWorkflowChanged = Object.keys(gitWorkflowChanges).length > 0;
      if (editing) {
        const chosenAgent = defaultAgent === "" || defaultAgent === "detect" ? null : defaultAgent;
        const scalars = {
          ...(name !== read.name && { name }),
          // "" ("Same as workspace") means following the workspace's default, which on the wire
          // is an explicit `null` (clear), never an omitted field — omitting it means "leave
          // whatever was there alone" instead.
          ...(chosenAgent !== read.default_agent && { default_agent: chosenAgent }),
          // The whole list: a present array replaces the tags.
          ...(!sameValue(tags, read.tags) && { tags }),
          // Cleared with an explicit `null`.
          ...(trimmedDescription !== read.description && { description: trimmedDescription || null }),
        };
        const launchChanges = changedLaunch("update", sent, initialLaunch);
        const accountChanges = changedProjectAccounts("update", sentAccounts, initialAccounts);
        // The paths of what is sent, each written as it is on the record, are what the write is based on.
        const paths = [
          ...Object.keys(scalars),
          ...agentPaths("accounts", accountChanges),
          ...agentFieldPaths("launch", launchChanges),
          ...Object.keys(gitWorkflowChanges).map((item) => `git_workflow.${item}`),
        ];
        await request({
          type: "update_project",
          project: editing.id,
          ...scalars,
          launch: launchChanges,
          accounts: accountChanges,
          // Only the items that changed, `null` for one that goes back to following the application-wide value.
          ...(gitWorkflowChanged && { git_workflow: gitWorkflowChanges }),
          base_versions: edit.base(paths),
        }).catch((error: unknown) => {
          edit.refused(error);
          throw error;
        });
      } else {
        await request({
          type: "add_project",
          workspace_id: workspaceId,
          source,
          path: path || undefined,
          remote_url: source === "git" ? remoteUrl : undefined,
          name: addsParent ? undefined : name || undefined,
          default_agent: defaultAgent === "" || defaultAgent === "detect" ? undefined : defaultAgent,
          // What the form shows is what is stored: "Same as workspace" is not detected again,
          // whether it was preselected after a pre-read or chosen; only "Detect from files" is.
          detect_default_agent: defaultAgent === "detect" ? undefined : false,
          launch: changedLaunch("create", sent, initialLaunch),
          accounts: changedProjectAccounts("create", sentAccounts, initialAccounts),
          tags,
          ...(trimmedDescription && { description: trimmedDescription }),
          // Only the items set to a value of their own; the rest follow the application-wide value.
          ...(gitWorkflowChanged && { git_workflow: gitWorkflowChanges }),
        });
      }
      onClose();
    });
  };

  // `""` is "Same as workspace": the project sets none and follows its workspace's project session
  // agent (the "Which agent a session uses" section of docs/product/opening-sessions.md); the option names
  // that agent in a badge, its icon faded, so it says what it resolves to.
  const defaultAgentOptions: Option<Agent | "" | "detect">[] = [
    ...(addsParent ? [{ value: "detect" as const, label: t("dialog.project.agentDetect") }] : []),
    {
      value: "",
      label: t("dialog.agentSettings.sameAsWorkspace"),
      badge: workspaceAgent && providerLabel(t, providers, workspaceAgent),
      badgeInLabel: true,
      icon: workspaceAgent && <AgentIcon agent={workspaceAgent} className="size-4 opacity-50" />,
    },
    ...agentIconPickerOptions(t, agentAvailability, addedAgents, providers, defaultAgent === "" || defaultAgent === "detect" ? undefined : defaultAgent),
  ];
  const workflow = <GitWorkflowField value={gitWorkflow} onChange={setGitWorkflow} isDisabled={locked} />;

  const detectionShown = source === "local" && !shown(pathError) && detectionAlert;
  const directoryDescribedBy = [directoryDescription && directoryDescriptionId, detectionShown && detectionAlertId].filter(Boolean).join(" ");
  return (
    <>
      <Dialog
        size="lg"
        title={editing ? t("dialog.project.edit") : t("dialog.project.add")}
        onClose={onClose}
        submitLabel={editing ? t("common.save") : t("common.add")}
        busy={busy}
        submitDisabled={locked}
        onSubmit={submit}
      >
        <ChangedElsewhereAnnouncer count={edit.replaced.count} labels={edit.replaced.paths.map(fieldLabel)} onSaid={edit.said} />
        {!editing && <OptionSelect label={t("dialog.project.source")} options={SOURCE_OPTIONS.map((option) => ({ ...option, label: t(option.label) }))} value={source} onChange={changeSource} />}
        {!editing && source === "git" && (
          <div ref={urlFieldRef} className="flex flex-col gap-2" {...urlFieldHandoff}>
            <TextInput
              label={t("dialog.project.repositoryUrl")}
              value={remoteUrl}
              onChange={setRemoteUrl}
              dir="ltr"
              placeholder={t("dialog.project.urlExample")}
              description={detection.status === "checking" ? t("dialog.project.urlChecking") : undefined}
              describedBy={detectionAlert ? detectionAlertId : undefined}
            />
            {detectionAlert}
          </div>
        )}
        {!editing && (
          <div ref={pathFieldRef} className="flex flex-col gap-2">
            <TextInput
              label={source === "git" ? t("dialog.project.cloneInto") : t("dialog.project.directory")}
              value={path}
              onChange={setPath}
              // The clone directory's placeholder is a value (the default location), the folder's an example.
              dir={source === "git" ? "ltr" : undefined}
              ltrValue={source !== "git"}
              // The first text field when adding; the source picker above it is not one, and the
              // repository URL only appears after a switch, which must not take focus off the picker.
              autoFocus
              placeholder={source === "git" ? defaultCloneDir : t("dialog.project.directoryExample")}
              description={directoryDescription && <span id={directoryDescriptionId}>{directoryDescription}</span>}
              errorMessage={shown(pathError) ?? (locationProblem && <DaemonErrorMessage error={locationProblem} part="summary" />)}
              describedBy={directoryDescribedBy || undefined}
              isDisabled={source === "git" && locked}
              trailing={directoryBrowse.browseButton({ disabled: source === "git" && locked })}
            />
            {detectionShown}
          </div>
        )}
        {!addsParent && (
          <TextInput
            label={t("common.name")}
            value={name}
            onChange={setName}
            autoFocus={!!editing}
            placeholder={editing ? t("dialog.project.namePlaceholder") : projectNameDefault(source, path, remoteUrl, home ?? null, style) ?? t(source === "git" ? "dialog.project.repositoryNameDefault" : "dialog.project.directoryNameDefault")}
            description={editing ? undefined : t("dialog.project.nameHint")}
            errorMessage={shown(nameError)}
            characterLimit={PROJECT_NAME_LIMIT}
            isDisabled={locked}
          />
        )}
        {!addsParent && (
          <TextAreaInput
            label={t("dialog.project.description")}
            value={description}
            onChange={setDescription}
            placeholder={t("dialog.project.descriptionPlaceholder")}
            description={t("dialog.project.descriptionNote")}
            errorMessage={shown(descriptionError)}
            characterLimit={PROJECT_DESCRIPTION_LIMIT}
            rows={3}
            isDisabled={locked}
          />
        )}
        <TagsInput
          label={t("dialog.project.tags")}
          value={tags}
          onChange={setTags}
          suggestions={knownTags}
          placeholder={t(tags.length ? "dialog.project.addTag" : "dialog.project.noTags")}
          isDisabled={locked}
        />
        <AgentAccountField
          label={t("dialog.project.defaultAgent")}
          options={defaultAgentOptions}
          value={defaultAgent}
          onChange={setDefaultAgent}
          help={
            addsParent ? (
              <HelpTip label={t("dialog.project.agentDetectHelp")}>
                <Message
                  id="dialog.project.agentDetectMechanism"
                  params={{
                    detect: <InlineReference dir="auto" wrap>{t("dialog.project.agentDetect")}</InlineReference>,
                    markers: joinNodes(language, detectionMarkers(providers), (marker, key) => <InlineReference key={key} monospace wrap>{marker}</InlineReference>, "long"),
                  }}
                />
              </HelpTip>
            ) : undefined
          }
          description={addsParent ? t("dialog.project.agentDetectHint") : undefined}
          isDisabled={locked}
          account={
            agent && ownAccounts.length > 0
              ? {
                label: t("dialog.agentSettings.account", { agent: isolate(providerLabel(t, providers, agent)) }),
                options: [
                  {
                    value: accountValue(INHERIT),
                    label: t("dialog.agentSettings.sameAsWorkspace"),
                    badge: ownAccounts.find((account) => account.id === workspaceAccountId)?.name ?? defaultAccountName(t, defaultNames, agent),
                    badgeInLabel: true,
                  },
                  // A turned-off account is hidden, but for the one the project pinned when the dialog opened (or
                  // pins now), which stays, marked.
                  ...offeredAccountOptions(
                    t,
                    orderedAccounts(agent, accounts, accountOrder).map((account) => ({
                      value: accountValue(account ? { kind: "account", id: account.id } : { kind: "default" }),
                      label: account?.name ?? defaultAccountName(t, defaultNames, agent),
                      off: accountDisabled(accounts, disabledDefaults, agent, account?.id ?? null),
                    })),
                    accountValue(picked),
                    accountValue(saved),
                  ),
                ],
                value: accountValue(picked),
                onChange: (value) => setAccountFields({ ...accountFields, [agent]: accountOfValue(value) }),
              }
              : undefined
          }
        />
        {agent ? (
          <AgentLaunchSection
            defaultAgent={agent}
            expanded={advancedExpanded}
            onExpandedChange={setAdvancedExpanded}
            stores={(tab) => !!(launch[tab].model || launch[tab].effort || Object.keys(launch[tab].compatibility).length)}
            accountFor={accountFor}
            renderFields={(models) => {
              const tab = models.agent;
              return (
                <div className="flex flex-col gap-4">
                  <LaunchPickers
                    launch={models}
                    model={launch[tab].model}
                    effort={launch[tab].effort}
                    onModelChange={(model) => setLaunch({ ...launch, [tab]: { ...launch[tab], model } })}
                    onEffortChange={(effort) => setLaunch({ ...launch, [tab]: { ...launch[tab], effort } })}
                    inherit={owner ? workspaceProjectLaunch(owner, tab) : undefined}
                    isDisabled={locked}
                    compatibility={{ value: launch[tab].compatibility,
                      onChange: (changes) => setLaunch({ ...launch, [tab]: { ...launch[tab], compatibility: applyCompatibility(launch[tab].compatibility, changes) } }),
                      inherit: owner ? workspaceProjectLaunch(owner, tab).compatibility : undefined,
                      followLabel: "dialog.agentSettings.sameAsWorkspace",
                    }}
                  />
                </div>
              );
            }}
          >
            {workflow}
          </AgentLaunchSection>
        ) : (
          <AdvancedSection expanded={advancedExpanded} onExpandedChange={setAdvancedExpanded}>
            {workflow}
          </AdvancedSection>
        )}
      </Dialog>
      {directoryBrowse.picker}
    </>
  );
}
