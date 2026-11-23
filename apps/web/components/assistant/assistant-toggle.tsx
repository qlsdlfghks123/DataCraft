"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Sparkles } from "lucide-react";

import { Button } from "@/components/ui/button";

/** Whether the assistant panel is open, remembered by this browser for every screen. */
export const ASSISTANT_OPEN_KEY = "datacraft:assistant:open";

/** Finds the toggle (`data-assistant-toggle`), so the panel can tell it was just opened from it. */
export const ASSISTANT_TOGGLE_SELECTOR = "[data-assistant-toggle]";

function readOpen(): boolean {
  try {
    return window.localStorage.getItem(ASSISTANT_OPEN_KEY) === "true";
  } catch {
    return false;
  }
}

function writeOpen(open: boolean): void {
  try {
    window.localStorage.setItem(ASSISTANT_OPEN_KEY, String(open));
  } catch {
    // Not remembered when storage is unavailable; the panel still opens.
  }
}

/**
 * The open state of the assistant panel. It starts closed and is read from
 * this browser once the screen is on screen (never while rendering, so server
 * and browser render the same); every change is remembered.
 */
export function useAssistantOpen(): [boolean, (open: boolean) => void] {
  const [open, setOpenState] = useState(false);

  useEffect(() => {
    const timer = setTimeout(() => setOpenState(readOpen()), 0);
    return () => clearTimeout(timer);
  }, []);

  const setOpen = useCallback((next: boolean) => {
    setOpenState(next);
    writeOpen(next);
  }, []);

  return [open, setOpen];
}

type AssistantToggleProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
};

/** The "AI 도우미" button in a screen's header that opens and closes the panel. */
export function AssistantToggle({ open, onOpenChange }: AssistantToggleProps) {
  const buttonRef = useRef<HTMLButtonElement>(null);
  const wasOpen = useRef(open);

  useEffect(() => {
    // Closing from inside the panel removes the focused control with it;
    // keyboard users continue from this button instead of the page top.
    if (wasOpen.current && !open) {
      const active = document.activeElement;
      if (active === null || active === document.body || !active.isConnected) {
        buttonRef.current?.focus();
      }
    }
    wasOpen.current = open;
  }, [open]);

  return (
    <Button
      ref={buttonRef}
      type="button"
      variant={open ? "secondary" : "outline"}
      aria-expanded={open}
      data-assistant-toggle=""
      onClick={() => onOpenChange(!open)}
    >
      <Sparkles aria-hidden="true" />
      AI 도우미
    </Button>
  );
}
