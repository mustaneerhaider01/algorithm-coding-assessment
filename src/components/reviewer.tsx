"use client";

import { useSyncExternalStore } from "react";
import { Input } from "@/components/ui/input";

const KEY = "reviewer";
const EVENT = "reviewer-change";

function subscribe(onChange: () => void) {
  window.addEventListener(EVENT, onChange);
  window.addEventListener("storage", onChange);
  return () => {
    window.removeEventListener(EVENT, onChange);
    window.removeEventListener("storage", onChange);
  };
}

/** The reviewer's name, persisted in localStorage and sent as `x-reviewer`. */
export function useReviewer(): string {
  return useSyncExternalStore(
    subscribe,
    () => localStorage.getItem(KEY) ?? "",
    () => "",
  );
}

function setReviewer(name: string) {
  localStorage.setItem(KEY, name);
  window.dispatchEvent(new Event(EVENT));
}

export function ReviewerInput() {
  const reviewer = useReviewer();
  return (
    <label className="flex items-center gap-2 text-sm">
      <span className="text-muted-foreground">Reviewer</span>
      <Input
        value={reviewer}
        onChange={(e) => setReviewer(e.target.value)}
        placeholder="Your name"
        className="h-8 w-44"
        aria-invalid={!reviewer.trim()}
      />
    </label>
  );
}
