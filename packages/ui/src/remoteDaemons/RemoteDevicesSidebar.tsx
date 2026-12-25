import { AppWindow, Plug, Plus, Server, ServerCrash, ServerOff, ServerPlus, Trash2 } from "lucide-react";
import React, { useRef } from "react";

import { RowControls, RowIconGroup, RowIconSlot } from "../components/controls/RowControls";
import { ActionMenu } from "../components/menus/ActionMenu";
import { useListMotion } from "../components/motion/useListMotion";
import { EmptyPanel } from "../components/panel/EmptyPanel";
import { PANE_HEADER_FRAME_CLASS } from "../components/panel/paneHeaderFrame";
import { RowIconButton } from "../components/rows/RowIconButton";
import { RowLabel, TreeRow } from "../components/rows/TreeRow";
import { FadedScroller } from "../components/scroll/scrollFade";
import { StatusSlot } from "../components/status/statusGlyphs";
import type { PlainMessageKey } from "../i18n/catalog";
import { isolate } from "../i18n/isolate";
import { useT } from "../i18n/react";
import type { RemoteDaemonEntry } from "../platform";
import { CONNECTION_STATE_WORDS, connectionState, type ConnectionState } from "./connectionState";
import { useRemoteDevices } from "./RemoteDevices";
import { Spinner, Tooltip } from "../primitives";

/** The sidebar's content while the Remote devices page shows: a header with the page's title and Add remote daemon, and
 * below it the saved devices in the order they were saved, one row each: a server glyph that shows the device's
 * connection state, with the state's words in a tooltip, the name, for a connection held for the browser a grey browser
 * window at the row's end, and the row's menu (Connect or Open, Remove), also on a right-click. The controls are laid
 * out as a session row's: the mark sits at the row's end while the menu is hidden, and the menu slides in beside it.
 * The selected row is marked as the current item. With none saved, one compact empty row stands in the list's place,
 * whose press starts Add remote daemon. The menu's Connect and Open are unavailable while another device is being
 * connected, as the page's button is. */
export function RemoteDevicesSidebar(): React.ReactElement {
  const t = useT();
  const { entries, entriesRead, statuses, leftBehind, selectedId, select, startAdd, connecting, connect, askRemove } = useRemoteDevices();
  const listRef = useListMotion<HTMLDivElement>();
  return (
    <>
      <div className={`${PANE_HEADER_FRAME_CLASS} gap-2 px-(--pane-inset)`}>
        <h2 className="min-w-0 flex-1 text-base font-semibold">
          <RowLabel title={t("remoteDevices.label")} className="block">{t("remoteDevices.label")}</RowLabel>
        </h2>
        <RowIconGroup>
          <RowIconButton icon={Plus} label={t("remoteDaemons.add")} onPress={startAdd} />
        </RowIconGroup>
      </div>
      <FadedScroller className="min-h-0 flex-1 px-(--row-fill-inset) pt-2 pb-2">
        {entriesRead && entries.length === 0 && (
          // One compact row in the list's place, whose press starts what fills it.
          <EmptyPanel compact icon={ServerPlus} message={t("remoteDaemons.empty")} action={{ label: t("remoteDaemons.add"), onPress: startAdd }} />
        )}
        {entriesRead && entries.length > 0 && (
          <div ref={listRef} className="relative flex flex-col gap-0.5">
            {entries.map((entry) => {
              const status = statuses.find((one) => one.id === entry.id);
              return (
                <div key={entry.id} data-list-motion={entry.id}>
                  <DeviceRow
                    entry={entry}
                    state={status && connectionState(status)}
                    leftBehind={leftBehind(entry)}
                    selected={entry.id === selectedId}
                    connectingNow={connecting === entry.id}
                    connectable={connecting === undefined || connecting === entry.id}
                    onSelect={select}
                    onConnect={connect}
                    onRemove={askRemove}
                  />
                </div>
              );
            })}
          </div>
        )}
      </FadedScroller>
    </>
  );
}

