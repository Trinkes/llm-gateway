// [fork] W23: the playground's traces for this page load, shared by every
// mode. In memory only: a reload starts over, like the rest of the page.
import type { TraceEntry } from "./playgroundTrace";
import { useSyncExternalStore } from "react";

/** Oldest traces are dropped past this many, to bound memory. */
export const MAX_TRACES = 100;

export type TraceInit = Omit<TraceEntry, "id">;
export type TracePatch =
  Partial<TraceEntry> | ((entry: TraceEntry) => Partial<TraceEntry>);

let entries: TraceEntry[] = [];
let nextId = 1;
const listeners = new Set<() => void>();

function emit(): void {
  listeners.forEach((l) => l());
}

/** Newest first. */
export function getTraces(): TraceEntry[] {
  return entries;
}

export function subscribeTraces(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function addTrace(init: TraceInit): number {
  const id = nextId++;
  entries = [{ ...init, id }, ...entries].slice(0, MAX_TRACES);
  emit();
  return id;
}

export function patchTrace(id: number, patch: TracePatch): void {
  let changed = false;
  entries = entries.map((e) => {
    if (e.id !== id) return e;
    changed = true;
    return { ...e, ...(typeof patch === "function" ? patch(e) : patch) };
  });
  if (changed) emit();
}

export function clearTraces(): void {
  entries = [];
  emit();
}

export function useTraces(): TraceEntry[] {
  return useSyncExternalStore(subscribeTraces, getTraces);
}
