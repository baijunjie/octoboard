// @vitest-environment jsdom
import { Alert } from "@heroui/react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, onTestFinished, vi } from "vitest";

import { partSelector } from "../../primitives";
import { errorAlerts } from "./errorAlerts";
import { CodedError } from "../../errors/codedError";
import { detailsButton, openDetails } from "./detailsTestSupport";
import { AlertButton } from "./AlertButton";
import { ErrorAlert } from "./ErrorAlert";
import { FailureAlert } from "./FailureAlert";
import { InlineReference } from "../../i18n/InlineReference";
import { AFTER_FOCUS_MOVE_DELAY_MS } from "../announce/StatusAnnouncer";
import { fakeTimers } from "../../test/clock";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function mount(children: React.ReactNode) {
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  onTestFinished(() => {
    act(() => root.unmount());
    container.remove();
  });
  act(() => root.render(children));
  return { container, render: (children: React.ReactNode) => act(() => root.render(children)) };
}

it.each(["warning", "danger"] as const)("uses stock %s parts and only adds the status fill and the classes that let its buttons wrap beneath the text", (status) => {
  const { container } = mount(<>
    <Alert status={status}><Alert.Indicator /><Alert.Content><Alert.Title>Unavailable</Alert.Title><Alert.Description>Quota used up.</Alert.Description></Alert.Content></Alert>
    <ErrorAlert status={status} title="Unavailable">Quota used up.</ErrorAlert>
  </>);
  const [stock, outer] = Array.from(container.children);
  const wrapped = outer.querySelector(partSelector.alert)!;
  for (const selector of [partSelector.alertIndicator, partSelector.alertContent, partSelector.alertTitle, partSelector.alertDescription]) {
    expect(wrapped.querySelector(selector)?.tagName).toBe(stock.querySelector(selector)?.tagName);
    if (selector === partSelector.alertContent) continue;
    expect(wrapped.querySelector(selector)?.className).toBe(stock.querySelector(selector)?.className);
  }
  const content = (root: Element) => root.querySelector(partSelector.alertContent)!;
  expect([...content(wrapped).classList].filter((name) => !content(stock).classList.contains(name))).toEqual(["min-w-40", "basis-0"]);
  expect([...wrapped.classList].filter((name) => !stock.classList.contains(name))).toEqual([`alert-fill-${status}`, "flex-wrap"]);
  expect(wrapped.querySelector("h1,h2,h3")).toBeNull();
  expect(wrapped.querySelector('[role="alert"]')).toBeNull();
});

it("announces the title and the description together, on a wrapper of its own and not on the stock content", () => {
  const { container, render } = mount(
    <ErrorAlert title="Work unavailable" announce details={<p>Free some disk space.</p>} actions={<button type="button">Try again</button>}>
      Quota used up.
    </ErrorAlert>,
  );
  const announcement = container.querySelector('[role="alert"]')!;
  expect([partSelector.alert, partSelector.alertIndicator, partSelector.alertContent, partSelector.alertTitle, partSelector.alertDescription].some((part) => announcement.matches(part))).toBe(false);
  expect(announcement.parentElement?.matches(partSelector.alertContent)).toBe(true);
  expect(announcement.querySelector(partSelector.alertTitle)?.textContent).toBe("Work unavailable");
  expect(announcement.querySelector(partSelector.alertDescription)?.textContent).toBe("Quota used up.");
  // Never the details or the actions.
  expect(announcement.textContent).toBe("Work unavailableQuota used up.");
  expect(container.querySelectorAll('[role="alert"]')).toHaveLength(1);
  // It is read as the Alert mounts: a later change of the prop does not turn it on or off.
  render(<ErrorAlert title="Work unavailable">Quota used up.</ErrorAlert>);
  expect(container.querySelector('[role="alert"]')).not.toBeNull();
});

it("does not announce a failure that was there as its view opened", () => {
  const { container, render } = mount(<ErrorAlert title="Work unavailable">Quota used up.</ErrorAlert>);
  expect(container.querySelector('[role="alert"]')).toBeNull();
  render(<ErrorAlert title="Work unavailable" announce>Quota used up.</ErrorAlert>);
  expect(container.querySelector('[role="alert"]')).toBeNull();
});

