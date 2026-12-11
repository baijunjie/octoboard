import { Folder } from "lucide-react";
import React, { useState } from "react";

import { Dialog } from "../../components/dialog/Dialog";
import { useDirectoryBrowse } from "../../components/dialog/DirectoryPicker";
import { useDialogAction, useSubmitValidation } from "../../components/dialog/dialogHooks";
import { FieldActions } from "../../components/form/FieldActions";
import { OptionSelect } from "../../components/form/OptionSelect";
import { TextInput } from "../../components/form/TextInput";
import { fieldHasText } from "../../components/form/useTrimmedField";
import { providerLabel } from "../../agents/providers";
import { InlineReference } from "../../i18n/InlineReference";
import { Message, useT } from "../../i18n/react";
import type { Agent, ExtensionMarketplace } from "../../protocol";
import { useDaemon, useProviders } from "../../store";

/** The format choice: found from what the source holds, or the provider whose format it is. */
type FormatChoice = "detect" | Agent;

/** Adds a plugin marketplace: a git repository, a GitHub `owner/repo` included, or a folder on the daemon's host (the
 * small button under the field picks one), in the format of an agent that defines one, found from what it holds unless one is named. A refusal is
 * the error alert over the dialog, which keeps what was typed. `onAdded` is given the marketplace once it is added. `initialSource` is what the field starts with (a source another dialog found to be a marketplace). */
export function AddMarketplaceDialog({ initialSource = "", onAdded, onClose }: { initialSource?: string; onAdded: (marketplace: ExtensionMarketplace) => void; onClose: () => void }): React.ReactElement {
  const t = useT();
  const { request } = useDaemon();
  const providers = useProviders();
  const [source, setSource] = useState(initialSource);
  const [format, setFormat] = useState<FormatChoice>("detect");
  const { busy, run } = useDialogAction(undefined, t("settings.extensions.marketplace.add.failedTitle"));
  const { shown, attempt } = useSubmitValidation();
  const browse = useDirectoryBrowse(source, setSource);
  const sourceError = fieldHasText(source) ? undefined : t("settings.extensions.marketplace.add.sourceRequired");

  const submit = () => {
    if (!attempt(sourceError)) return;
    void run(async () => {
      const reply = await request({ type: "add_extension_marketplace", source, ...(format !== "detect" && { format }) });
      onAdded(reply.marketplace);
    });
  };

  return (
    <>
      <Dialog title={t("settings.extensions.marketplace.add.title")} onClose={onClose} submitLabel={t("settings.extensions.marketplace.add.submit")} busy={busy} onSubmit={submit}>
        <div className="flex flex-col gap-4">
          <div className="flex flex-col gap-2">
            <TextInput
              label={t("settings.extensions.marketplace.add.sourceLabel")}
              value={source}
              onChange={setSource}
              placeholder={t("settings.extensions.marketplace.add.sourcePlaceholder")}
              description={<Message id="settings.extensions.marketplace.add.sourceDescription" params={{ repoForm: <InlineReference monospace>owner/repo</InlineReference> }} />}
              errorMessage={shown(sourceError)}
              dir="ltr"
              autoFocus
            />
            <FieldActions actions={[{ key: "folder", icon: Folder, label: t("settings.extensions.import.chooseFolder"), pending: browse.picking, onPress: browse.open }]} />
          </div>
          <OptionSelect<FormatChoice>
            label={t("settings.extensions.marketplace.add.formatLabel")}
            value={format}
            onChange={setFormat}
            options={[
              { value: "detect", label: t("settings.extensions.marketplace.format.detect") },
              ...providers.filter((provider) => provider.marketplace_format === true).map((provider) => ({ value: provider.id, label: providerLabel(t, providers, provider.id) })),
            ]}
          />
        </div>
      </Dialog>
      {browse.picker}
    </>
  );
}
