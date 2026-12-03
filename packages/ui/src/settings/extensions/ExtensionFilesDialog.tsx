import { FolderOpen } from "lucide-react";
import React, { useEffect, useId, useRef, useState } from "react";

import { PaneFailure } from "../../components/alerts/PaneFailure";
import { Dialog } from "../../components/dialog/Dialog";
import { FileTypeIcon } from "../../components/icons/FileTypeIcon";
import { EmptyPanel } from "../../components/panel/EmptyPanel";
import { LoadingState } from "../../components/panel/LoadingState";
import { useScrollFade } from "../../components/scroll/scrollFade";
import { FadeOverflow } from "../../components/text/FadeOverflow";
import { errorPresentation } from "../../errors/errorPresentation";
import { formatFileSize } from "../../format/fileSize";
import { wireBaseName } from "../../format/wirePath";
import { InlineReference } from "../../i18n/InlineReference";
import { Message, useCurrentLanguage, useT } from "../../i18n/react";
import { useOctoboardTheme } from "../../preferences/theme";
import type { ExtensionPackage, ExtensionSkill } from "../../protocol";
import { ListBox, ListBoxItem, ListBoxSection } from "../../primitives";
import { useDaemon } from "../../store";
import { BodyView } from "../../viewer/BodyView";
import { bodyFromFileContent } from "../../viewer/content";
import { useRequested } from "./useRequested";

/** The files of a list, grouped: the files of a plugin that are not in a skill's folder, then each skill's, listed by
 * their path relative to that folder. A skill's folder is the `dir` the daemon gives it, below the package's. A
 * standalone skill is one group with no heading. */
interface FileGroup {
  /** The skill's name and folder; `undefined` for the plugin's own files, or for the whole of a standalone skill. */
  skill?: { name: string; dir: string };
  /** Whether the group has a heading: `false` for the list of a standalone skill, which has no sections. */
  headed: boolean;
  entries: { path: string; label: string }[];
}

function fileGroups(pkg: ExtensionPackage, paths: readonly string[]): FileGroup[] {
  const plain = (path: string) => ({ path, label: path });
  if (pkg.kind !== "plugin") return [{ headed: false, entries: paths.map(plain) }];
  const folders = pkg.skills.filter((skill) => skill.dir !== "").map((skill) => ({ skill: { name: skill.name, dir: skill.dir }, prefix: `${skill.dir}/` }));
  const own = paths.filter((path) => !folders.some(({ prefix }) => path.startsWith(prefix)));
  return [
    { headed: true, entries: own.map(plain) },
    ...folders.map(({ skill, prefix }) => ({
      skill,
      headed: true,
      entries: paths.filter((path) => path.startsWith(prefix)).map((path) => ({ path, label: path.slice(prefix.length) })),
    })),
  ].filter((group) => group.entries.length > 0);
}

/** A package's files, read only: the files of the version new sessions are given, listed below the
 * subtitle, and the picked one beside them (under them on a narrow window), headed by its path and size, as text
 * in the viewer's code surface, as an image where the daemon recognised one (and an SVG), or else as the viewer's
 * stand-in for a file it cannot show (`bodyFromFileContent`). The first
 * file is picked as the dialog opens (and scrolled into view). With `skill` (a skill of a plugin, found among the plugin's by its folder, since names are not unique) the dialog is that skill's
 * alone: titled as a skill's, naming the skill and its plugin, listing only the files in the skill's folder by their path
 * within it (the picked file's heading says that path too), the skill's `SKILL.md` picked. A plugin's files are in sections, the plugin's own first and then one for each skill (`fileGroups`), each file listed by its path within its section; a standalone skill's are one list with no sections. A file cut short at the daemon's read limit says that too. Nothing in the package can
 * be changed here.
 *
 * A row is the Files tree's (`treeRow`): 28px (`h-7`) with `my-0.5` margins, so the fills of neighbouring rows are 4px apart; the list is a flex column, so the margins of rows that are its direct
 * children (a list with no sections) do not collapse into one.
 *
 * The list's section headings and row icons start on the dialog title's x (the list box's own 4px padding and the header's
 * inset put it 24px from the dialog's edge: headings `px-5`, rows `mx-3` with the row fill inset as their padding, so the
 * selected fill reaches one row fill inset past the icon); the picked file's heading keeps the project viewer's `px-6`, as
 * `FileViewer` and the content search's preview head their files.
 *
 * The dialog is the viewer's frame (`Dialog`'s `viewer` size): its body has no padding and its header is inset, so the
 * subtitle takes the header's inset and the panes below fill the body edge to edge, a divider between them and each
 * pane padding its own content. */
