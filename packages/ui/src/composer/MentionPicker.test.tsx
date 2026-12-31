// @vitest-environment jsdom
import { messageText } from "../i18n/catalog";
import { act } from "react";
import { flushSync } from "react-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { CodedError } from "../errors/codedError";
import { workspaceOf, projectOf, sessionOf, snapshotState } from "../fixtures/builders";
import type { BrowseEntry, ClientRequestBody, Event, ProviderInfo, Session, SessionSkill, SkillMention } from "../protocol";
import type { Daemon } from "../store";
import { fakeTimers } from "../test/clock";
import { daemonError } from "../test/daemonError";
import { TEST_AGENT_PROVIDER } from "../test/testProviders";
import { MAC_HOST } from "../test/hosts";
import { mountHost } from "../test/mountHost";
import { editorCaret, editorField, editorValue, setEditorSelection, typeInEditor } from "../test/composerEditor";
import { testDaemon } from "../test/testDaemon";
import { segmentsOfText } from "./draftSegments";
import { composerDraft } from "./composerDrafts";
import { composerSendKey, sessionComposerEnabled } from "./composerSetting";
import { SessionComposer } from "./SessionComposer";
import { baseName } from "./mentions";
import { MENTION_DEBOUNCE_MS, MENTION_PATH_LIMIT } from "./useMentionPaths";
import { AFTER_FOCUS_MOVE_DELAY_MS, FIRST_WRITE_DELAY_MS } from "../components/announce/StatusAnnouncer";

const entry = (name: string, kind: "file" | "directory"): BrowseEntry => ({ name, kind, size: kind === "file" ? 1 : null, version: null, target: null } as BrowseEntry);

const ROOT: BrowseEntry[] = [entry("README.md", "file"), entry("src", "directory")];
// The hint at the right of the folder row for the folder walked into, read with its label.
const HERE = "This folder";
const SRC: BrowseEntry[] = [entry("app.ts", "file"), entry("apple.ts", "file"), entry("zoo.ts", "file")];
const FILES = ["README.md", "notes/to do.md", "src/app.ts", "src/apple.ts", "src/zoo.ts"];

const me = sessionOf("me", "c1", "p1", "Me", "idle", { started_at: 50 });
const others = [
  sessionOf("far", "c2", "p9", "Far away", "idle", { started_at: 90 }),
  sessionOf("near", "c1", "p1", "Near work", "working", { started_at: 20 }),
  sessionOf("workspace", "c1", undefined, "Workspace helper", "idle", { started_at: 30 }),
  sessionOf("gone", "c1", "p1", "Gone", "archived", { started_at: 99 }),
];

const SKILLS: SessionSkill[] = [
  { name: "build-deploy", description: "Build, then deploy" },
  { name: "deploy", description: "Ship the current branch" },
  { name: "review" },
  { name: "plugin:redeploy", description: "Deploy again" },
];

function setUp({ root = ROOT, src = SRC, incomplete = false, session = me, failSearch = false, failList = false, holdSearch = false, holdSend = false, skills = SKILLS, failSkills = false, holdSkills = false, providers }: { root?: BrowseEntry[]; src?: BrowseEntry[]; incomplete?: boolean; holdSkills?: boolean; providers?: ProviderInfo[]; session?: Session; failSearch?: boolean; failList?: boolean; holdSearch?: boolean; holdSend?: boolean; skills?: SessionSkill[]; failSkills?: boolean } = {}) {
  const sent: ClientRequestBody[] = [];
  const daemon: Daemon = testDaemon({
    state: {
      ...snapshotState({
        workspaces: [workspaceOf("c1", "Main"), workspaceOf("c2", "Second")],
        projects: [projectOf("p1", "c1", "app"), projectOf("p9", "c2", "other")],
        sessions: [me, ...others, ...(session === me ? [] : [session])],
        messageQueues: {},
      }),
      ...(providers && { providers }),
    },
    request: async (body): Promise<Event> => {
      sent.push(body);
      if (body.type === "list_project_dir") {
        if (failList && body.path !== "") throw daemonError("unknown_project", { project: "p1" });
        return { type: "project_dir", id: null, project: body.project, worktree: null, path: body.path, root_id: "r", entries: body.path === "" ? root : body.path === "src" ? src : body.path === "notes" ? [entry("to do.md", "file")] : [], complete: true };
      }
      if (body.type === "search_project_files") {
        if (failSearch) throw daemonError("unknown_project", { project: "p1" });
        if (holdSearch) return new Promise<Event>(() => {});
        // The whole project for an empty query, cut short where `incomplete`; a name search otherwise.
        if (body.query === "") return { type: "project_file_matches", id: null, project: body.project, query: "", paths: incomplete ? ["README.md"] : FILES, complete: !incomplete };
        return { type: "project_file_matches", id: null, project: body.project, query: body.query, paths: FILES.filter((path) => baseName(path).includes(body.query)), complete: true };
      }
      if (body.type === "list_session_skills") {
        if (holdSkills) return new Promise<Event>(() => {});
        if (failSkills) throw daemonError("unknown_session", { session: body.session });
        return { type: "session_skills_listed", id: null, session: body.session, skills: [...skills].sort((a, b) => (a.name < b.name ? -1 : 1)) };
      }
      if (holdSend && body.type === "create_queued_message") return new Promise<Event>(() => {});
      return { type: "ack", id: null };
    },
  });
  const container = mountHost(<SessionComposer session={session} />, { daemon, platform: { kind: "browser", host: MAC_HOST } });
  const field = editorField(container);
  act(() => field.focus());
  return { daemon, sent, container, field };
}

