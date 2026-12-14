import { FileArchive, Folder } from "lucide-react";
import React, { useRef, useState } from "react";

import { raiseError } from "../../components/alerts/raiseError";
import { Dialog } from "../../components/dialog/Dialog";
import { pickerStart, useDirectoryBrowse } from "../../components/dialog/DirectoryPicker";
import { useDialogAction, useFocusWhenShown, useSubmitValidation } from "../../components/dialog/dialogHooks";
import { FieldActions, type FieldAction } from "../../components/form/FieldActions";
import { SelectionSummary } from "../../components/form/SelectionSummary";
import { TextInput } from "../../components/form/TextInput";
import { fieldHasText } from "../../components/form/useTrimmedField";
import { useHostPaths } from "../../components/hooks/useHostPaths";
import { CodedError } from "../../errors/codedError";
import { StatusAnnouncer } from "../../components/announce/StatusAnnouncer";
import { ToneLine } from "../../components/text/ToneLine";
import { isolate } from "../../i18n/isolate";
import { InlineReference } from "../../i18n/InlineReference";
import { Message, useT } from "../../i18n/react";
import { ringForAutomaticFocus } from "../../input/lastInput";
import { useOptionalPlatform } from "../../platform/react";
import { useDaemonHostIsThisMachine } from "../../components/host/useDaemonHostIsThisMachine";
import { Button, Checkbox } from "../../primitives";
import type { ExtensionPackage, InspectedSkill } from "../../protocol";
import { useDaemon } from "../../store";

/** What the daemon found in a source that holds skills rather than one package. */
interface Listing {
  source: string;
  skills: InspectedSkill[];
  marketplace: boolean;
  /** The daemon's search stopped on its budget, so the skills are only those found. */
  truncated: boolean;
}

/** Where the dialog is: asking for the source, having found that `source` lists no skill (it is a plugin marketplace,
 * the search ran out of budget before finding any, or both), or listing the skills a source holds with those chosen. */
type Step =
  | { kind: "source" }
  | { kind: "none"; source: string; marketplace: boolean; truncated: boolean }
  | { kind: "skills"; listing: Listing; chosen: ReadonlySet<string> };

/**
 * Imports skills and plugins from one source, in up to two steps. The source is a GitHub repository (`owner/repo`), a
 * git URL, or a folder or zip archive on the daemon's host; the small buttons under the field choose a folder, and in
 * the local daemon's window of the desktop application a zip archive, through the system's dialogs. Import asks the
 * daemon what the source holds, which for a repository is a clone and can take seconds (the dialog is busy meanwhile):
 * a source that is one package (a plugin, or a skill at its top) is imported at once; one that holds several skills
 * lists them, each with a checkbox, none chosen to begin with, and Import imports the chosen ones, all or none; focus
 * moves to the list's Select all, and Back returns to the source field, kept. A source that is only a plugin
 * marketplace says so in a note under the field, hides the buttons that fill it (not when the search ran out of budget, the source then possibly holding more), and turns the primary button into
 * Add marketplace, which leaves for that dialog; editing the source takes the note away. A source that is also a
 * marketplace says so in a note above its skills, with a button for the same. A source whose search ran out of budget says so in a note, above the skills it did find or, when it found none, under the field and its buttons (after the marketplace note, when it is one too, where Add marketplace is the primary button and the note says only that it is one). A refusal (nothing recognised there, a
 * manifest that cannot be read, a name the library already holds) is the error alert over the dialog. `onImported` is
 * given the new packages once the daemon has them; `onAddMarketplace` leaves for the dialog that adds a marketplace,
 * given the source.
 */
