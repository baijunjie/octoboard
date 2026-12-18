// Shared by the tests of the page's components: a page rendered the way the panel renders it, and the queries over it.
import { act } from "react";

import type { PlatformAdapter } from "../../platform";
import type { PageContent, SubmittedValue } from "../../protocol";
import type { Daemon } from "../../store";
import { BROWSER_HOST } from "../../test/hosts";
import { mountHost } from "../../test/mountHost";

import { PageView } from "./PageView";

export interface PageOptions {
  submission?: Record<string, SubmittedValue> | null;
  platform?: PlatformAdapter;
  daemon?: Daemon;
}

/** Renders `content` as a page, with the settled first render done; `rerender` shows it with another submission. */
export async function renderPage(content: PageContent, { submission = null, platform, daemon }: PageOptions = {}) {
  const view = (next: Pick<PageOptions, "submission"> = {}) => <PageView content={content} submission={next.submission ?? submission} />;
  const host = mountHost(view(), { platform, daemon });
  await act(async () => {});
  return { host, rerender: (next: Pick<PageOptions, "submission">) => act(() => host.render(view(next))) };
}

/** The platform of a browser whose clipboard is `clipboard`. */
export function browserWith(clipboard: PlatformAdapter["clipboard"]): PlatformAdapter {
  return { kind: "browser", host: BROWSER_HOST, clipboard };
}