/** Types `text` as the whole of the field, the caret at its end, and lets the picker's wait pass and its answer in. */
async function typeText(field: HTMLElement, text: string) {
  typeInEditor(field, text);
  await act(async () => {
    vi.advanceTimersByTime(MENTION_DEBOUNCE_MS);
  });
  await act(async () => {});
}

function press(field: HTMLElement, init: KeyboardEventInit) {
  const event = new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...init });
  act(() => {
    field.dispatchEvent(event);
  });
  return event;
}

const listbox = () => document.querySelector<HTMLElement>("[role=listbox]");
const options = () => [...document.querySelectorAll<HTMLElement>("[role=option]")];
// The location beside a session is isolated for its reading direction; the marks are left out to compare.
const optionTexts = () => options().map((option) => option.textContent?.replace(/[\u2068\u2069]/g, ""));
/** Moves the highlight down to the option whose text starts with `label`, from wherever it is. */
function highlight(field: HTMLElement, label: string) {
  const target = options().findIndex((option) => option.textContent?.startsWith(label));
  expect(target).toBeGreaterThanOrEqual(0);
  for (let step = 0; step < options().length && field.getAttribute("aria-activedescendant") !== options()[target].id; step++) press(field, { key: "ArrowDown" });
  expect(field.getAttribute("aria-activedescendant")).toBe(options()[target].id);
}
/** The files' note stands in the files' place, after the sessions group and not above the list. */
function expectNoteBelowSessions(text: string) {
  const note = [...listbox()!.querySelectorAll<HTMLElement>("div")].find((element) => element.textContent === text);
  expect(note).toBeDefined();
  const sessions = listbox()!.querySelector<HTMLElement>("[role=group]")!;
  expect(sessions.compareDocumentPosition(note!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(sessions.contains(note!)).toBe(false);
}
const groups = () => [...document.querySelectorAll<HTMLElement>("[role=listbox] [role=group]")].map((group) => document.getElementById(group.getAttribute("aria-labelledby")!)!.textContent);

beforeEach(() => {
  fakeTimers();
  sessionComposerEnabled.set(true);
});
afterEach(() => {
  sessionComposerEnabled.set(false);
  composerSendKey.set("enter");
});

describe("the composer's @ picker", () => {
  it("opens on @ with the other unarchived sessions in order, then the project's top entries, directories first", async () => {
    const { field, sent } = setUp();
    await typeText(field, "look at @");
    expect(listbox()).not.toBeNull();
    expect(groups()).toEqual(["Sessions", "Files"]);
    expect(optionTexts()).toEqual(["Near workapp", "Workspace helperMain's hub session", "Far awayother", "src", "README.md"]);
    const [sessions, files] = [...document.querySelectorAll<HTMLElement>("[role=listbox] [role=group]")];
    expect([...sessions.querySelectorAll("[role=option]")]).toHaveLength(3);
    expect([...files.querySelectorAll("[role=option]")].map((option) => option.textContent)).toEqual(["src", "README.md"]);
    expect(sent).toContainEqual({ type: "list_project_dir", project: "p1", path: "", slot: "mention:p1" });
    expect(field.getAttribute("role")).toBe("textbox");
    expect(field.hasAttribute("aria-expanded")).toBe(false);
    expect(field.getAttribute("aria-controls")).toBe(listbox()!.id);
    expect(field.getAttribute("aria-autocomplete")).toBe("list");
    expect(field.getAttribute("aria-activedescendant")).toBe(options()[0].id);
    expect(options()[0].getAttribute("aria-selected")).toBe("true");
    expect(options().slice(1).every((option) => option.getAttribute("aria-selected") === "false")).toBe(true);
  });

  it("moves the highlight from the last session on to the first file with the arrow keys, and back", async () => {
    const { field } = setUp();
    await typeText(field, "@");
    expect(field.getAttribute("aria-activedescendant")).toBe(options()[0].id);
    press(field, { key: "ArrowDown" });
    press(field, { key: "ArrowDown" });
    expect(field.getAttribute("aria-activedescendant")).toBe(options()[2].id);
    expect(options()[2].textContent).toMatch(/^Far away/);
    press(field, { key: "ArrowDown" });
    expect(field.getAttribute("aria-activedescendant")).toBe(options()[3].id);
    expect(options()[3].textContent).toBe("src");
    expect(options()[3].getAttribute("aria-selected")).toBe("true");
    press(field, { key: "ArrowUp" });
    expect(field.getAttribute("aria-activedescendant")).toBe(options()[2].id);
  });

  it("picks the first option on Enter, a session, where sessions and files both list", async () => {
    const { field, daemon } = setUp();
    await typeText(field, "@");
    press(field, { key: "Enter" });
    expect(segmentsOfText(composerDraft(daemon.store, "me").text)).toEqual([{ kind: "mention", mention: "session", label: "Near work", content: "near" }, { kind: "text", text: " " }]);
  });

  it("narrows the files by matching the query across each path, the project's files searched for once while it shows", async () => {
    const { field, sent } = setUp();
    await typeText(field, "@app");
    expect(sent).toContainEqual({ type: "search_project_files", project: "p1", query: "", slot: "mention:p1" });
    expect(optionTexts()).toEqual(["src/app.ts", "src/apple.ts"]);
    await typeText(field, "@apl");
    expect(optionTexts()).toEqual(["src/apple.ts"]);
    expect(sent.filter((body) => body.type === "search_project_files")).toHaveLength(1);
  });

  it("matches a query with a slash across the path's folders, beside the typed folder's entries", async () => {
    const { field, sent } = setUp();
    await typeText(field, "@src/ap");
    expect(sent).toContainEqual({ type: "list_project_dir", project: "p1", path: "src", slot: "mention:p1" });
    expect(optionTexts()).toEqual(["src/app.ts", "src/apple.ts"]);
    await typeText(field, "@sr/zo");
    expect(optionTexts()).toEqual(["src/zoo.ts"]);
  });

  it("searches the files by name too where the project's files could not all be searched for", async () => {
    const { field, sent } = setUp({ incomplete: true });
    await typeText(field, "@app");
    expect(sent.filter((body) => body.type === "search_project_files").map((body) => "query" in body && body.query)).toEqual(["", "app"]);
    expect(optionTexts()).toEqual(["src/app.ts", "src/apple.ts"]);
  });

  it("lists only the project root's entries for an empty @, directories first, asking for nothing else", async () => {
    const { field, sent } = setUp();
    await typeText(field, "@");
    expect(optionTexts().slice(-2)).toEqual(["src", "README.md"]);
    expect(sent.filter((body) => body.type === "list_project_dir" || body.type === "search_project_files" || body.type === "list_project_changes")).toEqual([{ type: "list_project_dir", project: "p1", path: "", slot: "mention:p1" }]);
  });

  it("moves through the options with the arrow keys and inserts the picked file as a chip of its name that sends its path relative to the project root", async () => {
    const { field, daemon } = setUp();
    await typeText(field, "see @src/");
    expect(press(field, { key: "ArrowDown" }).defaultPrevented).toBe(true);
    expect(field.getAttribute("aria-activedescendant")).toBe(options()[1].id);
    press(field, { key: "ArrowUp" });
    press(field, { key: "ArrowUp" });
    expect(field.getAttribute("aria-activedescendant")).toBe(options().at(-1)!.id);
    press(field, { key: "ArrowDown" });
    press(field, { key: "ArrowDown" });
    press(field, { key: "ArrowDown" });
    expect(press(field, { key: "Enter" }).defaultPrevented).toBe(true);
    expect(segmentsOfText(composerDraft(daemon.store, "me").text)).toEqual([{ kind: "text", text: "see " }, { kind: "mention", mention: "file", label: "apple.ts", content: "src/apple.ts" }, { kind: "text", text: " " }]);
    expect(listbox()).toBeNull();
    expect(editorCaret(field)).toBe(composerDraft(daemon.store, "me").text.length);
  });

  it("inserts a picked session as a chip of its title that sends its id alone, with Tab as with Enter", async () => {
    const { field, daemon } = setUp();
    await typeText(field, "ask @near");
    expect(optionTexts()).toEqual(["Near workapp"]);
    press(field, { key: "Tab" });
    expect(segmentsOfText(composerDraft(daemon.store, "me").text)).toEqual([{ kind: "text", text: "ask " }, { kind: "mention", mention: "session", label: "Near work", content: "near" }, { kind: "text", text: " " }]);
  });

  it("picks an option pressed with the pointer, keeping focus in the field", async () => {
    const { field, daemon } = setUp();
    await typeText(field, "@");
    const target = options().find((option) => option.textContent?.startsWith("Far away"))!;
    const down = new MouseEvent("mousedown", { bubbles: true, cancelable: true });
    act(() => {
      target.dispatchEvent(down);
    });
    expect(down.defaultPrevented).toBe(true);
    act(() => target.click());
    expect(segmentsOfText(composerDraft(daemon.store, "me").text)).toEqual([{ kind: "mention", mention: "session", label: "Far away", content: "far" }, { kind: "text", text: " " }]);
    expect(document.activeElement).toBe(field);
  });

  it("leaves Enter and the arrows to an input method composing, and Command-Enter to sending", async () => {
    const { field, daemon } = setUp();
    await typeText(field, "@");
    expect(press(field, { key: "Enter", isComposing: true }).defaultPrevented).toBe(false);
    expect(press(field, { key: "ArrowDown", keyCode: 229 } as KeyboardEventInit).defaultPrevented).toBe(false);
    expect(field.getAttribute("aria-activedescendant")).toBe(options()[0].id);
    expect(composerDraft(daemon.store, "me").text).toBe("@");
  });

  it("follows text an input method commits into the query", async () => {
    const { field } = setUp();
    await typeText(field, "@");
    await typeText(field, "@近");
    expect(optionTexts()).toEqual([]);
    await typeText(field, "@Near");
    expect(optionTexts()).toEqual(["Near workapp"]);
  });

  it("closes with Escape until another mention is begun, leaving the text alone", async () => {
    const { field, daemon } = setUp();
    await typeText(field, "@sr");
    const escape = press(field, { key: "Escape" });
    expect(escape.defaultPrevented).toBe(true);
    expect(listbox()).toBeNull();
    expect(composerDraft(daemon.store, "me").text).toBe("@sr");
    await typeText(field, "@src");
    expect(listbox()).toBeNull();
    await typeText(field, "@src @");
    expect(listbox()).not.toBeNull();
  });

  it("does not open for an @ inside a word, and closes once the mention is ended by a space", async () => {
    const { field } = setUp();
    await typeText(field, "me@example");
    expect(listbox()).toBeNull();
    await typeText(field, "@src");
    expect(listbox()).not.toBeNull();
    await typeText(field, "@src ");
    expect(listbox()).toBeNull();
  });

  it("closes when the field loses focus", async () => {
    const { field } = setUp();
    await typeText(field, "@");
    act(() => field.blur());
    expect(listbox()).toBeNull();
  });

  it("lists no files in a hub session's composer, and says so when no session matches", async () => {
    const hubSession = sessionOf("cs", "c1", undefined, "Workspace", "idle");
    const { field, sent } = setUp({ session: hubSession });
    await typeText(field, "@");
    expect(groups()).toEqual(["Sessions"]);
    expect(sent.some((body) => body.type === "list_project_dir")).toBe(false);
    await typeText(field, "@nothing-like-it");
    expect(options()).toEqual([]);
    expect(document.body.textContent).toContain(messageText("en", "composer.mention.none"));
  });

  it("says no files match while sessions still do, in the files' place below the sessions", async () => {
    const { field } = setUp();
    await typeText(field, "@near");
    expect(groups()).toEqual(["Sessions"]);
    expectNoteBelowSessions("No matching files");
  });

  it("does not open while a message is being sent", async () => {
    const { field } = setUp({ holdSend: true });
    await typeText(field, "hello");
    press(field, { key: "Enter", metaKey: true });
    await typeText(field, "hello @");
    expect(listbox()).toBeNull();
  });

  it("names no list or option while the picker is closed, staying a plain text box", async () => {
    const { field } = setUp();
    await typeText(field, "plain text");
    expect(field.getAttribute("aria-autocomplete")).toBe("list");
    expect(field.getAttribute("role")).toBe("textbox");
    expect(field.hasAttribute("aria-controls")).toBe(false);
    expect(field.hasAttribute("aria-activedescendant")).toBe(false);
  });

  it("says the project's files are being searched while the search is out, below the sessions that already list", async () => {
    const { field } = setUp({ holdSearch: true });
    await typeText(field, "@zz");
    expect(document.body.textContent).toContain(messageText("en", "browser.filter.searching"));
    await typeText(field, "@near");
    expect(optionTexts()).toEqual(["Near workapp"]);
    expectNoteBelowSessions("Searching project files");
  });

  describe("the note, spoken from a status since focus stays in the text area", () => {
    // The picker's own status, beside its list (the composer has one of its own).
    const status = () => listbox()!.parentElement!.querySelector<HTMLElement>(":scope > [role=status]")!;
    const afterFirstWrite = () => act(async () => {
      vi.advanceTimersByTime(FIRST_WRITE_DELAY_MS);
    });

    it("says the files are being searched, then that none match, the visible note hidden from it", async () => {
      const { field } = setUp({ holdSearch: true });
      await typeText(field, "@zz");
      await afterFirstWrite();
      expect(status().textContent).toBe(messageText("en", "browser.filter.searching"));
      const visible = [...document.querySelectorAll<HTMLElement>("[aria-hidden]")].find((element) => element.textContent === "Searching project files");
      expect(visible).toBeDefined();
    });

    it("says no files match, in place, as the query changes while the picker shows", async () => {
      const { field } = setUp();
      await typeText(field, "@");
      await afterFirstWrite();
      expect(status().textContent).toBe("");
      await typeText(field, "@near");
      expect(status().textContent).toBe(messageText("en", "composer.mention.noFiles"));
    });

    it("says the files could not be searched as an alert, not from the status", async () => {
      const { field } = setUp({ failSearch: true });
      await typeText(field, "@near");
      await afterFirstWrite();
      expect(status().textContent).toBe("");
      const alert = () => listbox()!.parentElement!.querySelector<HTMLElement>(":scope > [role=alert]");
      expect(alert()).toBeNull();
      await act(async () => {
        vi.advanceTimersByTime(AFTER_FOCUS_MOVE_DELAY_MS);
      });
      expect(alert()!.textContent).toBe(messageText("en", "composer.mention.filesFailed"));
    });

    it("says no session matches in a hub session's composer", async () => {
      const { field } = setUp({ session: sessionOf("cs", "c1", undefined, "Workspace", "idle") });
      await typeText(field, "@nothing-like-it");
      await afterFirstWrite();
      expect(status().textContent).toBe(messageText("en", "composer.mention.none"));
    });
  });

  it("inserts a picked path with whitespace as a chip that sends it quoted, as a file dropped on the terminal is", async () => {
    const { field, daemon } = setUp();
    await typeText(field, "read @notes/");
    expect(optionTexts()).toEqual([`notes/${HERE}`, "notes/to do.md"]);
    press(field, { key: "ArrowDown" });
    press(field, { key: "Enter" });
    expect(segmentsOfText(composerDraft(daemon.store, "me").text)).toEqual([{ kind: "text", text: "read " }, { kind: "mention", mention: "file", label: "to do.md", content: "'notes/to do.md'" }, { kind: "text", text: " " }]);
  });
});

describe("the composer's @ picker, further", () => {
  it("goes on into a picked directory, listing its entries, and ends the mention at a file picked there", async () => {
    const { field, daemon, sent } = setUp();
    await typeText(field, "open @");
    highlight(field, "src");
    press(field, { key: "Enter" });
    expect(composerDraft(daemon.store, "me").text).toBe("open @src/");
    await act(async () => {
      vi.advanceTimersByTime(MENTION_DEBOUNCE_MS);
    });
    await act(async () => {});
    expect(listbox()).not.toBeNull();
    expect(sent).toContainEqual({ type: "list_project_dir", project: "p1", path: "src", slot: "mention:p1" });
    expect(optionTexts()).toEqual([`src/${HERE}`, "src/app.ts", "src/apple.ts", "src/zoo.ts"]);
    expect(field.getAttribute("aria-activedescendant")).toBe(options()[0].id);
    press(field, { key: "ArrowDown" });
    press(field, { key: "Enter" });
    expect(segmentsOfText(composerDraft(daemon.store, "me").text)).toEqual([{ kind: "text", text: "open " }, { kind: "mention", mention: "file", label: "app.ts", content: "src/app.ts" }, { kind: "text", text: " " }]);
    expect(listbox()).toBeNull();
  });

  it("leads the files inside a folder with the folder itself, labelled with its trailing slash", async () => {
    const { field } = setUp();
    await typeText(field, "@src/");
    expect(optionTexts()).toEqual([`src/${HERE}`, "src/app.ts", "src/apple.ts", "src/zoo.ts"]);
    expect(field.getAttribute("aria-activedescendant")).toBe(options()[0].id);
  });

  it("hints \"This folder\" on the folder itself only, not on the folders listed in it", async () => {
    const { field } = setUp({ src: [entry("lib", "directory"), entry("app.ts", "file")] });
    await typeText(field, "@src/");
    expect(optionTexts()).toEqual([`src/${HERE}`, "src/lib", "src/app.ts"]);
  });

  it("inserts the folder itself as a directory chip that sends its path and ends the mention, rather than going on into it", async () => {
    const { field, daemon, sent } = setUp();
    await typeText(field, "read @src/");
    press(field, { key: "Enter" });
    expect(segmentsOfText(composerDraft(daemon.store, "me").text)).toEqual([{ kind: "text", text: "read " }, { kind: "mention", mention: "directory", label: "src", content: "src" }, { kind: "text", text: " " }]);
    expect(listbox()).toBeNull();
    expect(sent.filter((body) => body.type === "list_project_dir")).toHaveLength(1);
  });

  it.each([
    ["a bare @, which names no folder", "@", ["Near workapp", "Workspace helperMain's hub session", "Far awayother", "src", "README.md"]],
    ["a query that is not a folder, still being typed", "@src/ap", ["src/app.ts", "src/apple.ts"]],
  ])("offers no row for the folder itself for %s", async (_name, query, expected) => {
    const { field } = setUp();
    await typeText(field, query);
    expect(optionTexts()).toEqual(expected);
  });

  it.each([
    ["a folder the daemon could not list", "@src/", { failList: true }],
    ["a folder whose path holds a % escape, which is not the path the daemon lists", "@a%20b/", {}],
  ])("offers no row for the folder itself for %s, once its listing is in", async (_name, query, setUpOptions) => {
    const { field } = setUp(setUpOptions);
    await typeText(field, query);
    expect(document.body.textContent).toContain(messageText("en", "composer.mention.noFiles"));
    expect(optionTexts()).toEqual([]);
  });

  it("counts the folder itself toward the most files listed at once", async () => {
    const { field } = setUp({ src: Array.from({ length: MENTION_PATH_LIMIT + 5 }, (_, index) => entry(`f${String(index).padStart(2, "0")}.ts`, "file")) });
    await typeText(field, "@src/");
    expect(options()).toHaveLength(MENTION_PATH_LIMIT);
    expect(optionTexts()[0]).toBe(`src/${HERE}`);
    expect(optionTexts().at(-1)).toBe(`src/f${String(MENTION_PATH_LIMIT - 2).padStart(2, "0")}.ts`);
  });

  it("says no files match below the folder itself, where the folder walked into is empty", async () => {
    const { field } = setUp({ src: [] });
    await typeText(field, "@src/");
    expect(optionTexts()).toEqual([`src/${HERE}`]);
    const note = [...listbox()!.querySelectorAll<HTMLElement>("div")].find((element) => element.textContent === "No matching files");
    expect(note).toBeDefined();
    const files = listbox()!.querySelector<HTMLElement>("[role=group]")!;
    expect(files.compareDocumentPosition(note!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(files.contains(note!)).toBe(false);
  });

  it("offers no row for a folder held from the last query while the next folder's listing is out", async () => {
    const { field } = setUp();
    await typeText(field, "@src/");
    expect(optionTexts()[0]).toBe(`src/${HERE}`);
    typeInEditor(field, "@notes/");
    await act(async () => {});
    expect(optionTexts()).toContain("src/app.ts");
    expect(optionTexts().filter((text) => text?.endsWith(HERE))).toEqual([]);
  });

  it("inserts a picked directory whose path would not read back as a mention as a chip that sends it quoted, and ends the mention", async () => {
    const { field, daemon } = setUp({ root: [entry("my docs", "directory"), ...ROOT] });
    await typeText(field, "read @");
    highlight(field, "my docs");
    press(field, { key: "Enter" });
    expect(segmentsOfText(composerDraft(daemon.store, "me").text)).toEqual([{ kind: "text", text: "read " }, { kind: "mention", mention: "directory", label: "my docs", content: "'my docs'" }, { kind: "text", text: " " }]);
    expect(listbox()).toBeNull();
  });

  it("asks the daemon once for what was typed in a quick run, a short wait after the last key", async () => {
    const { field, sent } = setUp();
    await act(async () => {
      for (const text of ["@a", "@ap", "@app"]) typeInEditor(field, text);
    });
    expect(sent.filter((body) => body.type === "search_project_files")).toEqual([]);
    await act(async () => {
      vi.advanceTimersByTime(MENTION_DEBOUNCE_MS);
    });
    await act(async () => {});
    expect(sent.filter((body) => body.type === "search_project_files")).toEqual([{ type: "search_project_files", project: "p1", query: "", slot: "mention:p1" }]);
    expect(optionTexts()).toEqual(["src/app.ts", "src/apple.ts"]);
  });

  it("says the files could not be searched while the sessions still list", async () => {
    const { field } = setUp({ failSearch: true });
    await typeText(field, "@near");
    expect(document.body.textContent).toContain(messageText("en", "composer.mention.filesFailed"));
    expect(optionTexts()).toEqual(["Near workapp"]);
    expectNoteBelowSessions("Could not search project files");
  });

  it("leaves Tab and Escape to an input method composing, the list staying open", async () => {
    const { field, daemon } = setUp();
    await typeText(field, "@");
    expect(press(field, { key: "Tab", isComposing: true }).defaultPrevented).toBe(false);
    expect(press(field, { key: "Escape", keyCode: 229 } as KeyboardEventInit).defaultPrevented).toBe(false);
    expect(listbox()).not.toBeNull();
    expect(composerDraft(daemon.store, "me").text).toBe("@");
  });

  it("leaves Enter alone, as a new line, where nothing matches and the send key is Command-Enter", async () => {
    composerSendKey.set("primary_enter");
    const { field } = setUp();
    await typeText(field, "@zzz-nothing");
    expect(options()).toEqual([]);
    press(field, { key: "Enter" });
    expect(editorValue(field)).toBe("@zzz-nothing\n");
  });

  it("picks on Enter and sends nothing while the picker is open, though Enter is the send key", async () => {
    const { field, sent, daemon } = setUp();
    await typeText(field, "read @src/");
    press(field, { key: "ArrowDown" });
    expect(press(field, { key: "Enter" }).defaultPrevented).toBe(true);
    expect(segmentsOfText(composerDraft(daemon.store, "me").text)).toEqual([{ kind: "text", text: "read " }, { kind: "mention", mention: "file", label: "app.ts", content: "src/app.ts" }, { kind: "text", text: " " }]);
    expect(sent.some((body) => body.type === "create_queued_message")).toBe(false);
  });

  it("does not take Shift-Tab or a modified Enter as a pick", async () => {
    const { field, daemon } = setUp();
    await typeText(field, "@");
    // Neither picks: Shift Tab moves focus on, a modified Enter is the editor's (or the send key's).
    press(field, { key: "Tab", shiftKey: true });
    press(field, { key: "Enter", ctrlKey: true });
    expect(composerDraft(daemon.store, "me").text).toMatch(/^@\s*$/u);
  });

  it("opens again for a mention begun on a new line", async () => {
    const { field } = setUp();
    await typeText(field, "first line\n@near");
    expect(optionTexts()).toEqual(["Near workapp"]);
  });
});

describe("the composer's text around an @, as a keyboard edits it", () => {
  // A browser runs the microtasks after each listener of an event the user caused, React's flush of state set in one
  // among them; jsdom, dispatching from a script, runs none until the dispatch returns. Each listener a text area takes
  // is followed by that flush here, so a state update made in one renders before React's own listener reads the edit,
  // as it does in a browser.
  beforeEach(() => {
    const add = HTMLElement.prototype.addEventListener;
    const spy = vi.spyOn(HTMLElement.prototype, "addEventListener").mockImplementation(function (this: HTMLElement, type, listener, options) {
      if (typeof listener !== "function") return add.call(this, type, listener, options);
      const wrapped = (event: globalThis.Event) => {
        listener.call(this, event);
        flushSync(() => {});
      };
      wrappedListeners.set(listener, wrapped);
      return add.call(this, type, wrapped, options);
    });
    const remove = HTMLElement.prototype.removeEventListener;
    const removeSpy = vi.spyOn(HTMLElement.prototype, "removeEventListener").mockImplementation(function (this: HTMLElement, type, listener, options) {
      const wrapped = typeof listener === "function" ? wrappedListeners.get(listener) : undefined;
      return remove.call(this, type, wrapped ?? listener, options);
    });
    return () => {
      spy.mockRestore();
      removeSpy.mockRestore();
    };
  });
  const wrappedListeners = new WeakMap<object, (event: globalThis.Event) => void>();

  /** One edit as a browser makes it: the value changes and `input` fires, its listeners each run with their own
   * microtasks after them (outside `act`, which would batch what a real event does not), then React's work settles. */
  async function edit(field: HTMLElement, text: string) {
    typeInEditor(field, text);
    await act(async () => {
      vi.advanceTimersByTime(MENTION_DEBOUNCE_MS);
    });
  }

  it("keeps a typed @, opens the picker, and lets Backspace take it away again", async () => {
    const { field, daemon } = setUp();
    await edit(field, "hi ");
    await edit(field, "hi @");
    expect(editorValue(field)).toBe("hi @");
    expect(composerDraft(daemon.store, "me").text).toBe("hi @");
    expect(listbox()).not.toBeNull();
    await edit(field, "hi @@");
    expect(composerDraft(daemon.store, "me").text).toBe("hi @@");
    await edit(field, "hi @");
    await edit(field, "hi ");
    expect(editorValue(field)).toBe("hi ");
    expect(composerDraft(daemon.store, "me").text).toBe("hi ");
    expect(listbox()).toBeNull();
  });

  it("keeps a filter typed after the @", async () => {
    const { field, daemon } = setUp();
    await edit(field, "@");
    await edit(field, "@s");
    await edit(field, "@sr");
    expect(editorValue(field)).toBe("@sr");
    expect(composerDraft(daemon.store, "me").text).toBe("@sr");
  });
});

describe("the composer's skill picker", () => {
  // The test agent as the daemon would serve it with each way of naming a skill, not any real agent's declaration.
  const FIRST: SkillMention = { prefix: "/", anywhere: false };
  const ANYWHERE: SkillMention = { prefix: "$", anywhere: true };
  const agentMe = sessionOf("me", "c1", "p1", "Me", "idle", { started_at: 50, agent: TEST_AGENT_PROVIDER.id });
  const agentProviders = (mention: SkillMention | null): ProviderInfo[] => [{ ...TEST_AGENT_PROVIDER, capabilities: { ...TEST_AGENT_PROVIDER.capabilities, skill_mention: mention } }];
  const skillSetUp = ({ mention = FIRST, ...rest }: { mention?: SkillMention | null; skills?: SessionSkill[]; failSkills?: boolean; holdSkills?: boolean } = {}) =>
    setUp({ session: agentMe, providers: agentProviders(mention), ...rest });
  const skillRequests = (sent: ClientRequestBody[]) => sent.filter((body) => body.type === "list_session_skills");

  it("opens on the agent's prefix at the start of the text with its skills in name order, each with its description", async () => {
    const { field, sent } = skillSetUp();
    await typeText(field, "/");
    expect(groups()).toEqual(["Skills"]);
    expect(optionTexts()).toEqual(["/build-deployBuild, then deploy", "/deployShip the current branch", "/plugin:redeployDeploy again", "/review"]);
    expect(skillRequests(sent)).toEqual([{ type: "list_session_skills", session: "me" }]);
    expect(listbox()!.getAttribute("aria-label")).toBe("Skills");
    expect(field.getAttribute("aria-controls")).toBe(listbox()!.id);
    expect(field.getAttribute("aria-activedescendant")).toBe(options()[0].id);
    // The @ picker's sources are not asked.
    expect(sent.some((body) => body.type === "list_project_dir")).toBe(false);
  });

  it("filters by the query, names starting with it before names containing it, and asks the daemon once", async () => {
    const { field, sent } = skillSetUp();
    await typeText(field, "/");
    await typeText(field, "/dep");
    expect(optionTexts()).toEqual(["/deployShip the current branch", "/build-deployBuild, then deploy", "/plugin:redeployDeploy again"]);
    await typeText(field, "/DEPLOY");
    expect(optionTexts()).toHaveLength(3);
    expect(skillRequests(sent)).toHaveLength(1);
  });

  it("asks again each time the picker opens", async () => {
    const { field, sent } = skillSetUp();
    await typeText(field, "/");
    await typeText(field, "/ ");
    expect(listbox()).toBeNull();
    await typeText(field, "/");
    expect(skillRequests(sent)).toHaveLength(2);
  });

  it("does not open for the prefix after other text where it must come first", async () => {
    const { field, sent } = skillSetUp();
    await typeText(field, "see /");
    expect(listbox()).toBeNull();
    expect(skillRequests(sent)).toHaveLength(0);
  });

  it("opens for a prefix after whitespace anywhere in the text where the agent allows it", async () => {
    const { field } = skillSetUp({ mention: ANYWHERE });
    await typeText(field, "run $dep");
    expect(optionTexts()[0]).toBe("$deployShip the current branch");
    await typeText(field, "run/dep");
    expect(listbox()).toBeNull();
  });

  it("inserts the picked skill with the prefix and a space, with Enter and Tab alike", async () => {
    const { field, daemon } = skillSetUp();
    await typeText(field, "/dep");
    press(field, { key: "ArrowDown" });
    expect(options()[1].getAttribute("aria-selected")).toBe("true");
    press(field, { key: "Enter" });
    expect(composerDraft(daemon.store, "me").text).toBe("/build-deploy ");
    expect(listbox()).toBeNull();
    expect(editorCaret(field)).toBe(14);
    await typeText(field, "/rev");
    press(field, { key: "Tab" });
    expect(composerDraft(daemon.store, "me").text).toBe("/review ");
    expect(listbox()).toBeNull();
  });

  it("replaces a token that runs past the caret, adding no space where whitespace follows", async () => {
    const { field, daemon } = skillSetUp({ mention: ANYWHERE });
    await typeText(field, "use $de and more");
    act(() => setEditorSelection(field, 7, 7));
    await act(async () => {
      field.dispatchEvent(new KeyboardEvent("keyup", { bubbles: true, key: "ArrowLeft" }));
    });
    expect(listbox()).not.toBeNull();
    press(field, { key: "Tab" });
    expect(composerDraft(daemon.store, "me").text).toBe("use $deploy and more");
  });

  it("picks a row pressed with the pointer, keeping focus in the field", async () => {
    const { field, daemon } = skillSetUp();
    await typeText(field, "/rev");
    const mouseDown = new MouseEvent("mousedown", { bubbles: true, cancelable: true });
    act(() => {
      options()[0].dispatchEvent(mouseDown);
      options()[0].click();
    });
    expect(mouseDown.defaultPrevented).toBe(true);
    expect(composerDraft(daemon.store, "me").text).toBe("/review ");
    expect(document.activeElement).toBe(field);
  });

  it("closes with Escape until another prefix is begun, and when the field loses focus", async () => {
    const { field, daemon } = skillSetUp();
    await typeText(field, "/re");
    expect(press(field, { key: "Escape" }).defaultPrevented).toBe(true);
    expect(listbox()).toBeNull();
    expect(composerDraft(daemon.store, "me").text).toBe("/re");
    await typeText(field, "/rev");
    expect(listbox()).toBeNull();
    await typeText(field, "/");
    expect(listbox()).toBeNull();
    act(() => field.blur());
    act(() => field.focus());
    await typeText(field, "/");
    expect(listbox()).not.toBeNull();
    act(() => field.blur());
    expect(listbox()).toBeNull();
  });

  it("says no skills match", async () => {
    const { field } = skillSetUp();
    await typeText(field, "/zzz");
    expect(options()).toEqual([]);
    expect(document.body.textContent).toContain(messageText("en", "composer.mention.noSkills"));
  });

  it("says the skills could not be listed", async () => {
    const { field } = skillSetUp({ failSkills: true });
    await typeText(field, "/");
    expect(document.body.textContent).toContain(messageText("en", "composer.mention.skillsFailed"));
    await act(async () => {
      vi.advanceTimersByTime(AFTER_FOCUS_MOVE_DELAY_MS);
    });
    expect(listbox()!.parentElement!.querySelector(":scope > [role=alert]")!.textContent).toBe(messageText("en", "composer.mention.skillsFailed"));
  });

  it("says the skills are loading while the request is out", async () => {
    const { field } = skillSetUp({ holdSkills: true });
    await typeText(field, "/");
    expect(document.body.textContent).toContain("Loading skills");
  });

  it("leaves an @ mention to the @ picker, and a session whose agent names no skills to it alone", async () => {
    const { field } = skillSetUp({ mention: null });
    await typeText(field, "/");
    expect(listbox()).toBeNull();
    await typeText(field, "@");
    expect(groups()).toEqual(["Sessions", "Files"]);
  });

  it("asks again once the connection is back after the request was lost with it", async () => {
    const asked: ClientRequestBody[] = [];
    const daemon = testDaemon({
      state: { ...snapshotState({ sessions: [agentMe], messageQueues: {} }), providers: agentProviders(FIRST) },
      request: async (body): Promise<Event> => {
        if (body.type !== "list_session_skills") return { type: "ack", id: null };
        asked.push(body);
        if (asked.length === 1) throw new CodedError("The connection is closed.", "connection_closed", {});
        return { type: "session_skills_listed", id: null, session: body.session, skills: [{ name: "review" }] };
      },
    });
    const container = mountHost(<SessionComposer session={agentMe} />, { daemon, platform: { kind: "browser", host: MAC_HOST } });
    const field = editorField(container);
    act(() => field.focus());
    await typeText(field, "/");
    expect(asked).toHaveLength(1);
    expect(options()).toEqual([]);
    await act(async () => daemon.store.setState({ snapshotEpoch: daemon.store.getState().snapshotEpoch + 1 }));
    expect(asked).toHaveLength(2);
    expect(optionTexts()).toEqual(["/review"]);
  });

  it("says no skills match where the agent has none", async () => {
    const { field } = skillSetUp({ skills: [] });
    await typeText(field, "/");
    expect(options()).toEqual([]);
    expect(document.body.textContent).toContain(messageText("en", "composer.mention.noSkills"));
  });

  it("offers an @ mention after a skill prefix to the @ picker, which asks for no skills", async () => {
    const { field, sent } = skillSetUp();
    await typeText(field, "/review @");
    expect(groups()).toEqual(["Sessions", "Files"]);
    expect(sent.filter((body) => body.type === "list_session_skills")).toEqual([]);
  });

  it("offers a skill prefix after an @ mention to the skill picker where the agent allows it, and an @ after the prefix to the @ picker", async () => {
    const { field } = skillSetUp({ mention: ANYWHERE });
    await typeText(field, "@src $");
    expect(groups()).toEqual(["Skills"]);
    expect(optionTexts()[0]).toBe("$build-deployBuild, then deploy");
    await typeText(field, "$dep @");
    expect(groups()).toEqual(["Sessions", "Files"]);
  });

  it("does not open already closed for a skill prefix that replaces a closed @ at the same place", async () => {
    const { field } = skillSetUp({ mention: ANYWHERE });
    await typeText(field, "@d");
    expect(press(field, { key: "Escape" }).defaultPrevented).toBe(true);
    expect(listbox()).toBeNull();
    await typeText(field, "$d");
    expect(listbox()).not.toBeNull();
    expect(groups()).toEqual(["Skills"]);
  });
});