export function ImportExtensionDialog({ onImported, onAddMarketplace, onClose }: { onImported: (packages: ExtensionPackage[]) => void; onAddMarketplace: (source: string) => void; onClose: () => void }): React.ReactElement {
  const t = useT();
  const daemon = useDaemon();
  const platform = useOptionalPlatform();
  const { style } = useHostPaths();
  const archivePicker = useDaemonHostIsThisMachine() ? platform?.archivePicker : undefined;
  const [source, setSource] = useState("");
  const [step, setStep] = useState<Step>({ kind: "source" });
  const [choosing, setChoosing] = useState(false);
  const toggleRef = useRef<HTMLButtonElement>(null);
  const { busy, run } = useDialogAction(undefined, t("settings.extensions.import.failedTitle"));
  const { shown, attempt } = useSubmitValidation();
  const browse = useDirectoryBrowse(source, setSource);
  const sourceError = fieldHasText(source) ? undefined : t("settings.extensions.import.pathRequired");
  // What was found of a source that lists no skill stands for that source; editing the source takes it away.
  const none = step.kind === "none" && step.source === source ? step : undefined;
  const marketplaceOnly = none?.marketplace === true;
  // The primary button is disabled as the list opens (nothing is chosen) and the dialog is busy until just after it, so
  // focus goes to the list's toggle once the dialog is no longer busy.
  // Once per listing: a refused import clears the busy state again, and focus must stay with the error alert then.
  const [landedOn, setLandedOn] = useState<Listing>();
  const listed = step.kind === "skills" ? step.listing : undefined;
  // Without scrolling: the body would scroll past the intro and notes while the dialog grows to the list's size, and the
  // toggle sits right under them.
  useFocusWhenShown(() => {
    setLandedOn(listed);
    ringForAutomaticFocus();
    return toggleRef.current;
  }, listed !== undefined && listed !== landedOn && !busy, listed, undefined, true);

  const inspect = () => {
    if (!attempt(sourceError)) return;
    void run(async () => {
      const found = await daemon.request({ type: "inspect_extension_source", source });
      if (found.package) {
        const reply = await daemon.request({ type: "import_extension", path: source });
        onImported([reply.extension]);
      } else if (found.skills.length > 0) {
        setStep({ kind: "skills", listing: { source, skills: found.skills, marketplace: found.marketplace, truncated: found.truncated === true }, chosen: new Set() });
      } else if (found.marketplace || found.truncated) {
        setStep({ kind: "none", source, marketplace: found.marketplace, truncated: found.truncated === true });
      } else {
        // A reply the daemon does not send (it refuses a source that holds nothing); worded as its refusal is.
        throw new CodedError(`${source} is not a skill or plugin`, "extension_not_recognised", { path: source });
      }
    });
  };
  const importChosen = (listing: Listing, chosen: ReadonlySet<string>) => {
    const skills = listing.skills.filter((skill) => chosen.has(skill.path)).map((skill) => skill.path);
    void run(async () => {
      const reply = await daemon.request({ type: "import_extension_skills", source: listing.source, skills });
      onImported(reply.extensions);
    });
  };
  const chooseArchive = () => {
    if (!archivePicker || choosing) return;
    setChoosing(true);
    archivePicker
      .pick({ title: t("settings.extensions.import.chooseArchive"), filterName: t("settings.extensions.import.archiveFilter"), initialPath: pickerStart(source, style) })
      .then(
        (picked) => picked !== undefined && setSource(picked),
        (error: unknown) => raiseError(error, { title: t("settings.extensions.import.archivePickerFailedTitle") }),
      )
      .finally(() => setChoosing(false));
  };

  const actions: FieldAction[] = [{ key: "folder", icon: Folder, label: t("settings.extensions.import.chooseFolder"), pending: browse.picking, onPress: browse.open }];
  if (archivePicker) actions.push({ key: "archive", icon: FileArchive, label: t("settings.extensions.import.chooseArchive"), pending: choosing, onPress: chooseArchive });

  // What each step says to the dialog: the size, what submitting does and the primary button's label, and what a
  // screen reader is told as the step shows (the dialog's title does not change, so no focus move onto it says it).
  let size: "md" | "lg" = "md";
  let onSubmit = inspect;
  let primary = t("settings.extensions.import.submit");
  let primaryDisabled = false;
  let announcement: string | undefined;
  const form = isolate("owner/repo/path");
  const sentenceSeparator = t("common.sentenceSeparator");
  if (step.kind === "skills") {
    const { listing, chosen } = step;
    size = "lg";
    onSubmit = () => importChosen(listing, chosen);
    primary = t("settings.extensions.import.submitSkills", { count: chosen.size });
    primaryDisabled = chosen.size === 0;
    announcement = [t("settings.extensions.import.skillsIntro", { count: listing.skills.length }), listing.truncated && t("settings.extensions.import.truncated", { form })].filter(Boolean).join(sentenceSeparator);
  } else if (none) {
    if (none.marketplace) {
      onSubmit = () => onAddMarketplace(source);
      primary = t("settings.extensions.marketplace.add.title");
    }
    announcement = [none.marketplace && t(marketplaceKey(none.truncated)), none.truncated && t("settings.extensions.import.truncatedNone", { form })].filter(Boolean).join(sentenceSeparator);
  }

  return (
    <>
      <Dialog
        title={t("settings.extensions.import.title")}
        onClose={onClose}
        size={size}
        busy={busy}
        onSubmit={onSubmit}
        footer={
          <>
            {/* The same keys in both steps keep each button mounted. */}
            {step.kind === "skills"
              ? <Button key="secondary" type="button" variant="secondary" onPress={() => setStep({ kind: "source" })}>{t("settings.extensions.import.back")}</Button>
              : <Button key="secondary" type="button" variant="secondary" onPress={onClose}>{t("common.cancel")}</Button>}
            <Button key="primary" type="submit" pending={busy} disabled={primaryDisabled}>{primary}</Button>
          </>
        }
      >
        {/* Mounted empty for every step and written once the list, or the notes under the source, show (the marketplace
            and truncation notes joined as sentences), with focus resting on the primary button (notes) or the list's
            toggle (skills, which takes focus once the dialog is idle). */}
        <StatusAnnouncer text={announcement} />
        {step.kind === "skills" ? (
          <SkillList
            listing={step.listing}
            chosen={step.chosen}
            toggleRef={toggleRef}
            onChosen={(chosen) => setStep({ ...step, chosen })}
            onAddMarketplace={() => onAddMarketplace(step.listing.source)}
          />
        ) : (
          <div className="flex flex-col gap-2">
            <TextInput
              label={t("settings.extensions.import.pathLabel")}
              value={source}
              onChange={setSource}
              placeholder={t("settings.extensions.import.pathPlaceholder")}
              description={(
                <Message
                  id="settings.extensions.import.pathDescription"
                  params={{
                    repoForm: <InlineReference monospace>owner/repo</InlineReference>,
                    skillManifest: <InlineReference monospace>SKILL.md</InlineReference>,
                    pluginManifest: <InlineReference monospace>plugin.json</InlineReference>,
                  }}
                />
              )}
              errorMessage={shown(sourceError)}
              ltrValue
              autoFocus
            />
            {!(marketplaceOnly && !none?.truncated) && <FieldActions actions={actions} />}
            {none?.marketplace && <ToneLine>{t(marketplaceKey(none.truncated))}</ToneLine>}
            {none?.truncated && <TruncatedNote id="settings.extensions.import.truncatedNone" />}
          </div>
        )}
      </Dialog>
      {browse.picker}
    </>
  );
}

