import type { Session, SessionSkill, SkillMention } from "../protocol";
import { TOKEN_CLOSE, TOKEN_OPEN } from "./draftSegments";

/** A mention being typed in the composer: the `@` (or, for a `skill` mention, the agent's skill prefix) at `start`, the
 * text after it up to the caret (`query`), and `end`, where the word it stands in ends, which a picked mention
 * replaces up to. */
export interface MentionToken {
  start: number;
  end: number;
  query: string;
  /** The agent's skill prefix on a skill mention, which the skill picker answers; absent on an `@` mention. */
  skillPrefix?: string;
}

/** Where the word at `caret` in `text` ends: the first whitespace or chip (`draftSegments`) at or after the caret, else
 * the end of the text. */
function wordEnd(text: string, caret: number): number {
  let end = caret;
  while (end < text.length && !/\s/u.test(text[end]) && text[end] !== TOKEN_OPEN) end++;
  return end;
}

/** An `@` mention ending where a string ends, its query captured; a chip's marker ends the query, as whitespace does. */
const MENTION_BEFORE_CARET = new RegExp(`(?:^|\\s)@([^\\s@${TOKEN_OPEN}-${TOKEN_CLOSE}]*)$`, "u");

/**
 * The mention being typed at `caret` in `text`: an `@` at the start of the text or after whitespace, followed up to the
 * caret by no whitespace and no other `@`; none otherwise. An email address (`a@b`) is not one, since its `@` follows a
 * letter. The token runs on past the caret to the end of its word.
 */
export function mentionAt(text: string, caret: number): MentionToken | undefined {
  const match = MENTION_BEFORE_CARET.exec(text.slice(0, caret));
  if (!match) return undefined;
  const query = match[1];
  return { start: caret - query.length - 1, end: wordEnd(text, caret), query };
}

/**
 * The skill mention being typed at `caret` in `text`, for an agent that names skills by `mention`: its prefix followed up
 * to the caret by no whitespace, at the start of the text or after whitespace where the prefix is `anywhere`, and only
 * as the first non-whitespace of the text otherwise; none otherwise. The token runs on past the caret to the end of its
 * word.
 */
export function skillMentionAt(text: string, caret: number, mention: SkillMention): MentionToken | undefined {
  const before = text.slice(0, caret);
  let wordStart = before.length;
  while (wordStart > 0 && !/\s/u.test(before[wordStart - 1])) wordStart--;
  const word = before.slice(wordStart);
  if (!word.startsWith(mention.prefix) || (!mention.anywhere && before.slice(0, wordStart).trim() !== "")) return undefined;
  const query = word.slice(mention.prefix.length);
  return { start: caret - query.length - mention.prefix.length, end: wordEnd(text, caret), query, skillPrefix: mention.prefix };
}

/** `text` with the mention `token` replaced by `inserted` and a space after it (none where whitespace follows already,
 * and none after a directory's `/`, which keeps the mention going into it), and where the caret goes: after that space. */
export function applyMention(text: string, token: MentionToken, inserted: string): { text: string; caret: number } {
  const after = text.slice(token.end);
  const spaced = inserted.endsWith("/") || /^\s/u.test(after) ? inserted : `${inserted} `;
  return { text: text.slice(0, token.start) + spaced + after, caret: token.start + spaced.length };
}

/** What a directory picked with `@` inserts to go on into it: `@`, its path and a `/`, which reads as the mention of
 * its entries; none for a path that would not read back as a mention (whitespace or an `@` in it). */
export function directoryMention(path: string): string | undefined {
  return /[\s@]/u.test(path) ? undefined : `@${path}/`;
}

/** Whether `text` contains `query`, ignoring case; an empty query is in everything. */
export function matchesMention(text: string, query: string): boolean {
  return text.toLowerCase().includes(query.toLowerCase());
}

/** The skills the picker offers for `query`, ignoring case: those whose name starts with it, then those whose name
 * contains it, each in name order. */
export function mentionSkills(skills: readonly SessionSkill[], query: string): SessionSkill[] {
  const lower = query.toLowerCase();
  const byName = (a: SessionSkill, b: SessionSkill) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
  const starts = (skill: SessionSkill) => skill.name.toLowerCase().startsWith(lower);
  const starting = skills.filter(starts).sort(byName);
  const containing = skills.filter((skill) => !starts(skill) && matchesMention(skill.name, query)).sort(byName);
  return [...starting, ...containing];
}

/** How near `session` is to `current` for the picker: 0 in the same project, 1 in the same workspace, 2 elsewhere. */
function nearness(session: Session, current: Session): number {
  if (current.project_id !== null && session.project_id === current.project_id) return 0;
  return session.workspace_id === current.workspace_id ? 1 : 2;
}

/**
 * The sessions `@` offers in `current`'s composer, in the picker's order: every unarchived session but `current` whose
 * title (`title`, as shown) contains `query`, those of `current`'s project first, then those of its workspace, then
 * those of other workspaces, the most recently started first within each.
 */
export function mentionSessions(sessions: Iterable<Session>, current: Session, query: string, title: (session: Session) => string): Session[] {
  const offered: Session[] = [];
  for (const session of sessions) {
    if (session.id === current.id || session.status === "archived") continue;
    if (matchesMention(title(session), query)) offered.push(session);
  }
  return offered.sort((a, b) => nearness(a, current) - nearness(b, current) || b.started_at - a.started_at);
}

