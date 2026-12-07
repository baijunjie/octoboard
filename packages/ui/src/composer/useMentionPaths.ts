import { useEffect, useRef } from "react";

import { listLane } from "../browse/budget";
import { useLatestRequest } from "../components/hooks/useLatestRequest";
import { isDirectory, treeEntries } from "../project-browser/tree";
import type { BrowseEntry } from "../protocol";
import { useDaemon } from "../store";
import { mentionPaths, splitMentionPath, type MentionPath } from "./mentions";

/** How long the picker waits for the last keystroke before it asks the daemon. */
export const MENTION_DEBOUNCE_MS = 150;

/** The most files and directories the picker lists at once. */
export const MENTION_PATH_LIMIT = 30;

/** What `@` offers of the project's files and directories. `directory` is the directory a query ending in `/` names, where
 * the daemon listed it, so the picker can offer that directory itself; held, as `paths` are, while the next answer is out. */
export type MentionPaths =
  | { state: "loading"; paths: readonly MentionPath[]; directory?: string }
  | { state: "loaded"; paths: readonly MentionPath[]; directory?: string }
  | { state: "error"; paths: readonly MentionPath[]; directory?: string };

const NONE: readonly MentionPath[] = [];

/** The project's files as one search found them: all of them where `complete`, else as many as it reached. */
type ProjectFiles = { project: string; paths: readonly string[]; complete: boolean };

/**
 * The files and directories `@` offers in `project` for `query` (`mentionPaths`), asked of the daemon while `active`, a
 * short wait after the last keystroke: always the listing of the directory the query names (the project's root for an
 * empty query); for a query with a name part, the project's files, searched for once while the picker stays open and matched across their whole
 * path here, and where that search could not reach them all, a file-name search for the name part as well. A
 * directory that cannot be listed (one the user is still typing) lists nothing rather than failing; a failed file search is a failure. What was found last stays while the next
 * answer is out. Only the latest query's answer is taken, and a reconnect asks again.
 */
export function useMentionPaths(project: string | undefined, query: string, active: boolean): MentionPaths {
  const { request } = useDaemon();
  const latest = useLatestRequest<MentionPaths>({
    scope: project,
    initial: { state: "loading", paths: NONE },
    project,
  });
  // The project's files, searched for once while the picker is open and forgotten as it closes. Read and written only
  // by the requests below.
  const files = useRef<ProjectFiles | undefined>(undefined);

  useEffect(() => {
    if (!active || project === undefined) {
      files.current = undefined;
      return;
    }
    // What was found for the query before is not what this one finds: it shows as still being looked for.
    if (latest.value.state !== "loading") latest.hold((held) => ({ state: "loading", paths: held.paths, directory: held.directory }));
    const timer = setTimeout(() => {
      const { directory, name } = splitMentionPath(query);
      const slot = `mention:${project}`;
      void latest.send({
        lane: listLane,
        slot,
        request: async (current) => {
          const listed = await request({ type: "list_project_dir", project, path: directory, slot }).then(
            (reply): readonly BrowseEntry[] | undefined => (reply.project === project ? treeEntries(reply.entries) : undefined),
            (): undefined => undefined,
          );
          const sources = {
            listed: (listed ?? []).map((entry) => ({ path: directory === "" ? entry.name : `${directory}/${entry.name}`, directory: isDirectory(entry) })),
            listedDirectory: listed !== undefined && directory !== "" && name === "" ? directory : undefined,
            project,
          };
          if (!current()) return sources;
          if (name === "") return sources;
          let held = files.current?.project === project ? files.current : undefined;
          if (!held) {
            const reply = await request({ type: "search_project_files", project, query: "", slot });
            if (reply.project !== project) return { ...sources, project: reply.project };
            held = { project, paths: reply.paths, complete: reply.complete };
            files.current = held;
          }
          if (held.complete || !current()) return { ...sources, files: held.paths };
          const reply = await request({ type: "search_project_files", project, query: name, slot });
          return { ...sources, files: reply.query === name ? [...held.paths, ...reply.paths] : held.paths, project: reply.project };
        },
        pending: (held) => ({ state: "loading", paths: held.paths, directory: held.directory }),
        accept: (reply) =>
          reply.project === project
            ? () => ({ state: "loaded", paths: mentionPaths(query, reply, MENTION_PATH_LIMIT), directory: reply.listedDirectory })
            : undefined,
        failed: () => ({ state: "error", paths: NONE }),
      });
    }, MENTION_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [project, query, active, latest.reconnects]);

  return project === undefined ? { state: "loaded", paths: NONE } : latest.value;
}
