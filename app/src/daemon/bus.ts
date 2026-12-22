// A small typed event bus: modules publish what happened, others subscribe, nobody calls the other directly.
// The session manager publishes session events; the daemon publishes quota readings; the coordinator link, phone
// notifications, the quota watcher and the safety brake subscribe.

import type { QuotaSnapshot, StoredEvent } from "../shared/types.ts";

export interface DaemonEvents {
  /** Every stored session event, as it happens. */
  "session.event": StoredEvent;
  /** A new quota reading for one pool. */
  "quota.updated": QuotaSnapshot;
}

type Listener<T> = (value: T) => void;

export class Bus<Events extends object = DaemonEvents> {
  private readonly listeners = new Map<keyof Events, Set<Listener<never>>>();

  on<K extends keyof Events>(name: K, listener: Listener<Events[K]>): () => void {
    let set = this.listeners.get(name);
    if (!set) this.listeners.set(name, (set = new Set()));
    set.add(listener as Listener<never>);
    return () => set.delete(listener as Listener<never>);
  }

  emit<K extends keyof Events>(name: K, value: Events[K]): void {
    for (const listener of this.listeners.get(name) ?? []) {
      try {
        (listener as Listener<Events[K]>)(value);
      } catch (error) {
        // A broken subscriber must not affect the publisher or the others.
        console.error(`agflow: a ${String(name)} subscriber failed: ${error instanceof Error ? error.message : error}`);
      }
    }
  }
}
