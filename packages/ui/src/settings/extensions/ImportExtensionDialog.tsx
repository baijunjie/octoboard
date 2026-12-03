import React, { useState } from "react";
import { ChevronDown, FileArchive, Folder } from "lucide-react";

import { raiseError } from "../../components/alerts/raiseError";
import { Dialog } from "../../components/dialog/Dialog";
import { pickerStart, useDirectoryBrowse } from "../../components/dialog/DirectoryPicker";
import { useDialogAction, useSubmitValidation } from "../../components/dialog/dialogHooks";
import { TextInput } from "../../components/form/TextInput";
import { fieldHasText } from "../../components/form/useTrimmedField";
import { useHostPaths } from "../../components/hooks/useHostPaths";
import { MenuItems } from "../../components/menus/MenuItems";
import type { ActionMenuEntry } from "../../components/menus/menuEntries";
import { InlineReference } from "../../i18n/InlineReference";
import { Message, useT } from "../../i18n/react";
import type { ArchivePickerCapability } from "../../platform";
import { useOptionalPlatform } from "../../platform/react";
import { buttonClassName, FIELD_CONTROL_CLASS, Menu, MenuPopover, MenuTrigger } from "../../primitives";
import type { ExtensionPackage } from "../../protocol";
import { useDaemon } from "../../store";

/** Imports a skill or plugin package from a folder or a zip archive on the daemon's host. In the local daemon's window
 * of the desktop application, Browse is a menu offering the system's folder dialog or its open dialog for a zip
 * archive; elsewhere (a browser, the window of a daemon on another machine) Browse picks a folder, the daemon's
 * directory listing having no files, and an archive's path is typed. The daemon tells a skill from a plugin by what the
 * package holds. A refusal (no package there, a manifest that cannot be read, a name the library already holds) is the
 * error alert over the dialog, which keeps the path. `onImported` is given the new package once the daemon has it. */
export function ImportExtensionDialog({ onImported, onClose }: { onImported: (pkg: ExtensionPackage) => void; onClose: () => void }): React.ReactElement {
  const t = useT();
  const daemon = useDaemon();
  const platform = useOptionalPlatform();
  const archivePicker = platform?.kind === "tauri" && daemon.isLocal ? platform.archivePicker : undefined;
  const [path, setPath] = useState("");
  const { busy, run } = useDialogAction(undefined, t("settings.extensions.import.failedTitle"));
  const { shown, attempt } = useSubmitValidation();
  const browse = useDirectoryBrowse(path, setPath);
  const pathError = fieldHasText(path) ? undefined : t("settings.extensions.import.pathRequired");

  const submit = () => {
    if (!attempt(pathError)) return;
    void run(async () => {
      const reply = await daemon.request({ type: "import_extension", path });
      onImported(reply.extension);
    });
  };

  return (
    <>
      <Dialog title={t("settings.extensions.import.title")} onClose={onClose} submitLabel={t("settings.extensions.import.submit")} busy={busy} onSubmit={submit}>
        <TextInput
          label={t("settings.extensions.import.pathLabel")}
          value={path}
          onChange={setPath}
          placeholder={t("settings.extensions.import.pathPlaceholder")}
          description={(
            <Message
              id={archivePicker ? "settings.extensions.import.pathDescription.picker" : "settings.extensions.import.pathDescription"}
              params={{
                skillManifest: <InlineReference monospace>SKILL.md</InlineReference>,
                pluginManifest: <InlineReference monospace>plugin.json</InlineReference>,
                browse: <InlineReference>{t("common.browse")}</InlineReference>,
              }}
            />
          )}
          errorMessage={shown(pathError)}
          dir="ltr"
          trailing={archivePicker ? <BrowseMenu path={path} archivePicker={archivePicker} picking={browse.picking} onFolder={browse.open} onPick={setPath} /> : browse.browseButton()}
          autoFocus
        />
      </Dialog>
      {browse.picker}
    </>
  );
}

/** Browse as a menu: a folder through the system's folder dialog (`onFolder`), or a zip archive through its open
 * dialog, which starts where `path` points and fills the field through `onPick`. While a dialog is out (`picking`, or an
 * archive being chosen) the trigger is pending as the Browse button is: a spinner over its word, `aria-busy`, no menu
 * opens, and it stays focusable. */
function BrowseMenu({ path, archivePicker, picking, onFolder, onPick }: { path: string; archivePicker: ArchivePickerCapability; picking: boolean; onFolder: () => void; onPick: (path: string) => void }): React.ReactElement {
  const t = useT();
  const { style } = useHostPaths();
  const [open, setOpen] = useState(false);
  const [choosing, setChoosing] = useState(false);
  const pending = picking || choosing;
  const chooseArchive = () => {
    if (choosing) return;
    setChoosing(true);
    archivePicker
      .pick({ title: t("settings.extensions.import.chooseArchive"), filterName: t("settings.extensions.import.archiveFilter"), initialPath: pickerStart(path, style) })
      .then(
        (picked) => picked !== undefined && onPick(picked),
        (error: unknown) => raiseError(error, { title: t("settings.extensions.import.archivePickerFailedTitle") }),
      )
      .finally(() => setChoosing(false));
  };
  const entries: ActionMenuEntry[] = [
    { label: t("settings.extensions.import.browseFolder"), icon: Folder, onClick: onFolder },
    { label: t("settings.extensions.import.browseArchive"), icon: FileArchive, onClick: chooseArchive },
  ];
  return (
    <Menu open={open} onOpenChange={(next) => setOpen(next && !pending)}>
      {/* A hand-styled `MenuTrigger`: the layer has no component for a menu button that carries a word, `ActionMenu`'s
          trigger being the icon button of a row, and the field's `Browse` button (`FIELD_CONTROL_CLASS`) is a plain button. */}
      <MenuTrigger pending={pending} className={`${buttonClassName({ variant: "secondary" })} ${FIELD_CONTROL_CLASS} gap-1`}>
        {t("common.browse")}
        <ChevronDown className="size-4" />
      </MenuTrigger>
      <MenuPopover className="min-w-40">
        <MenuItems entries={entries} />
      </MenuPopover>
    </Menu>
  );
}
