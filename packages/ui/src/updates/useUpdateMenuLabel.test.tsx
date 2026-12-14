// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, onTestFinished } from "vitest";

import { translatorFor } from "../i18n/catalog";
import { isolate } from "../i18n/isolate";
import type { UpdaterCapability } from "../platform";
import { menuKeyOf } from "../statusItem/macosMenuKeys";
import { BROWSER_HOST } from "../test/hosts";
import { TestHost } from "../test/TestHost";
import { testDaemon } from "../test/testDaemon";
import { UpdatesProvider, useUpdateStore } from "./UpdatesProvider";
import type { UpdateState, UpdateStore } from "./updateStore";
import { updateMenuLabel, useUpdateMenuLabel } from "./useUpdateMenuLabel";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

type LabelState = Pick<UpdateState, "phase" | "update" | "currentVersion">;

const t = translatorFor("en");
const FOUND = { version: "9.9.9" };

it.each<[string, LabelState, string, string]>([
  ["installed, whatever else is known", { phase: "installed", update: FOUND, currentVersion: "1.2.3" }, "Updates", "Updates"],
  ["downloading, over the update found", { phase: "downloading", update: FOUND, currentVersion: "1.2.3" }, `Downloading version ${isolate("9.9.9")}…`, `Downloading Version ${isolate("9.9.9")}…`],
  ["an update found, over the version running", { phase: "idle", update: FOUND, currentVersion: "1.2.3" }, `Version ${isolate("9.9.9")} available`, `Version ${isolate("9.9.9")} Available`],
  ["nothing newer, the version running known", { phase: "idle", currentVersion: "1.2.3" }, `Check for updates (current version ${isolate("1.2.3")})`, `Check for Updates (Current Version ${isolate("1.2.3")})`],
  ["nothing newer, the version running not yet known", { phase: "idle" }, "Check for updates", "Check for Updates"],
  ["a check running, the version running known", { phase: "checking", currentVersion: "1.2.3" }, `Check for updates (current version ${isolate("1.2.3")})`, `Check for Updates (Current Version ${isolate("1.2.3")})`],
])("words the menu's update entry for %s", (_name, state, shared, macos) => {
  expect(updateMenuLabel(t, state)).toBe(shared);
  expect(updateMenuLabel(t, state, menuKeyOf(true))).toBe(macos);
  expect(updateMenuLabel(t, state, menuKeyOf(false))).toBe(shared);
});

it("does not render the caller again for the download's progress ticks", async () => {
  let tick!: (downloaded: number) => void;
  let renders = 0;
  let store: UpdateStore | undefined;
  const updater: UpdaterCapability = {
    currentVersion: async () => "1.2.3",
    check: async () => FOUND,
    install: (onProgress) => {
      tick = (downloaded) => onProgress({ downloaded, total: 100 });
      return new Promise<void>(() => {});
    },
  };
  function Probe() {
    store = useUpdateStore();
    useUpdateMenuLabel();
    renders += 1;
    return null;
  }
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  onTestFinished(() => {
    act(() => root.unmount());
    container.remove();
  });
  await act(async () => root.render(
    <TestHost daemon={testDaemon()} platform={{ kind: "tauri", host: BROWSER_HOST, updater }}>
      <UpdatesProvider firstCheckDelayMs={null}><Probe /></UpdatesProvider>
    </TestHost>,
  ));
  await act(async () => store!.check("manual"));
  await act(async () => {
    void store!.install();
  });
  const before = renders;
  await act(async () => tick(10));
  await act(async () => tick(60));
  expect(renders).toBe(before);
});
