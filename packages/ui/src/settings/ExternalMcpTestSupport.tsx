import { act } from "react";
import { vi } from "vitest";

import { accessibleName } from "../components/dialog/dialogTestSupport";
import { MACOS_MACHINE } from "../fixtures/builders";
import { LanguageProvider } from "../i18n/react";
import type { McpInternetStatus } from "../protocol";
import type { ReplyOf, RequestHandler } from "../requests";
import { withoutIsolates } from "../test/dom";
import { MAC_HOST } from "../test/hosts";
import { mountHost } from "../test/mountHost";
import { testDaemon } from "../test/testDaemon";
import { ExternalMcpPanel } from "./ExternalMcpPanel";

export const SECURE = {
  relay: "wss://relay.example.test",
  address: "https://b4e8b32dd6af4010a83dbf68b37cd631.mcp.example.test/mcp",
  audience: "def67232a5ec9f452e8a9f92fec8a974609d3f56b801e832e913e3ec8cc1b90f",
};

export function relayStatus(fields: Partial<McpInternetStatus> = {}): McpInternetStatus {
  return { enabled: true, state: "online", tokens: [], ...SECURE, ...fields };
}

export function status(parts: Partial<ReplyOf<"get_external_mcp">> = {}): ReplyOf<"get_external_mcp"> {
  return { type: "external_mcp_status", id: null, enabled: false, address: null, tokens: [], ...parts };
}

export async function mount(answer: RequestHandler) {
  const request = vi.fn(answer);
  const writeText = vi.fn(async (_text: string) => {});
  const daemon = testDaemon({
    state: { connectionState: "open", snapshotEpoch: 1, host: { ...MACOS_MACHINE.host, external_mcp: true } },
    request,
  });
  let panel!: HTMLElement;
  await act(async () => {
    panel = mountHost(<LanguageProvider><ExternalMcpPanel /></LanguageProvider>, {
      daemon,
      platform: { kind: "tauri", host: MAC_HOST, clipboard: { writeText } },
    });
  });
  return { panel, request, writeText, daemon };
}

export function buttonsNamed(root: ParentNode, name: string): HTMLButtonElement[] {
  return Array.from(root.querySelectorAll("button")).filter((candidate) =>
    withoutIsolates(candidate.hasAttribute("aria-labelledby")
      ? accessibleName(candidate)
      : candidate.getAttribute("aria-label") ?? candidate.textContent?.trim() ?? "") === name,
  );
}
export function findButton(root: ParentNode, name: string): HTMLButtonElement | undefined {
  return buttonsNamed(root, name)[0];
}

export function button(root: ParentNode, name: string): HTMLButtonElement {
  const found = findButton(root, name);
  if (!found) throw new Error(`Expected a button named "${name}"`);
  return found;
}

export function modal(role: "dialog" | "alertdialog"): HTMLElement {
  const dialog = [...document.querySelectorAll<HTMLElement>('[role="dialog"], [role="alertdialog"]')].at(-1);
  if (dialog?.getAttribute("role") !== role) throw new Error(`Expected a ${role}`);
  return dialog;
}
