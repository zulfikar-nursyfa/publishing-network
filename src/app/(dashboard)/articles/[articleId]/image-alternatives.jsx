"use client";

import { useRef, useState } from "react";
import { findAlternatives, selectAlternative } from "@/app/actions/image-alternatives";
import { buttonClass } from "@/components/ui";
import { TEST_WARNING } from "@/lib/images/release";
import { ImagePosition } from "./image-position";

export function ImageAlternatives({ websiteId, articleId }) {
  const [state, set] = useState({});
  const run = useRef(0);
  function cancel() {
    run.current++;
    set({});
  }
  async function search() {
    const id = ++run.current;
    set({ searching: true });
    let token = null;
    try {
      do {
        const result = await findAlternatives(websiteId, articleId, token);
        if (id !== run.current) return;
        token = result.next;
        if (!token) set(result);
      } while (token);
    } catch {
      if (id === run.current) set({ error: "Search interrupted. Try again." });
    }
  }
  async function select(choice) {
    set({ ...state, saving: true });
    try {
      const result = await selectAlternative(websiteId, articleId, choice.token);
      set(result.ok ? { message: "Featured image changed." } : result);
    } catch {
      set({ error: "Reload to confirm the selected image." });
    }
  }
  return (
    <div className="mt-4 space-y-3 border-t pt-4 text-sm">
      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          className={buttonClass("secondary")}
          disabled={state.searching || state.saving}
          onClick={search}
        >
          {state.searching ? "Searching…" : "Find alternatives"}
        </button>
        {(state.choices || state.searching) && (
          <button type="button" className={buttonClass("ghost")} disabled={state.saving} onClick={cancel}>
            Cancel
          </button>
        )}
      </div>
      <p role="status" className="text-muted-foreground">
        {state.message ??
          (state.saving
            ? "Checking and saving…"
            : "Uses the saved article and public sources within your AI budget. The current image stays in place until you choose.")}
      </p>
      {state.error && (
        <p role="alert" className="text-destructive">
          {state.error}
        </p>
      )}
      {state.choices?.map((choice) => (
        <div key={choice.token} className="space-y-3 rounded-lg border p-3">
          <ImagePosition readOnly image={choice} errors={{}} />
          <p dir="auto">{choice.alt_text}</p>
          <p>
            <a className="underline" href={choice.source} target="_blank" rel="noopener noreferrer">
              Source
            </a>{" "}
            · {choice.credit} · {choice.width} × {choice.height}
            {choice.paid ? " preview" : ""}
          </p>
          {choice.internal_test && <p className="font-medium text-amber-800 dark:text-amber-300">{TEST_WARNING}</p>}
          <button
            type="button"
            className={buttonClass("primary")}
            disabled={state.saving}
            onClick={() => select(choice)}
          >
            {choice.paid ? "Buy licence and use image" : "Use this image"}
          </button>
        </div>
      ))}
    </div>
  );
}
