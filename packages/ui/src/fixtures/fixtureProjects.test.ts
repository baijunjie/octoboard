// @vitest-environment jsdom
import { describe, expect, it } from "vitest";

import { createFixtureDaemon } from "./fixtureDaemon";
import { workspaceOf, projectOf, sameForEveryAgent, sessionOf, snapshotState } from "./builders";
import type { Fixture } from "./fixture";

const make = (extra: Partial<Fixture> = {}) => createFixtureDaemon({ state: snapshotState({ workspaces: [workspaceOf("c", "Main")] }), ...extra });

describe("fixture project detection", () => {
  it("distinguishes existing and new directories without adding a project", async () => {
    const daemon = make({ detections: { "/code/new-project": { agent: null, directory_exists: false }, "/code/site": { agent: "codex" } } });
    await expect(daemon.request({ type: "detect_directory_agent", path: "/code/new-project" })).resolves.toEqual({ type: "agent_detected", id: null, agent: null, directory_exists: false });
    await expect(daemon.request({ type: "detect_directory_agent", path: "/code/site" })).resolves.toEqual({ type: "agent_detected", id: null, agent: "codex", directory_exists: true });
    await expect(daemon.request({ type: "detect_directory_agent", path: "/code/plain" })).resolves.toEqual({ type: "agent_detected", id: null, agent: null, directory_exists: true });
    expect(daemon.store.getState().projects.size).toBe(0);
  });

  it("reports a migration assessment only when the request identifies the project", async () => {
    const project = projectOf("p", "c", "Site", { path: "/code/site" });
    const path = "/code/new-site";
    const daemon = make({
      state: snapshotState({ workspaces: [workspaceOf("c", "Main")], projects: [project] }),
      detections: { [path]: { agent: null, directory_exists: true, migration: "empty" } },
    });
    await expect(daemon.request({ type: "detect_directory_agent", path, migration_project: project.id })).resolves.toMatchObject({ migration: "empty" });
    await expect(daemon.request({ type: "detect_directory_agent", path })).resolves.not.toHaveProperty("migration");
  });

  it("omits directory existence from remote probes", async () => {
    const remote_url = "git@example.com:team/site.git";
    const daemon = make({ detections: { [remote_url]: { agent: "codex" } } });
    await expect(daemon.request({ type: "probe_git_remote", remote_url })).resolves.toEqual({ type: "agent_detected", id: null, agent: "codex" });
  });
});

