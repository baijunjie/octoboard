// The memory entries, scopes and changes the memory tests and the gallery's memory scenarios are built from; no
// rendering, so a pure test may import them.
import { projectOf } from "./builders";
import type { MemoryEntry, MemoryScope, MemoryWriter } from "../protocol";
import type { EntryChangeEvent } from "../dialogs/memory/memoryState";

/** The scope of workspace `c-1`'s memory. */
export const WORKSPACE_SCOPE: MemoryScope = { kind: "workspace", workspace_id: "c-1" };

/** The scope of the memory of the place at `host_id` and `path`, which a project there shows. */
export const placeScope = (host_id: string, path: string): MemoryScope => ({ kind: "place", host_id, path });

/** An entry of workspace `c-1`'s memory (or another scope given in `extra`) with the id `id`, written by the user at version 1 unless `extra` says otherwise. */
export function entryOf(id: string, extra: Partial<MemoryEntry> = {}): MemoryEntry {
  return {
    scope: WORKSPACE_SCOPE,
    id,
    summary: `About ${id}`,
    local: false,
    content: `Content of ${id}`,
    created_at: 1_000,
    updated_at: 2_000,
    updated_by: { kind: "user" },
    version: 1,
    ...extra,
  };
}

/** The writer of an entry saved through the memory tools of a session of `agent`, an agent's id. */
export const byAgent = (agent: string): MemoryWriter => ({ kind: "agent", agent });

export const savedEvent = (entry: MemoryEntry): EntryChangeEvent => ({ type: "memory_saved", entry });
export const deletedEvent = (memories: string[], scope: MemoryScope = WORKSPACE_SCOPE): EntryChangeEvent => ({ type: "memories_deleted", scope, memories });

/** The project the project memory tests open, at host `local` and path `/work/app`. */
export const PROJECT = { ...projectOf("p-1", "c-1", "App"), host_id: "local", path: "/work/app" };
/** The scope of the memory the project shows. */
export const PROJECT_SCOPE: MemoryScope = { kind: "place", host_id: "local", path: "/work/app" };