/** What the note says of a source that is a plugin marketplace and lists no skill: that it holds nothing to import, or,
 * where the search ran out of budget, only that it is one (the part not searched may hold skills). */
function marketplaceKey(truncated: boolean): "settings.extensions.import.marketplaceOnly" | "settings.extensions.import.marketplaceOnlyTruncated" {
  return truncated ? "settings.extensions.import.marketplaceOnlyTruncated" : "settings.extensions.import.marketplaceOnly";
}

/** Says the source was too large to search fully, with how to narrow it: `id` is for the skills found so far, or for
 * none found. */
function TruncatedNote({ id = "settings.extensions.import.truncated" }: { id?: "settings.extensions.import.truncated" | "settings.extensions.import.truncatedNone" }): React.ReactElement {
  return (
    <ToneLine>
      <Message id={id} params={{ form: <InlineReference monospace>owner/repo/path</InlineReference> }} />
    </ToneLine>
  );
}

/** Says the source is also a plugin marketplace, with the button that leaves for adding it as one. */
function MarketplaceNote({ onAddMarketplace }: { onAddMarketplace: () => void }): React.ReactElement {
  const t = useT();
  return (
    <div className="flex flex-col items-start gap-2">
      <ToneLine>{t("settings.extensions.import.marketplaceAlso")}</ToneLine>
      <Button size="sm" variant="secondary" onPress={onAddMarketplace}>{t("settings.extensions.marketplace.add.title")}</Button>
    </div>
  );
}

/** The skills a source holds, a checkbox each with what it says and where it sits in the source, above them what is
 * chosen with the toggle that chooses all or none (`toggleRef`). A long list scrolls with the dialog's body. */
function SkillList({ listing, chosen, toggleRef, onChosen, onAddMarketplace }: { listing: Listing; chosen: ReadonlySet<string>; toggleRef: React.Ref<HTMLButtonElement>; onChosen: (chosen: ReadonlySet<string>) => void; onAddMarketplace: () => void }): React.ReactElement {
  const t = useT();
  const total = listing.skills.length;
  const allChosen = chosen.size === total;
  return (
    <div className="flex flex-col gap-3">
      <p className="text-sm">{t("settings.extensions.import.skillsIntro", { count: total })}</p>
      {listing.truncated && <TruncatedNote />}
      {listing.marketplace && <MarketplaceNote onAddMarketplace={onAddMarketplace} />}
      <div className="flex items-center gap-2">
        <SelectionSummary
          allChosen={allChosen}
          selected={chosen.size}
          total={total}
          toggleRef={toggleRef}
          onToggle={() => onChosen(allChosen ? new Set() : new Set(listing.skills.map((skill) => skill.path)))}
        />
      </div>
      <div role="list" aria-label={t("settings.extensions.import.skillsList")} className="flex flex-col">
        {listing.skills.map((skill) => (
          <div key={skill.path} role="listitem" className="hairline-b py-2.5 [&:last-child]:border-b-0">
            <Checkbox
              variant="secondary"
              selected={chosen.has(skill.path)}
              description={(
                <span className="flex flex-col gap-0.5">
                  {skill.description && <span dir="auto" className="wrap-anywhere">{skill.description}</span>}
                  <span dir="ltr" className="font-mono text-xs text-app-muted wrap-anywhere">{skill.path}</span>
                </span>
              )}
              onSelectedChange={(selected) => {
                const next = new Set(chosen);
                if (selected) next.add(skill.path);
                else next.delete(skill.path);
                onChosen(next);
              }}
            >
              <span dir="auto" className="wrap-anywhere">{skill.name}</span>
            </Checkbox>
          </div>
        ))}
      </div>
    </div>
  );
}