describe("fixture project writes", () => {
  it.each([
    ["~/code/./review/../website/", "/Users/dev/code/website", "website"],
    ["~", "/Users/dev", "dev"],
    ["~//workspace/../review", "/review", "review"],
    ["/../../", "/", "/"],
  ])("derives a blank name independently from the daemon path %s", async (path, expectedPath, name) => {
    const daemon = make();
    await expect(daemon.request({ type: "add_project", workspace_id: "c", source: "local", path, name: " " })).resolves.toEqual({ type: "ack", id: null });
    expect([...daemon.store.getState().projects.values()]).toMatchObject([{ path: expectedPath, name, trust_consent: false, source: "local" }]);
  });

  it.each(["https://example.com/team/review.git///", "git@example.com:team/review.git"])("clones %s beneath the configured default without filling the submitted name", async (remote_url) => {
    const daemon = make();
    const before = daemon.store.getState().settings.default_clone_dir;
    await daemon.request({ type: "add_project", workspace_id: "c", source: "git", remote_url });
    expect([...daemon.store.getState().projects.values()]).toMatchObject([{ name: "review", path: `${before}/review`, remote_url }]);
    expect(daemon.store.getState().settings.default_clone_dir).toBe(before);
  });

  it("keeps explicit text on one project, normalizes tags, and refuses duplicates without changing it", async () => {
    const daemon = make();
    const request = { type: "add_project" as const, workspace_id: "c", source: "local" as const, path: "/code/review", name: "  Chosen name  ", description: " Description ", tags: [" Frontend ", "frontend", "", "Review"] };
    await daemon.request(request);
    const saved = [...daemon.store.getState().projects.values()];
    expect(saved).toMatchObject([{ name: "Chosen name", description: "Description", tags: ["Frontend", "Review"] }]);
    await expect(daemon.request(request)).rejects.toMatchObject({ code: "all_projects_already_added" });
    expect([...daemon.store.getState().projects.values()]).toEqual(saved);
    await expect(daemon.request({ ...request, path: "relative" })).rejects.toMatchObject({ code: "path_not_absolute" });
  });

  it("adds a project with every agent's account and launch filled, naming only what the request names", async () => {
    const daemon = make();
    await daemon.request({ type: "add_project", workspace_id: "c", source: "local", path: "/code/review", accounts: { codex: { kind: "default" } }, launch: { claude: { model: " opus " } } });
    expect([...daemon.store.getState().projects.values()]).toMatchObject([{
      accounts: { claude: { kind: "inherit" }, codex: { kind: "default" }, grok: { kind: "inherit" } },
      launch: { claude: { model: "opus", effort: null }, codex: { model: null, effort: null }, grok: { model: null, effort: null } },
    }]);
  });

  it("puts an account back to inheriting with null and leaves the agents an update does not name alone", async () => {
    const project = projectOf("p", "c", "Site", { accounts: { claude: { kind: "account", id: "a" }, codex: { kind: "default" } } });
    const daemon = make({ state: snapshotState({ workspaces: [workspaceOf("c", "Main")], projects: [project] }) });
    await daemon.request({ type: "update_project", project: "p", accounts: { claude: null } });
    expect(daemon.store.getState().projects.get("p")?.accounts).toEqual({ ...sameForEveryAgent({ kind: "inherit" }), codex: { kind: "default" } });
  });

  it("associates only listed repositories of a parent and ignores shared single-project text for several", async () => {
    const daemon = make({ directories: { "/code": [{ name: "one", path: "/code/one", is_git_repo: true }, { name: "two", path: "/code/two", is_git_repo: true }, { name: "notes", path: "/code/notes", is_git_repo: false }] } });
    await daemon.request({ type: "add_project", workspace_id: "c", source: "parent", path: "/code", name: "Ignored", description: "Ignored" });
    expect([...daemon.store.getState().projects.values()]).toMatchObject([{ name: "one", path: "/code/one", description: null }, { name: "two", path: "/code/two", description: null }]);
  });

  it("updates only mutable supplied settings and keeps stored legacy whitespace unchanged", async () => {
    const project = projectOf("p", "c", " Existing ", { remote_url: "git@example.com:o/original.git", trust_consent: true, launch: { claude: { model: "old", effort: "high" } }, description: " Before " });
    const daemon = make({ state: snapshotState({ workspaces: [workspaceOf("c", "Main")], projects: [project] }) });
    await daemon.request({ type: "update_project", project: "p", description: "Before" });
    expect(daemon.store.getState().projects.get("p")?.description).toBe(" Before ");
    await daemon.request({ type: "update_project", project: "p", name: "Existing", description: "", launch: { claude: { model: null, compatibility: {} } }, default_agent: null, tags: [" One ", "one"] });
    expect(daemon.store.getState().projects.get("p")).toMatchObject({ name: " Existing ", description: null, launch: { claude: { model: null, effort: "high" }, codex: { model: null, effort: null } }, default_agent: null, tags: ["One"], remote_url: project.remote_url, path: project.path, trust_consent: true });
    await daemon.request({ type: "update_project", project: "p", name: "  Changed مرحبا  " });
    expect(daemon.store.getState().projects.get("p")?.name).toBe("Changed مرحبا");
    await expect(daemon.request({ type: "update_project", project: "p", name: " " })).rejects.toMatchObject({ code: "field_required" });
    await expect(daemon.request({ type: "update_project", project: "missing", name: "New" })).rejects.toMatchObject({ code: "unknown_project" });
  });

  it("updates the checked directory of an existing project and preserves its archived sessions", async () => {
    const project = projectOf("p", "c", "Site", { path: "/code/site", source: "git", remote_url: "git@example.com:o/site.git", trust_consent: true });
    const session = sessionOf("s", "c", "p", "Draft", "archived");
    const daemon = make({
      state: snapshotState({ workspaces: [workspaceOf("c", "Main")], projects: [project], sessions: [session] }),
      detections: { [project.path]: { agent: null, directory_exists: false } },
    });
    const base_versions = { path: project.versions.path };
    await daemon.request({ type: "update_project", project: "p", path: "~/code/./site", base_versions });
    expect([...daemon.store.getState().projects.values()]).toEqual([{
      ...project, path: "/Users/dev/code/site", remote_url: null, trust_consent: false, versions: { ...project.versions, path: base_versions.path + 1 },
    }]);
    expect(daemon.store.getState().sessions.get(session.id)).toEqual(session);
    await expect(daemon.request({ type: "update_project", project: "p", path: "/code/another-site", base_versions })).rejects.toMatchObject({ code: "write_conflict" });
    expect(daemon.store.getState().projects.get("p")?.path).toBe("/Users/dev/code/site");
  });

  it("does not associate a missing directory or one already associated with another project", async () => {
    const project = projectOf("p", "c", "Site", { path: "/code/site" });
    const other = projectOf("q", "c", "Other", { path: "/code/other" });
    const daemon = make({
      state: snapshotState({ workspaces: [workspaceOf("c", "Main")], projects: [project, other] }),
      detections: { "/code/new": { agent: null, directory_exists: false } },
    });
    const request = { type: "update_project" as const, project: project.id, name: "Edited" };
    await expect(daemon.request({ ...request, path: "/code/new" })).rejects.toMatchObject({ code: "path_not_found" });
    await expect(daemon.request({ ...request, path: "/code/./other" })).rejects.toMatchObject({ code: "all_projects_already_added" });
    expect([...daemon.store.getState().projects.values()]).toEqual([project, other]);
  });

  it("moves into a missing destination, leaving the original path available as a destination", async () => {
    const project = projectOf("p", "c", "Site", { path: "/code/site", remote_url: "git@example.com:o/site.git" });
    const path = "/code/new-site";
    const daemon = make({
      state: snapshotState({ workspaces: [workspaceOf("c", "Main")], projects: [project] }),
      detections: { [path]: { agent: null, directory_exists: false } },
    });
    const update = { type: "update_project" as const, project: project.id, move_from: project.path };
    await expect(daemon.request({ ...update, path: "/code/existing" })).rejects.toMatchObject({ code: "project_move_failed", params: {} });
    expect(daemon.store.getState().projects.get(project.id)).toEqual(project);
    await daemon.request({ ...update, path });
    expect(daemon.store.getState().projects.get(project.id)).toMatchObject({ path, remote_url: project.remote_url });
    await expect(daemon.request({ type: "detect_directory_agent", path })).resolves.toMatchObject({ directory_exists: true });
    await expect(daemon.request({ type: "detect_directory_agent", path: project.path })).resolves.toMatchObject({ directory_exists: false });
  });

  it.each([
    { migration: "empty", directory_exists: true },
    { migration: "copy", directory_exists: false },
    { migration: "copy_empty", directory_exists: true },
  ])("relocates the directory after confirmation of a $migration destination", async ({ migration, directory_exists }) => {
    const project = projectOf("p", "c", "Site", { path: "/code/site" });
    const path = "/other-volume/site";
    const daemon = make({
      state: snapshotState({ workspaces: [workspaceOf("c", "Main")], projects: [project] }),
      detections: { [path]: { agent: null, directory_exists, migration } },
    });
    const update = { type: "update_project" as const, project: project.id, path, move_from: project.path };
    await expect(daemon.request({ ...update, migration_check: "missing" })).rejects.toMatchObject({ code: "project_move_failed" });
    expect(daemon.store.getState().projects.get(project.id)).toEqual(project);
    await daemon.request({ ...update, migration_check: migration });
    expect(daemon.store.getState().projects.get(project.id)?.path).toBe(path);
    await expect(daemon.request({ type: "detect_directory_agent", path })).resolves.toMatchObject({ directory_exists: true });
    await expect(daemon.request({ type: "detect_directory_agent", path: project.path })).resolves.toMatchObject({ directory_exists: false });
  });

  it("renames the created session title while preserving the agent task title and rejects missing or blank targets", async () => {
    const session = sessionOf("s", "c", "p", "Old name", "idle", { terminal_title: "Agent task" });
    const daemon = make({ state: snapshotState({ sessions: [session] }) });
    await daemon.request({ type: "rename_session", session: "s", title: "  New مرحبا  " });
    expect(daemon.store.getState().sessions.get("s")).toEqual({ ...session, title: "New مرحبا", default_title: "Old name" });
    await expect(daemon.request({ type: "rename_session", session: "s", title: " " })).rejects.toMatchObject({ code: "field_required" });
    await expect(daemon.request({ type: "rename_session", session: "missing", title: "New" })).rejects.toMatchObject({ code: "unknown_session" });
    expect(daemon.store.getState().sessions.get("s")).toEqual({ ...session, title: "New مرحبا", default_title: "Old name" });
  });
});
