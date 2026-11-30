"use client";

import { useState, useSyncExternalStore, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { REVIEWER_NAME_MAX, reviewerNameError } from "@/lib/reviewer-name";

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

/** The saved name, or null until the browser has read it (server render and hydration). */
function useStoredReviewer(): string | null {
  return useSyncExternalStore(
    subscribe,
    () => localStorage.getItem(KEY) ?? "",
    () => null,
  );
}

/** The reviewer's name, persisted in localStorage and sent as `x-reviewer`. */
export function useReviewer(): string {
  return useStoredReviewer() ?? "";
}

function setReviewer(name: string) {
  localStorage.setItem(KEY, name);
  window.dispatchEvent(new Event(EVENT));
}

/** Who is reviewing: the name in the header, or a blocking dialog until one is entered. */
export function ReviewerIdentity() {
  const stored = useStoredReviewer();
  // Until the name is known, render nothing so neither the name nor the dialog flashes.
  if (stored === null) return null;
  if (!stored) return <ReviewerDialog />;

  return (
    <div className="flex items-center gap-2 text-sm">
      <span className="text-muted-foreground">Reviewer</span>
      <span className="font-medium">{stored}</span>
    </div>
  );
}

/**
 * Asks for the reviewer's name over a blurred page. It cannot be dismissed: every decision in the
 * console is recorded under this name.
 */
function ReviewerDialog() {
  const [name, setName] = useState("");
  const [error, setError] = useState<string | null>(null);

  function submit(e: FormEvent) {
    e.preventDefault();
    const trimmed = name.trim();
    const problem = reviewerNameError(trimmed);
    if (problem) return setError(problem);
    setReviewer(trimmed);
  }

  return (
    // Always open; ignores Escape and outside clicks. It unmounts once a name is saved.
    <Dialog open onOpenChange={() => {}}>
      <DialogContent showCloseButton={false} overlayClassName="bg-black/40 supports-backdrop-filter:backdrop-blur-md">
        <form onSubmit={submit} className="grid gap-4">
          <DialogHeader>
            <DialogTitle>Who is reviewing?</DialogTitle>
            <DialogDescription>
              Every approval, rejection and closed ticket is recorded under this name.
            </DialogDescription>
          </DialogHeader>
          <div className="grid gap-2">
            <Label htmlFor="reviewer-name">Your name</Label>
            <Input
              id="reviewer-name"
              value={name}
              onChange={(e) => {
                setName(e.target.value);
                setError(null);
              }}
              placeholder="e.g. Sara"
              maxLength={REVIEWER_NAME_MAX}
              autoFocus
              aria-invalid={error !== null}
            />
            {error && <p className="text-sm text-red-700">{error}</p>}
          </div>
          <Button type="submit" disabled={!name.trim()}>
            Continue
          </Button>
        </form>
      </DialogContent>
    </Dialog>
  );
}