it("waits the focus-feedback delay for each failure attempt without replacing its recovery control", async () => {
  fakeTimers();
  const alert = (attempt: number) => (
    <ErrorAlert title="Could not read" announce announceKey={attempt} announceDelayMs={AFTER_FOCUS_MOVE_DELAY_MS} delayEachAttempt actions={<button type="button">Try again</button>}>
      Connection closed.
    </ErrorAlert>
  );
  const { container, render } = mount(alert(0));
  expect(container.querySelector('[role="alert"]')).toBeNull();
  await act(async () => { await vi.advanceTimersByTimeAsync(AFTER_FOCUS_MOVE_DELAY_MS); });
  const firstAnnouncement = container.querySelector('[role="alert"]');
  expect(firstAnnouncement?.textContent).toBe("Could not readConnection closed.");
  const retry = container.querySelector("button")!;
  act(() => retry.focus());
  render(alert(1));
  expect(container.querySelector('[role="alert"]')).toBeNull();
  await act(async () => { await vi.advanceTimersByTimeAsync(AFTER_FOCUS_MOVE_DELAY_MS); });
  expect(container.querySelector('[role="alert"]')).not.toBe(firstAnnouncement);
  expect(container.querySelector('[role="alert"]')?.textContent).toBe("Could not readConnection closed.");
  expect(container.querySelector("button")).toBe(retry);
  expect(document.activeElement).toBe(retry);
});

it("inside an alert dialog, hides the announcing part from assistive technology only while its delay runs, for each attempt", async () => {
  fakeTimers();
  const alert = (attempt: number, insideAlertDialog = true) => (
    <ErrorAlert title="Could not read" announce announceKey={attempt} announceDelayMs={AFTER_FOCUS_MOVE_DELAY_MS} delayEachAttempt insideAlertDialog={insideAlertDialog} actions={<button type="button">Try again</button>}>
      Connection closed.
    </ErrorAlert>
  );
  const message = (container: HTMLElement) => container.querySelector(partSelector.alertTitle)!.parentElement!;
  const { container, render } = mount(alert(0));
  for (let attempt = 1; attempt <= 2; attempt += 1) {
    // Shown, but out of the alert dialog's reach, which would read it as it is put in place.
    expect(message(container).getAttribute("aria-hidden")).toBe("true");
    expect(message(container).getAttribute("role")).toBeNull();
    // The recovery control is never hidden.
    expect(container.querySelector("button")!.closest('[aria-hidden="true"]')).toBeNull();
    await act(async () => { await vi.advanceTimersByTimeAsync(AFTER_FOCUS_MOVE_DELAY_MS); });
    // Then put in place once more as the one alert, the only text the dialog meets.
    expect(message(container).hasAttribute("aria-hidden")).toBe(false);
    expect(message(container).getAttribute("role")).toBe("alert");
    render(alert(attempt));
  }
  // A failure there as the view opened is not announced, so it is never hidden; nor is one outside an alert dialog.
  const opened = mount(<ErrorAlert title="Could not read" announceDelayMs={AFTER_FOCUS_MOVE_DELAY_MS} insideAlertDialog>Connection closed.</ErrorAlert>);
  expect(message(opened.container).hasAttribute("aria-hidden")).toBe(false);
  const plain = mount(alert(0, false));
  expect(message(plain.container).hasAttribute("aria-hidden")).toBe(false);
});

it("does not let an earlier attempt's pending timer announce a replacement failure before its own delay", async () => {
  fakeTimers();
  const alert = (attempt: number) => (
    <ErrorAlert title="Could not read" announce announceKey={attempt} announceDelayMs={AFTER_FOCUS_MOVE_DELAY_MS} delayEachAttempt>
      Connection closed.
    </ErrorAlert>
  );
  const { container, render } = mount(alert(0));
  const halfDelay = AFTER_FOCUS_MOVE_DELAY_MS / 2;
  await act(async () => { await vi.advanceTimersByTimeAsync(halfDelay); });
  render(alert(1));
  await act(async () => { await vi.advanceTimersByTimeAsync(halfDelay); });
  expect(container.querySelector('[role="alert"]')).toBeNull();
  await act(async () => { await vi.advanceTimersByTimeAsync(halfDelay); });
  expect(container.querySelector('[role="alert"]')?.textContent).toBe("Could not readConnection closed.");
});

