"use client";

import { CheckIcon, CopyIcon, LaptopIcon, RadioIcon } from "lucide-react";
import { useEffect, useState } from "react";

import { Button } from "@/components/ui/button";
import { formatPairCode, pairSecondsLeft } from "@/lib/dashboard-store";
import type { PendingPair } from "@/lib/types";

export interface PairBannerProps {
  readonly pendingPair: PendingPair | null;
  readonly nowMs: number;
}

export function PairBanner({ pendingPair, nowMs }: PairBannerProps) {
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 1800);
    return () => clearTimeout(timer);
  }, [copied]);

  const secondsLeft = pairSecondsLeft(pendingPair, nowMs);
  if (!pendingPair || secondsLeft === null || secondsLeft <= 0) {
    return null;
  }

  const spaced = formatPairCode(pendingPair.code);
  const mins = Math.floor(secondsLeft / 60);
  const secs = String(secondsLeft % 60).padStart(2, "0");
  const deviceName = pendingPair.name.trim() || "Remote Mac";

  const handleCopy = () => {
    navigator.clipboard
      .writeText(pendingPair.code)
      .then(() => setCopied(true))
      .catch(() => {});
  };

  return (
    <output
      aria-live="polite"
      className="flex shrink-0 flex-wrap items-center justify-between gap-3 border-b border-amber-500/40 bg-amber-500/12 px-4 py-2 text-amber-100"
    >
      <div className="flex items-center gap-2.5 text-xs">
        <span className="flex size-6 items-center justify-center rounded-full bg-amber-500/20 text-amber-300">
          <RadioIcon className="size-3.5 animate-pulse" />
        </span>
        <div className="flex flex-wrap items-center gap-2">
          <span className="font-semibold tracking-wide text-amber-300 uppercase">
            Device Pairing Request
          </span>
          <span className="text-amber-200/80">·</span>
          <span className="inline-flex items-center gap-1 font-medium text-foreground">
            <LaptopIcon className="size-3.5 text-amber-300" />
            {deviceName}
          </span>
          <span className="text-muted-foreground">
            Type this code into Jarvis.app before it expires
          </span>
        </div>
      </div>

      <div className="flex items-center gap-3">
        <span className="rounded-md border border-amber-400/40 bg-background/80 px-3 py-1 font-mono text-lg font-bold tracking-[0.18em] text-amber-300 tabular-nums shadow-xs">
          {spaced}
        </span>
        <Button
          type="button"
          variant="outline"
          size="xs"
          onClick={handleCopy}
          aria-label={copied ? "Copied pairing code" : "Copy pairing code"}
          className="border-amber-400/35 bg-background/60 text-amber-200 hover:bg-amber-500/20 hover:text-amber-100"
        >
          {copied ? <CheckIcon /> : <CopyIcon />}
          {copied ? "Copied" : "Copy"}
        </Button>
        <span className="min-w-14 text-right font-mono text-xs font-medium text-amber-300 tabular-nums">
          {mins}:{secs} left
        </span>
      </div>
    </output>
  );
}
