import { FileUp } from "lucide-react";
import React, { useRef, useState } from "react";

import { raiseError } from "../../components/alerts/raiseError";
import { Dialog } from "../../components/dialog/Dialog";
import { useDialogAction } from "../../components/dialog/dialogHooks";
import { TextAreaInput } from "../../components/form/TextAreaInput";
import { BadgeRow } from "../../components/status/BadgeRow";
import { StatusBadge } from "../../components/status/StatusBadge";
import { CodedError } from "../../errors/codedError";
import type { Translate } from "../../i18n/catalog";
import { InlineReference } from "../../i18n/InlineReference";
import { Message, useT } from "../../i18n/react";
import type { McpJsonSkip, McpJsonSkipReason, ParsedMcpServer } from "../../protocol";
import { Button, Checkbox } from "../../primitives";
import { useDaemon } from "../../store";
import { knownValues } from "../../values/knownValue";
import { serverInputOf } from "./connectorDraft";
import { connectorTarget, isKnownServer } from "./connectorWords";

const isSkipReason = knownValues<McpJsonSkipReason>({ name_taken: true, name_invalid: true, no_command_or_url: true, unsupported_transport: true, invalid_field: true });

/** The MCP JSON shown as the field's example. */
const MCP_JSON_EXAMPLE = '{\n  "mcpServers": {\n    "github": { "command": "npx", "args": ["-y", "@modelcontextprotocol/server-github"] }\n  }\n}';

/** Whether a parsed server can be created: it has a definition of a type this build knows, and the daemon gave no reason to
 * skip it. A server of a type a newer daemon knows is shown skipped, never created. */
function creatable(parsed: ParsedMcpServer): boolean {
  return parsed.server !== undefined && isKnownServer(parsed.server) && parsed.skip === undefined;
}

/** Why a server would be skipped, in plain text for its checkbox's reason; a reason this build does not know reads as a
 * form a launch cannot give. */
function skipWords(t: Translate, skip: McpJsonSkip | undefined): string {
  if (skip?.reason === "invalid_field" && skip.field) return t("settings.extensions.mcpJson.skip.fieldNamed", { field: skip.field });
  const reason = skip && isSkipReason(skip.reason) ? skip.reason : "unsupported_transport";
  return t(`settings.extensions.mcpJson.skip.${reason}`);
}

/** Creates `picked` one after another, stopping at the first refusal. Kept apart from the component, whose compiled
 * code cannot hold a conditional inside a try/catch. */
async function createInOrder(request: ReturnType<typeof useDaemon>["request"], picked: readonly ParsedMcpServer[]): Promise<{ created: number; failure?: { error: unknown } }> {
  let created = 0;
  try {
    for (const parsed of picked) {
      const server = serverInputOf(parsed.server!);
      const detect = server.type === "remote" && server.transport === "streamable_http" && !server.oauth;
      await request({ type: "create_connector", name: parsed.name, server, ...(detect && { detect_oauth: true }) });
      created += 1;
    }
  } catch (error: unknown) {
    return { created, failure: { error } };
  }
  return { created };
}

/**
 * Creates connectors from MCP JSON, in two steps. First the JSON: pasted, or read from a file chosen on this computer
 * into the same field; it holds `mcpServers`, or the map of servers itself. Read asks the daemon what it holds without
 * storing anything; text that is no MCP JSON, or holds no servers, says so under the field. Then every server it holds, each with a
 * checkbox (on for every server that can be created) and what it reaches; one that would be skipped, its name already
 * a connector's or an earlier server's, or a name or form a launch cannot give, is marked Skipped with its checkbox
 * unavailable, saying why. Create creates the chosen ones one after another; a refusal stops there as the error alert,
 * and the list is read again, so what was created reads as taken. Back returns to the JSON, kept. `onCreated` is given
 * how many were created once every chosen one is.
 */