it("keeps the original mount delay across attempts by default and announces later attempts immediately", async () => {
  fakeTimers();
  const alert = (attempt: number) => (
    <ErrorAlert title="Could not read" announce announceKey={attempt} announceDelayMs={AFTER_FOCUS_MOVE_DELAY_MS}>
      Attempt {attempt} failed.
    </ErrorAlert>
  );
  const { container, render } = mount(alert(0));
  const halfDelay = AFTER_FOCUS_MOVE_DELAY_MS / 2;
  await act(async () => { await vi.advanceTimersByTimeAsync(halfDelay); });
  render(alert(1));
  expect(container.querySelector('[role="alert"]')).toBeNull();
  await act(async () => { await vi.advanceTimersByTimeAsync(halfDelay); });
  expect(container.querySelector('[role="alert"]')?.textContent).toBe("Could not readAttempt 1 failed.");
  render(alert(2));
  expect(container.querySelector('[role="alert"]')?.textContent).toBe("Could not readAttempt 2 failed.");
});

it("keeps the structured diagnostics of a failure behind the Alert's Details, and opens no error alert dialog for it", () => {
  const error = new CodedError("Environment unavailable", "shell_environment_timeout", { shell: "/bin/zsh", command: "env -0", timeout: "10s" });
  const { container } = mount(<FailureAlert title="Could not read the file" announce={false} message={error} />);
  const alert = container.querySelector(partSelector.alert);
  expect(alert?.querySelector(partSelector.alertTitle)?.textContent).toBe("Could not read the file");
  expect(alert?.querySelector(partSelector.alertDescription)?.querySelector("p,div,pre,ul")).toBeNull();
  expect(alert?.querySelector(partSelector.alertDescription)?.textContent).toBeTruthy();
  // The sentence of what happened is all that is in the Alert until Details is opened.
  expect(alert?.querySelector("code")).toBeNull();
  const dialog = openDetails(alert!);
  expect(dialog.querySelector("code")?.textContent).toBe("/bin/zsh -l -i -c 'env -0'");
  expect(dialog.textContent).toContain("10s");
  expect(container.querySelector(`${partSelector.alertDescription} [role="dialog"]`)).toBeNull();
  expect(errorAlerts.getSnapshot()).toEqual([]);
});

it("ends with the recovery action and a Details button that opens the rest, outside the announced description", () => {
  const { container } = mount(
    <ErrorAlert title="Could not load" announce details={<p>Free some disk space.</p>} actions={<button type="button">Try again</button>}>
      Disk full.
    </ErrorAlert>,
  );
  const root = container.querySelector(partSelector.alert)!;
  const content = root.querySelector(partSelector.alertContent)!;
  expect(content.querySelector(partSelector.alertDescription)?.textContent).toBe("Disk full.");
  expect(content.querySelector("button")).toBeNull();
  // The buttons are where HeroUI's own Alert puts its action: after the content, in the Alert's row.
  expect([...root.children].map((child) => (child.matches(partSelector.alertIndicator) ? "indicator" : child.matches(partSelector.alertContent) ? "content" : child.tagName))).toEqual(["indicator", "content", "DIV"]);
  expect([...root.lastElementChild!.querySelectorAll("button")].map((button) => button.textContent)).toEqual(["Details", "Try again"]);
  expect(root.textContent).not.toContain("Free some disk space.");
  expect(container.querySelector('[role="alert"]')?.textContent).toBe("Could not loadDisk full.");
  const dialog = openDetails(root);
  expect(dialog.textContent).toBe("Free some disk space.");
  expect(dialog.closest(".control-fills")).not.toBeNull();
  expect(container.querySelector('[role="alert"]')?.textContent).toBe("Could not loadDisk full.");
});

it("gives focus back to the Details button when Escape closes the popover", () => {
  const { container } = mount(<ErrorAlert title="Could not load" details={<p>Free some disk space.</p>}>Disk full.</ErrorAlert>);
  const button = detailsButton(container)!;
  act(() => button.focus());
  const dialog = openDetails(container);
  act(() => void dialog.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })));
  expect(document.querySelector('[role="dialog"]')).toBeNull();
  expect(document.activeElement).toBe(button);
});