export function ExtensionFilesDialog({ pkg, skill, onClose }: { pkg: ExtensionPackage; skill?: ExtensionSkill; onClose: () => void }): React.ReactElement {
  const t = useT();
  const { request } = useDaemon();
  const tree = useRequested(`${pkg.id}\n${pkg.current_version}`, () => request({ type: "list_extension_files", extension: pkg.id }).then((reply) => reply.files));
  const files = (tree.value ?? []).filter((entry) => entry.kind === "file");
  const [picked, setPicked] = useState<string>();
  const scoped = skill !== undefined && pkg.kind === "plugin";
  const allGroups = fileGroups(pkg, files.map((file) => file.path));
  // A skill's own dialog lists the files of its folder alone, with no section heading.
  const groups = scoped ? allGroups.filter((group) => group.skill?.dir === skill.dir).map((group) => ({ ...group, headed: false })) : allGroups;
  const listed = groups.flatMap((group) => group.entries);
  const opening = scoped ? listed.find((entry) => entry.label === "SKILL.md")?.path : undefined;
  const shown = picked !== undefined && listed.some((entry) => entry.path === picked) ? picked : opening ?? listed[0]?.path;
  // The file the dialog opens on is brought into view, in a list taller than its pane.
  const listPane = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (tree.status !== "ready") return;
    // After the dialog's opening motion has laid the list out at its height.
    const frame = requestAnimationFrame(() => listPane.current?.querySelector('[role="option"][aria-selected="true"]')?.scrollIntoView?.({ block: "nearest" }));
    return () => cancelAnimationFrame(frame);
  }, [tree.status]);
  const fade = useScrollFade({ className: "flex min-h-0 flex-1 flex-col overflow-y-auto overflow-x-hidden py-1 outline-none" });
  // The state in place of the split pads itself to the header's inset.
  const state = "px-6 pt-4 pb-6 max-tablet:px-3";

  return (
    <Dialog
      title={t(pkg.kind === "plugin" && !scoped ? "settings.extensions.files.title.plugin" : "settings.extensions.files.title.skill")}
      subtitle={(
        <p className="text-xs text-app-muted">
          {scoped
            ? <Message id="settings.extensions.files.introInPlugin" params={{ name: <InlineReference dir="auto" wrap>{skill.name}</InlineReference>, plugin: <InlineReference dir="auto" wrap>{pkg.name}</InlineReference> }} />
            : <Message id="settings.extensions.files.intro" params={{ name: <InlineReference dir="auto" wrap>{pkg.name}</InlineReference> }} />}
        </p>
      )}
      onClose={onClose}
      footer={null}
      size="viewer"
    >
      {tree.status === "loading" && <div className={state}><LoadingState label={t("settings.extensions.files.loading")} /></div>}
      {tree.status === "failed" && (
        <div className={state}>
          <PaneFailure title={t("settings.extensions.files.loadFailed")} message={errorPresentation(tree.failure)} announce attempt={tree.attempt} pending={tree.retrying} onRetry={tree.retry} />
        </div>
      )}
      {tree.status === "ready" && listed.length === 0 && <div className={state}><EmptyPanel icon={FolderOpen} message={t("settings.extensions.files.empty")} /></div>}
      {tree.status === "ready" && shown !== undefined && (
        <div className="mt-4 flex min-h-0 flex-1 flex-col groove-t tablet:flex-row">
          <div ref={listPane} className="flex min-h-0 shrink-0 flex-col max-tablet:max-h-44 max-tablet:groove-b tablet:w-64 tablet:groove-e">
            <ListBox
              {...fade}
              label={t("settings.extensions.files.list")}
              selectedId={shown}
              onSelectedChange={setPicked}
            >
              {groups.map((group) => {
                const items = group.entries.map((entry) => (
                  <ListBoxItem
                    key={entry.path}
                    id={entry.path}
                    textValue={entry.path}
                    className="mx-3 my-0.5 h-7 min-h-0 w-auto self-stretch gap-2 rounded-md px-(--row-fill-inset) py-0 hover:bg-panel-hover ui-selected:bg-panel-selected ui-selected:hover:bg-panel-selected"
                  >
                    <FileTypeIcon path={entry.path} />
                    <span className="flex min-w-0 flex-1 font-mono text-xs" dir="ltr">
                      <FadeOverflow as="span" dir="ltr" className="min-w-0" titleWhenClipped={entry.path}>{entry.label}</FadeOverflow>
                    </span>
                  </ListBoxItem>
                ));
                return group.headed ? (
                  <ListBoxSection key={group.skill === undefined ? "plugin" : `skill:${group.skill.dir}`} heading={group.skill === undefined ? t("settings.extensions.files.plugin") : <span dir="auto">{group.skill.name}</span>} headingClassName="px-5 pt-2 pb-1 text-xs font-medium text-app-muted [overflow-wrap:anywhere]">
                    {items}
                  </ListBoxSection>
                ) : items;
              })}
            </ListBox>
          </div>
          <FileContent pkg={pkg} path={shown} label={listed.find((entry) => entry.path === shown)?.label ?? shown} />
        </div>
      )}
    </Dialog>
  );
}