function DeviceRow({ entry, state, leftBehind, connectingNow, selected, connectable, onSelect, onConnect, onRemove }: {
  entry: RemoteDaemonEntry;
  state: ConnectionState | undefined;
  /** A launch left it unconnected for a version mismatch. */
  leftBehind: boolean;
  /** This device is the one being connected. */
  connectingNow: boolean;
  selected: boolean;
  /** No other device is being connected. */
  connectable: boolean;
  onSelect: (id: string) => void;
  onConnect: (entry: RemoteDaemonEntry) => void;
  onRemove: (entry: RemoteDaemonEntry) => void;
}): React.ReactElement {
  const t = useT();
  const rowRef = useRef<HTMLDivElement>(null);
  const name = isolate(entry.name);
  const glyph: RowGlyph = state ?? (connectingNow ? "connecting" : leftBehind ? "version_mismatch" : "not_connected");
  const statusLabel = t(ROW_GLYPH_WORDS[glyph]);
  return (
    <TreeRow
      ref={rowRef}
      ariaLabel={t("session.status.named", { name, status: statusLabel })}
      selected={selected}
      onActivate={() => onSelect(entry.id)}
    >
      <RowIconSlot placement="leading"><ConnectionStatusIcon glyph={glyph} label={statusLabel} /></RowIconSlot>
      <RowLabel title={entry.name} className="min-w-0 flex-1">{entry.name}</RowLabel>
      <RowControls
        fixed={state === "browser" ? <RowIconSlot><BrowserMark label={t(CONNECTION_STATE_WORDS.browser)} /></RowIconSlot> : undefined}
      >
        <ActionMenu
          label={t("remoteDaemons.actionsLabel", { name })}
          items={[
            { label: t(state ? "remoteDaemons.open" : "remoteDaemons.connect"), icon: Plug, disabled: !connectable, onClick: () => onConnect(entry) },
            "separator",
            { label: t("common.remove"), icon: Trash2, onClick: () => onRemove(entry), destructive: true },
          ]}
          contextTargetRef={rowRef}
        />
      </RowControls>
    </TreeRow>
  );
}

/** What a row's glyph shows: a held connection's state, else the device being connected, a launch having left it
 * unconnected for a version mismatch, or nothing holding it. */
type RowGlyph = ConnectionState | "connecting" | "version_mismatch" | "not_connected";

const ROW_GLYPH_WORDS = {
  ...CONNECTION_STATE_WORDS,
  connecting: "remoteDaemons.state.connecting",
  version_mismatch: "remoteDaemons.state.versionMismatch",
  not_connected: "remoteDaemons.state.notConnected",
} as const satisfies Record<RowGlyph, PlainMessageKey>;

/** The row names the state itself and handles a tap on the glyph as a row press. Every state takes the same 16px box,
 * so the name never moves when it changes; a window and the browser look alike here, as both are connected, and
 * `BrowserMark` tells the browser apart. Not connected is the quiet grey of an ordinary row, not a warning. */
function ConnectionStatusIcon({ glyph, label }: { glyph: RowGlyph; label: string }): React.ReactElement {
  return (
    <Tooltip trigger="mark" content={label} className="inline-flex shrink-0" touchPopover={false}>
      <StatusSlot aria-hidden="true">
        {glyph === "reconnecting" || glyph === "connecting"
          ? <Spinner size="sm" />
          : glyph === "version_mismatch"
            ? <ServerCrash className="size-4 text-warning-soft-foreground" />
            : glyph === "not_connected"
              ? <ServerOff className="size-4 text-app-muted" />
              : <Server className="size-4 text-success-soft-foreground" />}
      </StatusSlot>
    </Tooltip>
  );
}

/** Marks a connection held for the browser, a kind of being connected, so it is grey rather than a state's colour. The
 * row's name already includes the state, so the mark is hidden from assistive technology and only shows its words in a
 * tooltip. */
function BrowserMark({ label }: { label: string }): React.ReactElement {
  return (
    <Tooltip trigger="mark" content={label} className="inline-flex shrink-0" touchPopover={false}>
      <StatusSlot aria-hidden="true"><AppWindow className="size-4 text-app-muted" /></StatusSlot>
    </Tooltip>
  );
}
