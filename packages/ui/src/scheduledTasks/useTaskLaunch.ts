import { useState } from "react";

import { defaultSessionAgent } from "../agents/agents";
import { useLaunchChoice } from "../dialogs/useLaunchChoice";
import type { Agent, Workspace, Project, ScheduledTaskLaunch } from "../protocol";
import { useDaemonStore } from "../store";
import { followLaunch, type LaunchFollow } from "./taskDraft";
import { isAutomaticLaunch, launchOf, launchPresetOf, sameLaunchSettings, type TaskFields } from "./taskFields";

/** The model, effort and switches `launch` holds, as the pickers' overrides. */
function overridesOf(launch: ScheduledTaskLaunch) {
  return { model: launch.model, effort: launch.effort, compatibility: launch.compatibility };
}

/**
 * The launch part of the Scheduled tasks form's draft: the agent, the account and the launch settings, which are the
 * session dialog's launch choice (`useLaunchChoice`), and the `launch` they build with the name and the hub session
 * the fields hold (`keepsOwner`: whether the hub session to report to is kept, as it is for a project task).
 *
 * The pickers start from the form's base launch (`base`: the saved task's, overlaid with the one a save of the form sent
 * that has not reached it; none for a new task) and are one part of the draft (`TaskDraft`): the launch is the user's
 * edit while what they build differs from the base, and is none once it equals it, whichever picker was used. When the
 * base moves, pickers that built the base before it moved go back to it, so what is saved is never a mix of the saved
 * task's agent and the pickers' model, while pickers that built anything else keep it (`followLaunch`); after a refused
 * save (`keep`) they keep what they hold either way. Within the launch, the agent and the account are the start's until
 * one of the two pickers is used, or after they are picked back to it (a launch that leaves its account to its target is
 * not given an account by a change to the model), and the model, effort and switches are the start's until one is
 * changed; a start whose agent or account can no longer be picked shows both pickers empty (`gone`), as the session
 * dialog does, and is built as it is until one is picked.
 *
 * Each agent's accounts have an Automatic of their own (`accountAutomatic`), the account of a new task and of another
 * agent picked: the launch then names the agent alone. An account picked and then removed goes back to it, rather
 * than to another account.
 *
 * Automatic stands beside the agents (`automatic`): the launch then names no agent, account or setting, and each run
 * picks them. A new task starts on it, and so does a saved one that names neither an agent nor an account, whose model,
 * effort and switches are kept as they are until an agent is picked. Those are read from the launch as saved now, so
 * picking Automatic after a save that named an agent brings none back. The pickers behind it keep what they held, so an
 * agent picked again finds its account and settings as they were.
 */
