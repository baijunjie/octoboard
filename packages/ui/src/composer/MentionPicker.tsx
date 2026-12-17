import { CircleAlert, Folder, MessageSquare, Sparkles } from "lucide-react";
import React, { useEffect } from "react";

import { AFTER_FOCUS_MOVE_DELAY_MS, StatusAnnouncer } from "../components/announce/StatusAnnouncer";
import { useAlertAnnouncement } from "../components/announce/useAlertAnnouncement";
import { FileTypeIcon } from "../components/icons/FileTypeIcon";
import { FadedScroller } from "../components/scroll/scrollFade";
import { FadeOverflow } from "../components/text/FadeOverflow";
import { displayWirePath } from "../format/wirePath";
import type { Translate } from "../i18n/catalog";
import { useT } from "../i18n/react";
import { Spinner } from "../primitives";
import type { Session } from "../protocol";
import { sessionChoiceTitle, sessionLocation } from "../sessions/sessionLabel";
import { pastedPath } from "../terminal/pastedPath";
import { useDaemonStore } from "../store";
import { tokenMarker, type MentionChip } from "./draftSegments";
import { baseName, directoryMention, mentionSessions, mentionSkills, splitMentionPath, type MentionToken } from "./mentions";
import { MENTION_PATH_LIMIT, useMentionPaths, type MentionPaths } from "./useMentionPaths";
import { useSessionSkills, type SessionSkills } from "./useSessionSkills";

/** The most sessions the picker lists at once. */
export const MENTION_SESSION_LIMIT = 30;

/** One choice the picker offers: what picking it inserts, and what its row shows. */
export interface MentionOption {
  key: string;
  kind: "file" | "directory" | "session" | "skill";
  /** The text picking it puts in place of what was typed: a chip's marker (`draftSegments`) for a file, a session, or a
   * directory the picker cannot go on into; text for a skill and for a directory, whose `@` path ending in `/` keeps the
   * mention going. */
  inserted: string;
  label: string;
  detail?: string;
  /** The directory being walked through, offered as itself: not one of its entries, so the files' note does not count
   * it. */
  walked?: true;
}

/** What stands behind the picker's options, which sets its notes: the state of the skills for a skill mention; for an
 * `@` mention, the files' state, none for a console session, which lists no files. */
export type MentionSource = { kind: "skills"; state: SessionSkills["state"] } | { kind: "at"; files: MentionPaths["state"] | undefined };

/** What the picker offers for `mention` in `session`'s composer while `active`. For a skill mention, the skills of the
 * session's agent that `mentionSkills` offers, written with the prefix the token carries. For an `@` mention, the
 * sessions `mentionSessions` offers, then the files and directories of its project (none for a console session),
 * led, for a query ending in `/` that names a listed directory, by that directory itself, which picking makes a chip
 * of rather than going on into it. The sessions are read only while the picker is open, so a closed one renders
 * nothing as they change. */
export function useMentionOptions(session: Session, mention: MentionToken | undefined, active: boolean): { options: MentionOption[]; source: MentionSource } {
  const t = useT();
  const project = session.project_id ?? undefined;
  const query = mention?.query ?? "";
  const skillPrefix = mention?.skillPrefix;
  const skillsOpen = active && skillPrefix !== undefined;
  const atOpen = active && !skillsOpen;
  const paths = useMentionPaths(project, query, atOpen);
  const listed = useSessionSkills(session.id, skillsOpen);
  const sessions = useDaemonStore((s) => (atOpen ? s.sessions : undefined));
  const consoles = useDaemonStore((s) => (atOpen ? s.consoles : undefined));
  const projects = useDaemonStore((s) => (atOpen ? s.projects : undefined));
  if (!active) return { options: [], source: { kind: "at", files: undefined } };
  if (skillsOpen) {
    const options: MentionOption[] = mentionSkills(listed.skills, query).map((entry) => ({
      key: `skill:${entry.name}`,
      kind: "skill",
      inserted: `${skillPrefix}${entry.name}`,
      label: `${skillPrefix}${entry.name}`,
      detail: entry.description,
    }));
    return { options, source: { kind: "skills", state: listed.state } };
  }
  const title = (other: Session) => sessionChoiceTitle(t, other);
  const offered = sessions ? mentionSessions(sessions.values(), session, query, title).slice(0, MENTION_SESSION_LIMIT) : [];
  const options: MentionOption[] = offered.map((other) => ({
    key: `session:${other.id}`,
    kind: "session",
    // The chip shows the title; the agent is sent the id alone, which Octoboard's session tools take.
    inserted: tokenMarker({ kind: "mention", mention: "session", label: title(other), content: other.id }),
    label: title(other),
    detail: consoles && projects ? sessionLocation(t, other, consoles, projects) : undefined,
  }));
  // The directory being walked through, offered first to be picked as itself. The query reads as typed, so the path
  // goes in as it stands; it is offered only for the query it was listed for, not one held while the next is out.
  // A path whose wire form would read otherwise (a typed `%` escape) is not offered, as such an entry is not walked into.
  // The directory counts toward the files' limit.
  const walked = splitMentionPath(query);
  const here = paths.directory !== undefined && walked.name === "" && paths.directory === walked.directory && displayWirePath(walked.directory) === walked.directory;
  if (here) {
    const chip: MentionChip = { kind: "mention", mention: "directory", label: baseName(walked.directory), content: pastedPath(walked.directory) };
    options.push({ key: `here:${walked.directory}`, kind: "directory", inserted: tokenMarker(chip), label: `${walked.directory}/`, detail: t("composer.mention.thisFolder"), walked: true });
  }
  for (const entry of paths.paths.slice(0, here ? MENTION_PATH_LIMIT - 1 : MENTION_PATH_LIMIT)) {
    const shown = displayWirePath(entry.path);
    // A directory goes in as the mention of its entries, so the picker goes on into it, where its path reads back as
    // the one the daemon lists. Otherwise a path with whitespace goes in quoted, as a file dropped on the terminal does:
    // an agent splits a bare one at the space.
    const into = entry.directory && shown === entry.path ? directoryMention(shown) : undefined;
    const chip: MentionChip = { kind: "mention", mention: entry.directory ? "directory" : "file", label: baseName(shown), content: pastedPath(shown) };
    options.push({ key: `path:${entry.path}`, kind: entry.directory ? "directory" : "file", inserted: into ?? tokenMarker(chip), label: shown });
  }
  return { options, source: { kind: "at", files: project === undefined ? undefined : paths.state } };
}