export function ImportMcpJsonDialog({ onCreated, onClose }: { onCreated: (count: number) => void; onClose: () => void }): React.ReactElement {
  const t = useT();
  const { request } = useDaemon();
  const [text, setText] = useState("");
  const [servers, setServers] = useState<ParsedMcpServer[]>();
  const [chosen, setChosen] = useState<ReadonlySet<string>>(new Set());
  const [textError, setTextError] = useState<React.ReactNode>();
  const { busy, run } = useDialogAction(undefined, t(servers ? "settings.extensions.mcpJson.createFailedTitle" : "settings.extensions.mcpJson.readFailedTitle"));
  const fileInput = useRef<HTMLInputElement>(null);

  const show = (parsed: ParsedMcpServer[]) => {
    if (parsed.length === 0) {
      setTextError(t("settings.extensions.mcpJson.none"));
      return;
    }
    setServers(parsed);
    setChosen(new Set(parsed.filter(creatable).map((server) => server.name)));
  };
  const parse = async () => {
    const reply = await request({ type: "parse_mcp_json", text }).catch((error: unknown) => {
      if (!(error instanceof CodedError) || error.code !== "mcp_json_invalid") throw error;
      setTextError(<Message id="settings.extensions.mcpJson.invalid" params={{ field: <InlineReference monospace>mcpServers</InlineReference> }} />);
      return undefined;
    });
    if (reply) show(reply.servers);
  };
  const read = () => {
    if (text.trim() === "") {
      setTextError(t("settings.extensions.mcpJson.textRequired"));
      return;
    }
    setTextError(undefined);
    void run(parse);
  };
  const create = () => {
    const picked = (servers ?? []).filter((server) => creatable(server) && chosen.has(server.name));
    void run(async () => {
      const { created, failure } = await createInOrder(request, picked);
      if (failure) {
        // What was created is now taken: read the list again, so it says so.
        if (created > 0) await parse().catch(() => undefined);
        throw failure.error;
      }
      onCreated(created);
    });
  };
  const pickFile = (file: File) => {
    file.text().then(
      (read) => {
        setText(read);
        setTextError(undefined);
      },
      (error: unknown) => raiseError(error, { title: t("settings.extensions.mcpJson.fileFailedTitle") }),
    );
  };

  const count = (servers ?? []).filter((server) => creatable(server) && chosen.has(server.name)).length;
  return (
    <Dialog
      title={t("settings.extensions.mcpJson.title")}
      onClose={onClose}
      size="lg"
      busy={busy}
      onSubmit={servers ? create : read}
      footer={
        <>
          {/* The same keys in both steps keep each button mounted, so the one pressed keeps focus as the step changes. */}
          {servers
            ? <Button key="secondary" type="button" variant="secondary" onPress={() => setServers(undefined)}>{t("settings.extensions.mcpJson.back")}</Button>
            : <Button key="secondary" type="button" variant="secondary" onPress={onClose}>{t("common.cancel")}</Button>}
          <Button key="primary" type="submit" pending={busy} disabled={servers !== undefined && count === 0}>
            {servers ? t("settings.extensions.mcpJson.create", { count }) : t("settings.extensions.mcpJson.read")}
          </Button>
        </>
      }
    >
      {servers === undefined ? (
        <div className="flex flex-col gap-3">
          <TextAreaInput
            label={t("settings.extensions.mcpJson.textLabel")}
            value={text}
            onChange={(value) => {
              setText(value);
              setTextError(undefined);
            }}
            placeholder={t("common.example", { example: MCP_JSON_EXAMPLE })}
            description={t("settings.extensions.mcpJson.textDescription")}
            errorMessage={textError}
            rows={10}
            code
          />
          <div>
            <Button size="sm" variant="secondary" onPress={() => fileInput.current?.click()}>
              <FileUp className="size-4" />
              {t("settings.extensions.mcpJson.chooseFile")}
            </Button>
            <input
              ref={fileInput}
              type="file"
              accept=".json,application/json"
              hidden
              onChange={(event) => {
                const file = event.target.files?.[0];
                if (file) pickFile(file);
                // Cleared so choosing the same file again still counts as a change.
                event.target.value = "";
              }}
            />
          </div>
        </div>
      ) : (
        <ParsedServers servers={servers} chosen={chosen} onChosen={setChosen} />
      )}
    </Dialog>
  );
}

/** Every server the JSON holds, a checkbox each; one that would be skipped is marked so, its checkbox unavailable with
 * the reason. */
function ParsedServers({ servers, chosen, onChosen }: { servers: ParsedMcpServer[]; chosen: ReadonlySet<string>; onChosen: (chosen: ReadonlySet<string>) => void }): React.ReactElement {
  const t = useT();
  const skipped = servers.filter((server) => !creatable(server)).length;
  return (
    <div className="flex flex-col gap-3">
      <p className="text-sm">{t("settings.extensions.mcpJson.intro", { count: servers.length })}</p>
      {skipped > 0 && <p className="text-sm text-app-muted">{t("settings.extensions.mcpJson.skippedNote", { count: skipped })}</p>}
      <div role="list" aria-label={t("settings.extensions.mcpJson.list")} className="flex flex-col">
        {servers.map((server, index) => {
          const usable = creatable(server);
          return (
            <div key={`${index}:${server.name}`} role="listitem" className="hairline-b py-2.5 [&:last-child]:border-b-0">
              <Checkbox
                variant="secondary"
                selected={usable && chosen.has(server.name)}
                unavailable={usable ? undefined : skipWords(t, server.skip)}
                description={server.server && isKnownServer(server.server) && <span dir="ltr" className="wrap-anywhere">{connectorTarget(server.server)}</span>}
                onSelectedChange={(selected) => {
                  const next = new Set(chosen);
                  if (selected) next.add(server.name);
                  else next.delete(server.name);
                  onChosen(next);
                }}
              >
                <BadgeRow below={4} followed={!!server.server && isKnownServer(server.server)}>
                  <span dir="auto" className="wrap-anywhere">{server.name}</span>
                  {server.server && isKnownServer(server.server) && <StatusBadge>{t(server.server.type === "local" ? "settings.extensions.connector.badge.local" : "settings.extensions.connector.badge.remote")}</StatusBadge>}
                  {!usable && <StatusBadge variant="soft" color="warning">{t("settings.extensions.mcpJson.skipped")}</StatusBadge>}
                </BadgeRow>
              </Checkbox>
            </div>
          );
        })}
      </div>
    </div>
  );
}
