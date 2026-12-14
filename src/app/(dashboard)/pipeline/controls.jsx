"use client";

import { useEffect, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { RefreshCw } from "lucide-react";
import { buttonClass, inputClass } from "@/components/ui";
import { capacity, percent } from "@/lib/pipeline";

export function Refresh({ now }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [auto, setAuto] = useState(true);
  useEffect(() => {
    if (!auto || pending) return;
    const refresh = () => {
      if (!document.hidden) start(() => router.refresh());
    };
    const timer = setInterval(refresh, 30000);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [auto, pending, router]);
  return (
    <div className="flex flex-wrap items-center gap-3 text-xs text-muted-foreground">
      <time dateTime={now}>Updated {new Date(now).toISOString().slice(11, 19)} UTC</time>
      <label className="flex cursor-pointer items-center gap-1.5">
        <input type="checkbox" checked={auto} onChange={(event) => setAuto(event.target.checked)} />
        Every 30s
      </label>
      <button
        className={buttonClass("secondary", null, "sm")}
        disabled={pending}
        onClick={() => start(() => router.refresh())}
      >
        <RefreshCw className={pending ? "motion-safe:animate-spin" : ""} aria-hidden />
        Refresh
      </button>
    </div>
  );
}

export function Planner({ attempts, measured, target }) {
  const [goal, setGoal] = useState(String(target));
  const [workers, setWorkers] = useState(1);
  const valid = goal !== "" && Number.isSafeInteger(Number(goal)) && Number(goal) >= 0 && Number(goal) <= 100000;
  const { steps, slots, demand, ceiling } = capacity(attempts, measured, Number(goal), workers);
  return (
    <div className="space-y-3">
      <div className="grid grid-cols-2 gap-3 text-xs font-medium">
        <label>
          Drafts needed per day
          <input
            type="number"
            min="0"
            max="100000"
            value={goal}
            aria-invalid={!valid}
            onChange={(e) => setGoal(e.target.value)}
            className={inputClass + " mt-1"}
          />
        </label>
        <label>
          Steps per minute
          <select className={inputClass + " mt-1"} value={workers} onChange={(e) => setWorkers(Number(e.target.value))}>
            {[1, 2, 3, 4, 6, 8, 12, 16, 24].map((n) => (
              <option key={n} value={n}>
                {n}
                {n === 1 ? " (current)" : ""}
              </option>
            ))}
          </select>
        </label>
      </div>
      <div aria-live="polite" className="text-sm">
        {valid ? (
          <>
            <div className="flex justify-between gap-2">
              <span>Daily capacity used</span>
              <strong className={demand > slots ? "text-destructive" : ""}>{percent(demand, slots)}</strong>
            </div>
            <div className="my-2 h-2 overflow-hidden rounded-sm bg-muted">
              <div
                className={demand > slots ? "h-full bg-destructive" : "h-full bg-foreground"}
                style={{ width: Math.min(100, (demand / slots) * 100) + "%" }}
              />
            </div>
            <p>
              {demand.toLocaleString("en-US")} of {slots.toLocaleString("en-US")} steps needed. Estimated ceiling of{" "}
              {ceiling.toLocaleString("en-US")} drafts/day.
            </p>
          </>
        ) : (
          <p>Enter a whole number from 0 to 100,000.</p>
        )}
      </div>
      <p className="text-xs text-muted-foreground">
        {measured
          ? `${attempts} worker attempts across ${measured} measured draft completions, including retries and recheck work. Planning with ${steps.toFixed(2)} steps per draft (minimum 7).`
          : "Best case only. Seven steps per draft until the first measured completion. Retries and rechecks need additional time."}{" "}
        Assumes continuous work. Changing the estimate leaves the live worker unchanged.
      </p>
    </div>
  );
}