/** One file of the package at `path`, read when it is picked, under a heading of its path as the list shows it (`label`:
 * within the skill's folder for a skill's own dialog) and size. */
function FileContent({ pkg, path, label }: { pkg: ExtensionPackage; path: string; label: string }): React.ReactElement {
  const t = useT();
  const language = useCurrentLanguage();
  const { resolved: theme } = useOctoboardTheme();
  const { request } = useDaemon();
  const headingId = useId();
  const read = useRequested(`${pkg.id}\n${pkg.current_version}\n${path}`, () => request({ type: "read_extension_file", extension: pkg.id, path }).then((reply) => reply.file));
  const name = wireBaseName(path);
  const file = read.value;
  return (
    <section aria-labelledby={headingId} className="flex min-h-0 min-w-0 flex-1 flex-col">
      {/* The path reads left to right, as the content search's preview heads its file. */}
      <h3 id={headingId} className="flex min-w-0 shrink-0 items-baseline gap-2 px-6 py-1.5 text-xs font-medium max-tablet:px-3">
        <FadeOverflow as="span" dir="ltr" className="min-w-0 shrink" titleWhenClipped={label}>{label}</FadeOverflow>
        {file && <span className="shrink-0 font-normal text-app-muted">{formatFileSize(language, file.size)}</span>}
        {file?.text != null && file.truncated && <span className="shrink-0 font-normal text-app-muted">{t("settings.extensions.files.truncated")}</span>}
      </h3>
      <div className="flex min-h-0 flex-1 flex-col">
        {read.status === "loading" && <div className="px-6 pb-4 max-tablet:px-3"><LoadingState label={t("settings.extensions.files.reading")} /></div>}
        {read.status === "failed" && (
          <div className="px-6 pb-4 max-tablet:px-3">
            <PaneFailure title={t("settings.extensions.files.readFailed")} message={errorPresentation(read.failure)} announce attempt={read.attempt} pending={read.retrying} onRetry={read.retry} />
          </div>
        )}
        {file && (
          <BodyView
            resetKey={`${pkg.id}\n${pkg.current_version}\n${path}`}
            name={name}
            theme={theme}
            body={bodyFromFileContent(path, file)}
          />
        )}
      </div>
    </section>
  );
}
