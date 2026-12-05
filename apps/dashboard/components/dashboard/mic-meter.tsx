"use client";

import { MicIcon, MicOffIcon } from "lucide-react";
import { useEffect, useState, useSyncExternalStore } from "react";

import {
  liveMicPeak,
  type MicLevelStore,
  micDb,
  micRatio,
} from "@/lib/dashboard-store";
import { cn } from "@/lib/utils";

export interface MicMeterProps {
  readonly store: MicLevelStore;
  readonly className?: string;
}

const SEGMENT_KEYS = [
  "seg-0",
  "seg-1",
  "seg-2",
  "seg-3",
  "seg-4",
  "seg-5",
  "seg-6",
  "seg-7",
  "seg-8",
  "seg-9",
  "seg-10",
  "seg-11",
] as const;

export function MicMeter({ store, className }: MicMeterProps) {
  const snap = useSyncExternalStore(
    store.subscribe,
    store.getSnapshot,
    store.getServerSnapshot,
  );
  const [nowMs, setNowMs] = useState(() => Date.now());

  // Only tick when a recent mic sample exists, so the meter drops to "off" cleanly at 1.5s idle.
  useEffect(() => {
    setNowMs(Date.now());
    if (snap.micUpdatedMs === null) return;
    const elapsed = Date.now() - snap.micUpdatedMs;
    if (elapsed > 1700) return;
    const timer = setTimeout(
      () => setNowMs(Date.now()),
      Math.max(100, 1550 - elapsed),
    );
    return () => clearTimeout(timer);
  }, [snap.micUpdatedMs]);

  const peak = liveMicPeak(snap, nowMs);
  const db = micDb(peak);
  const ratio = micRatio(peak);
  const filled = Math.min(
    SEGMENT_KEYS.length,
    Math.round(ratio * SEGMENT_KEYS.length),
  );
  const sourceLabel = snap.micSource === "relay" ? "pair" : "mic";

  let readout = "off";
  let readoutClass = "text-muted-foreground/70";
  if (peak !== null) {
    if (peak === 0) {
      readout = "dead";
      readoutClass = "text-destructive font-semibold";
    } else if (db === null) {
      readout = "-60dB";
      readoutClass = "text-muted-foreground";
    } else {
      readout = `${Math.round(db)}dB`;
      readoutClass = "text-foreground";
    }
  }

  return (
    <div
      data-slot="mic-meter"
      className={cn(
        "flex items-center justify-between gap-2 font-mono text-[11px]",
        className,
      )}
    >
      <div className="flex items-center gap-1.5 text-muted-foreground">
        {peak === null || peak === 0 ? (
          <MicOffIcon
            className={cn("size-3.5", peak === 0 && "text-destructive")}
          />
        ) : (
          <MicIcon className="size-3.5 text-active" />
        )}
        <span className="uppercase">{sourceLabel}</span>
      </div>

      <div className="flex items-center gap-2">
        <div aria-hidden="true" className="flex items-center gap-0.5">
          {SEGMENT_KEYS.map((key, idx) => {
            const lit = idx < filled;
            let barTone = "bg-muted/70";
            if (lit) {
              if (idx >= 9) {
                barTone = "bg-destructive";
              } else if (idx >= 7) {
                barTone = "bg-amber-400";
              } else {
                barTone = "bg-active";
              }
            }
            return (
              <span
                key={key}
                className={cn(
                  "h-3 w-1.5 rounded-[1px] transition-colors duration-75",
                  barTone,
                )}
              />
            );
          })}
        </div>
        <span className={cn("w-11 text-right tabular-nums", readoutClass)}>
          {readout}
        </span>
      </div>
    </div>
  );
}