/** The id of the option at `index` in the list `listId`. */
export function mentionOptionId(listId: string, index: number): string {
  return `${listId}-option-${index}`;
}

/** The note in the files' place while there are no files to list: being looked for, failed, or none matching. */
function filesNoteText(t: Translate, state: MentionPaths["state"]): string {
  if (state === "loading") return t("browser.filter.searching");
  return state === "error" ? t("composer.mention.filesFailed") : t("composer.mention.noFiles");
}

/** The note in the skills' place while there are no skills to list: being loaded, failed, or none matching. */
function skillsNoteText(t: Translate, state: SessionSkills["state"]): string {
  if (state === "loading") return t("composer.mention.skillsLoading");
  return state === "error" ? t("composer.mention.skillsFailed") : t("composer.mention.noSkills");
}

/** The glyph before the files or skills note: the wait indicator while they are looked for, the error glyph for a
 * failure. */
function noteGlyph(state: MentionPaths["state"] | SessionSkills["state"]): React.ReactNode {
  if (state === "loading") return <Spinner size="xs" />;
  return state === "error" ? <CircleAlert className="size-3.5 shrink-0 text-danger-soft-foreground" /> : null;
}

/**
 * The list `@` opens above the composer's text, of the other sessions and the files and directories of the session's
 * project, under a heading each; or, for the agent's skill prefix, of its skills, under one. It is a hand-built
 * listbox rather than HeroUI's `ListBox` or react-aria's `Autocomplete`, which cannot meet the picker's need: focus
 * stays in the composer's editor, whose own Enter starts a line and whose Escape must not clear what was written,
 * while the arrow keys, Enter and Tab (taken by the composer while the list is open) move through the options as the
 * editor's active descendant (`ComposerEditor`'s `suggestions`). A press on a row picks it without taking focus from
 * the editor; the pointer moves the highlight.
 */