export function useTaskLaunch({ base, workspace, project, fields, keepsOwner }: {
  base: ScheduledTaskLaunch | undefined;
  workspace: Workspace;
  project: Project | undefined;
  fields: Pick<TaskFields, "name" | "boundTo">;
  keepsOwner: boolean;
}) {
  // The base the pickers last started from, and whether the agent or account was picked, or another setting changed,
  // since.
  const [start, setStart] = useState(base);
  const [picked, setPicked] = useState(false);
  const [adjusted, setAdjusted] = useState(false);
  const startsAutomatic = (from: ScheduledTaskLaunch | undefined) => from === undefined || isAutomaticLaunch(from);
  const [automatic, setAutomatic] = useState(startsAutomatic(base));
  const [follow, setFollow] = useState<LaunchFollow>({ base, keep: false });
  const accounts = useDaemonStore((s) => s.settings.accounts);
  const targetAgent = defaultSessionAgent(workspace, project);
  const preset = launchPresetOf(start, accounts, targetAgent);
  const choice = useLaunchChoice(workspace, project, undefined, undefined, preset);
  // The account the launch names; none while it is Automatic.
  const namedAccount = choice.accountPicked ? choice.choice.account : undefined;
  const pickedBack = preset !== undefined && choice.choice.agent === preset.choice.agent && namedAccount === preset.choice.account;
  const startIdentity = start !== undefined && (choice.presetGone || !picked || pickedBack);
  const startSettings = start !== undefined && (choice.presetGone || (!picked && !adjusted));
  /** What the pickers build over `saved`, the task's launch: on Automatic, the settings are the ones it holds while it
   * is on Automatic too. */
  const buildOver = (saved: ScheduledTaskLaunch | undefined): ScheduledTaskLaunch => automatic
    ? launchOf(fields, {}, saved !== undefined && isAutomaticLaunch(saved) ? overridesOf(saved) : undefined, keepsOwner)
    : launchOf(
      fields,
      startIdentity ? start : { agent: choice.choice.agent, account: namedAccount },
      startSettings ? overridesOf(start) : choice.overrides,
      keepsOwner,
    );
  const launch = buildOver(base);

  const startFrom = (to: ScheduledTaskLaunch | undefined) => {
    choice.reset(launchPresetOf(to, accounts, targetAgent));
    setStart(to);
    setAutomatic(startsAutomatic(to));
    setPicked(false);
    setAdjusted(false);
  };
  // Taken during render, so that no render shows the moved base beside pickers that were to follow it.
  const followed = followLaunch(follow, base, buildOver(follow.base));
  if (followed) {
    setFollow(followed.follow);
    if (followed.reset) startFrom(base);
  }

  const { account, launch: settings } = choice;
  return {
    launch,
    /** The launch is the user's: for a saved task, what the pickers build differs from the base; for a new one, which
     * has no base, an agent is picked in place of Automatic. */
    edited: base === undefined ? !automatic : !sameLaunchSettings(launch, base),
    /** Puts the pickers back to the base, for Revert. */
    revert: () => {
      startFrom(base);
      setFollow({ base, keep: false });
    },
    /** The pickers keep what they hold over the next base, which a refused save moves. */
    keep: () => setFollow((current) => ({ ...current, keep: true })),
    /** The agent, the account and the launch settings, as the pickers show and change them. */
    pickers: {
      /** Each run picks the agent: no agent, account or setting is shown as chosen. */
      automatic,
      pickAutomatic: () => setAutomatic(true),
      agent: choice.choice.agent,
      agentOptions: choice.agentOptions,
      /** The start's agent or account can no longer be picked and none has been picked since: both pickers show empty. */
      gone: !automatic && choice.presetGone,
      /** Another agent's account starts on Automatic; the saved task's agent, picked again after Automatic, gets back
       * the account saved with it. */
      pickAgent: (agent: Agent) => {
        const saved = automatic ? launchPresetOf(base, accounts, targetAgent) : undefined;
        setAutomatic(false);
        setPicked(true);
        if (saved?.choice.agent === agent) choice.pickAccount(agent, saved.choice.account);
        else if (choice.presetGone || agent !== choice.choice.agent) choice.pickAccount(agent, undefined);
        else choice.setPickedAgent(agent);
      },
      /** The launch names no account: each run takes a usable one of the agent's, and `account` holds the one a new
       * session would open on, whose models the settings offer. */
      accountAutomatic: !choice.accountPicked,
      pickAutomaticAccount: () => {
        setPicked(true);
        choice.pickAccount(choice.choice.agent, undefined);
      },
      account: {
        ...account,
        onChange: (key: string) => {
          setPicked(true);
          account.onChange(key);
        },
      },
      settings: {
        ...settings,
        compatibility: {
          ...settings.compatibility,
          onChange: (changes: Parameters<typeof settings.compatibility.onChange>[0]) => {
            setAdjusted(true);
            settings.compatibility.onChange(changes);
          },
        },
        onModelChange: (value: string | null) => {
          setAdjusted(true);
          settings.onModelChange(value);
        },
        onEffortChange: (value: string | null) => {
          setAdjusted(true);
          settings.onEffortChange(value);
        },
      },
    },
  };
}