it("has no Details button when there is nothing more to say", () => {
  const { container } = mount(
    <>
      <ErrorAlert title="Could not load" actions={<button type="button">Try again</button>}>Disk full.</ErrorAlert>
      <FailureAlert announce={false} title="Could not read" message="Permission denied" onRetry={() => {}} />
    </>,
  );
  expect(detailsButton(container)).toBeUndefined();
  expect(container.querySelectorAll("button")).toHaveLength(2);
  const coded = new CodedError("raw", "git_failed", { detail: "fatal: not a git repository" });
  const { container: other } = mount(<FailureAlert announce={false} title="Could not read" message={coded} />);
  expect(openDetails(other).textContent).toContain("fatal: not a git repository");
});

it("names the wrapper by id for a field it describes", () => {
  const { container } = mount(<ErrorAlert id="models-alert" title="No models">No list.</ErrorAlert>);
  expect(container.querySelector("#models-alert")?.querySelector(partSelector.alert)).not.toBeNull();
});

it("draws a danger Alert's recovery action solid and its Details soft, in the danger variants", () => {
  // A failure the application has no words for keeps its raw text behind Details.
  const { container } = mount(<FailureAlert announce={false} title="Could not read" message={new CodedError("Permission denied", "unexpected_error", {})} onRetry={() => {}} />);
  const buttons = [...container.querySelectorAll("button")];
  expect(buttons.map((button) => button.textContent)).toEqual(["Details", "Try again"]);
  const [details, retry] = buttons;
  expect(retry.className).toContain("button--danger");
  expect(retry.className).not.toContain("button--danger-soft");
  expect(details.className).toContain("button--danger-soft");
});

it("draws a warning Alert's buttons from the warning tokens, solid for the action and soft for Details", () => {
  const { container } = mount(<ErrorAlert status="warning" title="Taking long" actions={<AlertButton kind="action">Try again</AlertButton>} details={<p>More</p>}>The disk is busy.</ErrorAlert>);
  // Details first, the recovery action at the trailing edge.
  const [details, retry] = [...container.querySelectorAll("button")];
  expect(retry.className).toContain("alert-button--warning");
  expect(retry.className).not.toContain("alert-button--warning-soft");
  expect(details.textContent).toBe("Details");
  expect(details.className).toContain("alert-button--warning-soft");
});

it("shows the remedy under the description, outside the announcement, and gives an error with no raw text no Details", () => {
  const { container } = mount(<ErrorAlert title="Could not save" announce remedy="Free some disk space.">Nothing was written.</ErrorAlert>);
  expect(container.querySelector("[role=alert]")?.textContent).toBe("Could not saveNothing was written.");
  expect([...container.querySelectorAll(partSelector.alertDescription)].map((node) => node.textContent)).toEqual(["Nothing was written.", "Free some disk space."]);
  expect(detailsButton(container)).toBeUndefined();
});

it("puts the raw message of an error with no catalog message behind Details and says the generic sentence", () => {
  const { container } = mount(<FailureAlert announce={false} title="Could not read" message={new CodedError("database is locked", "internal_error", {})} />);
  const alert = container.querySelector(partSelector.alert)!;
  expect(alert.querySelector(partSelector.alertDescription)?.textContent).toBe("Something unexpected went wrong.");
  expect(alert.textContent).not.toContain("database is locked");
  expect(openDetails(container).textContent).toBe("database is locked");
});

it("leaves the Alert's tone behind in the Details popover, where a chip takes its own colour", () => {
  const { container } = mount(
    <ErrorAlert status="warning" title="Taking long" details={<InlineReference>skills/</InlineReference>}>
      Still reading <InlineReference>plugins/</InlineReference>
    </ErrorAlert>,
  );
  expect(container.querySelector("[data-inline-reference]")?.getAttribute("data-color")).toBe("warning");
  expect(openDetails(container).querySelector("[data-inline-reference]")?.getAttribute("data-color")).toBe("default");
});