/** One file or directory `@` offers: its path relative to the project's root, `/`-separated. */
export interface MentionPath {
  path: string;
  directory: boolean;
}

/** The directory part of a typed path (`src/ui` of `src/ui/Bu`, empty with no `/`) and the name part after it. */
export function splitMentionPath(query: string): { directory: string; name: string } {
  const slash = query.lastIndexOf("/");
  return slash === -1 ? { directory: "", name: query } : { directory: query.slice(0, slash), name: query.slice(slash + 1) };
}

/** The last part of a path. */
export function baseName(path: string): string {
  return path.slice(path.lastIndexOf("/") + 1);
}


/** What a matched character earns: at the start of the path or of a segment, at the start of a word inside a name
 * (after `-`, `_`, `.` or a space, or a capital after a small letter), inside the file name, and right after the
 * character matched before it. Each character skipped between two matched ones costs one. */
const SEGMENT_START = 10;
const WORD_START = 7;
const IN_NAME = 4;
const CONSECUTIVE = 6;

/** What matching a character at `index` of `path` earns for where it is, the name starting at `nameStart`. */
function placeBonus(path: string, index: number, nameStart: number): number {
  const before = index === 0 ? "/" : path[index - 1];
  const here = path[index];
  let bonus = index >= nameStart ? IN_NAME : 0;
  if (before === "/") bonus += SEGMENT_START;
  else if ("-_. ".includes(before) || (before !== before.toUpperCase() && here !== here.toLowerCase())) bonus += WORD_START;
  return bonus;
}

/**
 * How well `query` matches `path`, ignoring case: its characters in order anywhere along the path, across its
 * segments; none where they are not all there. Of the ways the characters can fall, the best counts: matches at
 * segment and word starts, in the file name and in runs score higher, characters skipped between matches lower.
 */
export function pathMatchScore(path: string, query: string): number | undefined {
  const text = path.toLowerCase();
  const wanted = query.toLowerCase();
  if (wanted === "") return 0;
  // Characters that are not all there in order are no match, found without scoring.
  let found = 0;
  for (let index = 0; index < text.length && found < wanted.length; index++) if (text[index] === wanted[found]) found++;
  if (found < wanted.length) return undefined;
  const nameStart = path.lastIndexOf("/") + 1;
  const none = Number.NEGATIVE_INFINITY;
  // `matched[j]`: the best score with the current query character matched at `j`; `reach[j]`: the best score with it
  // matched at or before `j`, less one for each character skipped since.
  let matched = new Array<number>(text.length).fill(none);
  let reach = new Array<number>(text.length).fill(none);
  for (let i = 0; i < wanted.length; i++) {
    const nextMatched = new Array<number>(text.length).fill(none);
    const nextReach = new Array<number>(text.length).fill(none);
    for (let j = 0; j < text.length; j++) {
      if (text[j] === wanted[i]) {
        const from = i === 0 ? 0 : j === 0 ? none : Math.max(matched[j - 1] + CONSECUTIVE, reach[j - 1]);
        nextMatched[j] = from + placeBonus(path, j, nameStart);
      }
      nextReach[j] = Math.max(nextMatched[j], j === 0 ? none : nextReach[j - 1] - 1);
    }
    matched = nextMatched;
    reach = nextReach;
  }
  const best = Math.max(...matched);
  return best === none ? undefined : best;
}

/** Where the files and directories `@` offers come from: the entries `listed` of the directory the query names (the
 * project's own without a `/`), and for a query with a name part, the project's `files` the daemon found. */
export interface MentionPathSources {
  listed: readonly MentionPath[];
  files?: readonly string[];
}

/**
 * The files and directories `@` offers for `query`, at most `limit`, each once. For an empty query, the project's top
 * entries, and for a query naming a directory and nothing after it (`src/`), that directory's entries: directories
 * first. Otherwise every entry listed, file found and
 * directory above a file found whose path the query matches (`pathMatchScore`), the best match first, then the
 * shorter path, then in path order.
 */
export function mentionPaths(query: string, sources: MentionPathSources, limit: number): MentionPath[] {
  const seen = new Set<string>();
  const result: MentionPath[] = [];
  const add = (entry: MentionPath) => {
    if (seen.has(entry.path) || result.length >= limit) return;
    seen.add(entry.path);
    result.push(entry);
  };
  const addListed = () => {
    for (const entry of sources.listed) if (entry.directory) add(entry);
    for (const entry of sources.listed) if (!entry.directory) add(entry);
  };
  if (splitMentionPath(query).name === "") {
    addListed();
    return result;
  }
  const candidates = new Map<string, MentionPath>();
  for (const entry of sources.listed) candidates.set(entry.path, entry);
  for (const path of sources.files ?? []) {
    if (!candidates.has(path)) candidates.set(path, { path, directory: false });
    for (let slash = path.indexOf("/"); slash !== -1; slash = path.indexOf("/", slash + 1)) {
      const directory = path.slice(0, slash);
      if (!candidates.has(directory)) candidates.set(directory, { path: directory, directory: true });
    }
  }
  const scored: { entry: MentionPath; score: number }[] = [];
  for (const entry of candidates.values()) {
    const score = pathMatchScore(entry.path, query);
    if (score !== undefined) scored.push({ entry, score });
  }
  scored.sort((a, b) => b.score - a.score || a.entry.path.length - b.entry.path.length || (a.entry.path < b.entry.path ? -1 : a.entry.path > b.entry.path ? 1 : 0));
  for (const { entry } of scored) add(entry);
  return result;
}
