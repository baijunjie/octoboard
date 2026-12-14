// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, onTestFinished } from "vitest";

import { DaemonProvider } from "../../store";
import { BROWSER_HOST } from "../../test/hosts";
import { mountHost } from "../../test/mountHost";
import { testDaemon } from "../../test/testDaemon";
import { useDaemonHostIsThisMachine } from "./useDaemonHostIsThisMachine";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function Reading() {
  return <span>{String(useDaemonHostIsThisMachine())}</span>;
}

it.each([
  ["the desktop application's own window on its local daemon", "tauri", true, true],
  ["a remote window of the desktop application, which reaches its daemon at a loopback address too", "tauri", false, false],
  ["a desktop window on a daemon whose locality is unknown", "tauri", undefined, false],
  ["a browser at a loopback address, which may be an SSH forward to another machine", "browser", true, false],
  ["a browser at another address", "browser", false, false],
  ["a browser on a daemon whose locality is unknown", "browser", undefined, false],
] as const)("answers whether %s is the daemon host's machine", (_window, kind, isLocal, expected) => {
  const container = mountHost(<Reading />, { daemon: testDaemon({ isLocal }), platform: { kind, host: BROWSER_HOST } });
  expect(container.textContent).toBe(String(expected));
});

it.each([true, false, undefined])("answers no where no platform is provided, whatever the daemon's locality (isLocal %s)", (isLocal) => {
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  onTestFinished(() => {
    act(() => root.unmount());
    container.remove();
  });
  act(() => root.render(<DaemonProvider value={testDaemon({ isLocal })}><Reading /></DaemonProvider>));
  expect(container.textContent).toBe("false");
});
