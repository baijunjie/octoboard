import type { Event } from "../protocol";

/** A change to the extension library, broadcast (with no `id`) to every client whoever made it: the packages, the
 * marketplaces, one package's assignment rules, or the end of a connector's browser sign-in. */
export type ExtensionChangeEvent = Extract<Event, { type: "extension_list" | "extension_marketplace_list" | "extension_rules" | "connector_sign_in_ended" }>;

/** Whether `event` is a broadcast change to the extension library, never the reply to a request of this window. */
export function isExtensionChangeEvent(event: Event): event is ExtensionChangeEvent {
  if (event.type === "connector_sign_in_ended") return true;
  return (event.type === "extension_list" || event.type === "extension_marketplace_list" || event.type === "extension_rules") && event.id === null;
}

/** The listeners of extension library changes, in subscription order: `deliver` hands every change to all of them,
 * `subscribe` adds one and returns the unsubscribe. The library is not in the store (the snapshot does not carry it), so
 * what shows it lists it and listens here. */
export function createExtensionListeners() {
  const held = new Set<(event: ExtensionChangeEvent) => void>();
  return {
    subscribe(listener: (event: ExtensionChangeEvent) => void): () => void {
      held.add(listener);
      return () => void held.delete(listener);
    },
    deliver(event: ExtensionChangeEvent): void {
      for (const listener of held) listener(event);
    },
  };
}
