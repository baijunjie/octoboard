/** Where the global process list sends the user: the Processes panel of a project, with every session's processes, or
 * that of a hub session. */
export type ProcessJump = { project: string } | { hubSession: string };