export function MentionList({ id, options, source, active, onActive, onPick, floating }: {
  id: string;
  options: readonly MentionOption[];
  source: MentionSource;
  active: number;
  onActive: (index: number) => void;
  onPick: (index: number) => void;
  /** Where the list stands, in the window's own coordinates, where it is drawn outside the editor's box (a portal to the
   * body, for an editor inside a scroller that would clip it); without it the list stands above the editor, in its box. */
  floating?: React.CSSProperties;
}): React.ReactElement {
  const t = useT();
  const activeId = options.length > 0 ? mentionOptionId(id, active) : undefined;
  // The highlighted option is kept in view as the keys move it.
  useEffect(() => {
    if (activeId) document.getElementById(activeId)?.scrollIntoView?.({ block: "nearest" });
  }, [activeId]);
  const sessionCount = options.filter((option) => option.kind === "session").length;
  const fileCount = options.filter((option) => option.kind === "file" || option.kind === "directory").length;
  const skills = source.kind === "skills" ? source.state : undefined;
  const files = source.kind === "at" ? source.files : undefined;
  const row = (option: MentionOption, index: number) => (
    <div
      key={option.key}
      id={mentionOptionId(id, index)}
      role="option"
      aria-selected={index === active}
      data-current={index === active || undefined}
      className="flex min-w-0 cursor-default items-center gap-2 rounded-md px-2 py-1.5 text-sm data-[current]:bg-(--default)"
      // The editor keeps focus: a press picks the row without moving it.
      onMouseDown={(event) => event.preventDefault()}
      onPointerMove={() => {
        if (index !== active) onActive(index);
      }}
      onClick={() => onPick(index)}
    >
      {option.kind === "skill" ? (
        <Sparkles className="size-4 shrink-0 text-app-muted" />
      ) : option.kind === "session" ? (
        <MessageSquare className="size-4 shrink-0 text-app-muted" />
      ) : option.kind === "directory" ? (
        <Folder className="size-4 shrink-0 text-app-muted" />
      ) : (
        <FileTypeIcon path={option.label} />
      )}
      {/* A path that does not fit keeps its end, the name, in view. */}
      <FadeOverflow as="span" dir={option.kind === "skill" ? "ltr" : "auto"} clip={option.kind === "file" || option.kind === "directory" ? "start" : "end"} className="block min-w-0 flex-1">{option.label}</FadeOverflow>
      {option.detail && <FadeOverflow as="span" dir="auto" className="block max-w-[40%] min-w-0 shrink-0 ps-2 text-xs text-app-muted">{option.detail}</FadeOverflow>}
    </div>
  );
  const heading = (headingId: string, text: string) => (
    <div id={headingId} role="presentation" className="px-2 pt-1.5 pb-1 text-xs font-medium text-app-muted">{text}</div>
  );
  // A note in the files' (or, for a skill mention, the skills') place says those are being looked for or why none are
  // listed; for a console session, which lists no files, it says that no session matches. Within the listbox the
  // files' note stays out of the accessibility tree, which keeps the list to its options.
  // Focus stays in the editor, so the note reaches a screen reader on its own: a status mounted with the picker
  // (written after its first-write delay, and at once as it changes) for the files or skills being looked for or none
  // matching, an alert for a failure. The visible note is hidden from it, so nothing is said twice.
  const noteOf = (content: React.ReactNode) => <div aria-hidden className="flex items-center gap-2 px-2 py-1.5 text-xs text-app-muted">{content}</div>;
  const skillsNoteShown = skills !== undefined && options.length === 0;
  // An empty directory walked into still says that none of its entries match, below the directory itself.
  const filesNoteShown = files !== undefined && options.every((option) => (option.kind !== "file" && option.kind !== "directory") || option.walked);
  const sessionsNoteShown = source.kind === "at" && files === undefined && sessionCount === 0;
  const noteText = skillsNoteShown ? skillsNoteText(t, skills) : filesNoteShown ? filesNoteText(t, files) : sessionsNoteShown ? t("composer.mention.none") : undefined;
  const failed = (skillsNoteShown && skills === "error") || (filesNoteShown && files === "error");
  const listLabel = t(skills === undefined ? "composer.mention.label" : "composer.mention.skills");
  return (
    // A floating surface, as a menu's or a select's list is, so that in the dark theme it stands above the panel.
    <div
      className={`floating-surface flex min-h-0 flex-col rounded-lg bg-overlay shadow-lg ${floating ? "fixed z-50" : "absolute inset-x-0 bottom-full z-20 mb-1"}`}
      {...(floating && { style: floating })}
    >
      <FadedScroller className="max-h-64 p-1">
        <StatusAnnouncer text={failed ? undefined : noteText} />
        {failed && <SearchFailureAnnouncement text={noteText} />}
        {skillsNoteShown && noteOf(<>{noteGlyph(skills)}{noteText}</>)}
        <div id={id} role="listbox" aria-label={listLabel}>
          {skills !== undefined && options.length > 0 && (
            <div role="group" aria-labelledby={`${id}-skills`}>
              {heading(`${id}-skills`, t("composer.mention.skills"))}
              {options.map(row)}
            </div>
          )}
          {sessionCount > 0 && (
            <div role="group" aria-labelledby={`${id}-sessions`}>
              {heading(`${id}-sessions`, t("composer.mention.sessions"))}
              {options.slice(0, sessionCount).map(row)}
            </div>
          )}
          {fileCount > 0 && (
            <div role="group" aria-labelledby={`${id}-files`}>
              {heading(`${id}-files`, t("composer.mention.files"))}
              {options.slice(sessionCount).map((option, index) => row(option, sessionCount + index))}
            </div>
          )}
          {filesNoteShown && noteOf(<>{noteGlyph(files)}{noteText}</>)}
        </div>
        {sessionsNoteShown && noteOf(noteText)}
      </FadedScroller>
    </div>
  );
}

/** The failed search spoken as an alert, as a failure is: mounted with the failure, it takes its role a moment later,
 * so the alert lands in a region that already exists and after the echo of the key typed. */
function SearchFailureAnnouncement({ text }: { text: string | undefined }): React.ReactElement {
  const announcement = useAlertAnnouncement(true, undefined, AFTER_FOCUS_MOVE_DELAY_MS);
  return <span key={announcement.key} role={announcement.role} className="sr-only">{text}</span>;
}
