// Shared by the `SessionDialog` test files, which split the dialog's tests by area.
import { act } from "react";
import { createRoot } from "react-dom/client";
import { vi } from "vitest";

import type { Session } from "../protocol";
import type { NewSessionBinding } from "./dialogRequest";
import { type WorkspaceExtra, workspaceOf, type ProjectExtra, projectOf, sessionOf } from "../fixtures/builders";
import { DaemonProvider, type Daemon, type State } from "../store";
import { buttons, optionElements, pickerNamed } from "../test/dom";
import { testDaemon } from "../test/testDaemon";
import { BASELINE_PROVIDERS } from "../test/testProviders";
import { trackMountRefocus } from "../components/dialog/dialogTestSupport";
import { SessionDialog } from "./SessionDialog";
export { LOCATE_DELAY_MS } from "./useResumeTarget";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

export const parentWorkspace = workspaceOf("c-1", "Main");
export const project = projectOf("p-1", parentWorkspace.id, "Search API");

function fakeDaemon(initial: Partial<State> = {}): Daemon {
  return testDaemon({
    state: { providers: BASELINE_PROVIDERS, ...initial },
    request: vi.fn(async () => ({ type: "ack", id: null })) as Daemon["request"],
    showNotice: vi.fn(),
  });
}

/** Renders the dialog and returns its container, root and daemon, so a test can query the rendered
 * body, read the requests sent and unmount it, along with `pastMountRefocus`, which the test awaits
 * before a step whose focus it asserts (see `trackMountRefocus`). */
export function renderDialog(
  sessions: Session[],
  initial: Partial<State> = {},
  workspaceOverride: WorkspaceExtra = {},
  binding: NewSessionBinding = { kind: "choose" },
  projectOverride: ProjectExtra | null = {},
): { container: HTMLElement; root: ReturnType<typeof createRoot>; daemon: Daemon; onClose: () => void; onOpened: (sessionId: string) => void; onResume: ReturnType<typeof vi.fn<(sessionId: string) => Promise<void>>>; pastMountRefocus: () => Promise<void> } {
  const daemon = fakeDaemon(initial);
  const onClose = vi.fn();
  const onOpened = vi.fn();
  const onResume = vi.fn<(sessionId: string) => Promise<void>>(async () => {});
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  act(() =>
    root.render(
      <DaemonProvider value={daemon}>
        <SessionDialog
          workspace={workspaceOf(parentWorkspace.id, parentWorkspace.name, workspaceOverride)}
          project={projectOverride === null ? undefined : projectOf(project.id, parentWorkspace.id, project.name, projectOverride)}
          binding={binding}
          sessions={sessions}
          onClose={onClose}
          onOpened={onOpened}
          onResume={onResume}
        />
      </DaemonProvider>,
    ),
  );
  return { container, root, daemon, onClose, onOpened, onResume, pastMountRefocus: trackMountRefocus() };
}

export const hub1 = sessionOf("s-hub-1", parentWorkspace.id, undefined, "Hub", "idle", { colour: "teal", started_at: 100 });

export { buttons, optionElements, pickerNamed };

export const choose: NewSessionBinding = { kind: "choose" };
