"use client";

import { ExpandIcon, Minimize2Icon } from "lucide-react";
import { useState } from "react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import {
  type DashboardState,
  formatSpeakerConf,
  formatSpeakerLast,
  formatSpeakerSim,
  speakerDisplayName,
  speakerProfileLabel,
  speakerStatusLabel,
} from "@/lib/dashboard-store";
import type { Speaker } from "@/lib/types";
import { cn } from "@/lib/utils";

function statusToneClass(speaker: Speaker, learningOwner: boolean): string {
  if (speaker.is_owner) {
    return learningOwner
      ? "text-amber-300 font-semibold"
      : "text-emerald-300 font-semibold";
  }
  if (speaker.enrolled || speaker.known) {
    return "text-sky-300";
  }
  if (speaker.confidence !== null && speaker.confidence >= 0.5) {
    return "text-amber-300";
  }
  return "text-muted-foreground";
}

export interface SpeakersPaneProps {
  readonly state: DashboardState;
  readonly nowMs: number;
  readonly focused: boolean;
  readonly zoomed: boolean;
  readonly onFocus: () => void;
  readonly onToggleZoom: () => void;
}

export function SpeakersPane({
  state,
  nowMs,
  focused,
  zoomed,
  onFocus,
  onToggleZoom,
}: SpeakersPaneProps) {
  const [selectedId, setSelectedId] = useState<string | null>(null);

  const learningOwner = state.checkMode === "learning owner";
  const nowUnixSec = nowMs / 1000;
  const knownCount = state.speakers.filter((s) => s.known || s.enrolled).length;
  const inspectedSpeaker = selectedId
    ? (state.speakers.find((s) => s.id === selectedId) ?? null)
    : null;

  return (
    <section
      aria-label="6 Speakers"
      onMouseDown={onFocus}
      className={cn(
        "flex h-full min-h-0 flex-col overflow-hidden bg-card/30",
        focused && "ring-1 ring-inset ring-sky-400/50",
      )}
    >
      {/* Header */}
      <div className="flex shrink-0 items-center justify-between gap-2 border-b border-border/60 bg-card/70 px-3 py-1.5">
        <div className="flex min-w-0 items-center gap-2 font-mono text-[11px]">
          <span
            className={cn(
              "font-semibold tracking-wider uppercase",
              focused ? "text-sky-300" : "text-muted-foreground",
            )}
          >
            6 SPEAKERS
          </span>
          <span className="truncate text-muted-foreground">
            · {knownCount} known · {state.speakers.length} total ·{" "}
            {state.checkMode}
          </span>
        </div>

        <Button
          type="button"
          variant="ghost"
          size="icon-xs"
          onClick={onToggleZoom}
          aria-label={zoomed ? "Exit zoom" : "Zoom speakers pane"}
          title="Zoom pane (z)"
        >
          {zoomed ? <Minimize2Icon /> : <ExpandIcon />}
        </Button>
      </div>

      {/* Table */}
      <div className="min-h-0 flex-1 overflow-y-auto scrollbar-thin">
        {state.speakers.length === 0 ? (
          <div className="flex h-full items-center justify-center p-4 text-center font-mono text-xs text-muted-foreground">
            No voices heard yet — talk to Jarvis or run `jarvis enroll`.
          </div>
        ) : (
          <Table className="font-mono text-xs">
            <TableHeader className="sticky top-0 z-10 bg-card/95 backdrop-blur-xs">
              <TableRow>
                <TableHead className="h-7 text-[10px]">speaker</TableHead>
                <TableHead className="h-7 text-[10px]">status</TableHead>
                <TableHead className="h-7 text-right text-[10px]">
                  heard
                </TableHead>
                <TableHead className="h-7 text-right text-[10px]">
                  turns
                </TableHead>
                <TableHead className="h-7 text-right text-[10px]">
                  drop
                </TableHead>
                <TableHead className="h-7 text-right text-[10px]">
                  conf
                </TableHead>
                <TableHead className="h-7 text-right text-[10px]">
                  sim
                </TableHead>
                <TableHead className="h-7 text-[10px]">profile</TableHead>
                <TableHead className="h-7 text-right text-[10px]">
                  last
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {state.speakers.map((speaker) => {
                const status = speakerStatusLabel(speaker, learningOwner);
                return (
                  <TableRow
                    key={speaker.id}
                    onClick={() => setSelectedId(speaker.id)}
                    className="cursor-pointer"
                  >
                    <TableCell
                      className={cn(
                        "py-1.5",
                        speaker.is_owner
                          ? "font-semibold text-emerald-300"
                          : speaker.enrolled || speaker.known
                            ? "font-medium text-foreground"
                            : "text-muted-foreground",
                      )}
                    >
                      {speakerDisplayName(speaker)}
                    </TableCell>
                    <TableCell
                      className={cn(
                        "py-1.5",
                        statusToneClass(speaker, learningOwner),
                      )}
                    >
                      {status}
                    </TableCell>
                    <TableCell className="py-1.5 text-right tabular-nums">
                      {speaker.heard}
                    </TableCell>
                    <TableCell className="py-1.5 text-right text-sky-300 tabular-nums">
                      {speaker.turns}
                    </TableCell>
                    <TableCell
                      className={cn(
                        "py-1.5 text-right tabular-nums",
                        speaker.dropped > 0
                          ? "font-medium text-destructive"
                          : "text-muted-foreground/60",
                      )}
                    >
                      {speaker.dropped}
                    </TableCell>
                    <TableCell className="py-1.5 text-right text-muted-foreground tabular-nums">
                      {formatSpeakerConf(speaker, learningOwner)}
                    </TableCell>
                    <TableCell className="py-1.5 text-right text-muted-foreground tabular-nums">
                      {formatSpeakerSim(speaker)}
                    </TableCell>
                    <TableCell className="py-1.5 text-muted-foreground">
                      {speakerProfileLabel(speaker, state.checkMode)}
                    </TableCell>
                    <TableCell className="py-1.5 text-right text-muted-foreground tabular-nums">
                      {formatSpeakerLast(speaker, nowUnixSec)}
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        )}
      </div>

      {/* Speaker Detail Dialog */}
      <Dialog
        open={inspectedSpeaker !== null}
        onOpenChange={(open) => {
          if (!open) setSelectedId(null);
        }}
      >
        <DialogContent className="sm:max-w-md">
          {inspectedSpeaker ? (
            <>
              <DialogHeader>
                <div className="flex items-center gap-2">
                  <Badge variant="outline" className="font-mono text-[10px]">
                    {inspectedSpeaker.id}
                  </Badge>
                  <Badge variant="secondary" className="font-mono text-[10px]">
                    {speakerStatusLabel(inspectedSpeaker, learningOwner)}
                  </Badge>
                </div>
                <DialogTitle className="pt-1 font-mono text-base">
                  {speakerDisplayName(inspectedSpeaker)}
                </DialogTitle>
                <DialogDescription className="font-mono text-xs">
                  {inspectedSpeaker.heard} heard · {inspectedSpeaker.turns}{" "}
                  turns · {inspectedSpeaker.dropped} dropped
                </DialogDescription>
              </DialogHeader>

              <div className="grid grid-cols-[110px_1fr] gap-y-2 rounded-lg border border-border/60 bg-background/50 p-3 font-mono text-xs">
                <span className="text-muted-foreground">Belief</span>
                <span>
                  {formatSpeakerConf(inspectedSpeaker, learningOwner)}
                </span>

                <span className="text-muted-foreground">Cosine vs Owner</span>
                <span>
                  {!inspectedSpeaker.is_owner &&
                  (inspectedSpeaker.enrolled || inspectedSpeaker.known)
                    ? "— (identified guest)"
                    : inspectedSpeaker.last_sim !== null
                      ? `${inspectedSpeaker.last_sim.toFixed(2)}${
                          inspectedSpeaker.min_sim !== null &&
                          inspectedSpeaker.max_sim !== null
                            ? ` (min ${inspectedSpeaker.min_sim.toFixed(2)} .. max ${inspectedSpeaker.max_sim.toFixed(2)})`
                            : ""
                        }`
                      : "—"}
                </span>

                <span className="text-muted-foreground">Voiceprint</span>
                <span className="break-all">
                  {inspectedSpeaker.is_owner
                    ? inspectedSpeaker.enrolled
                      ? `saved (${state.snapshot.paths.owner_voiceprint_path || "owner_voice.npy"})`
                      : "not saved yet"
                    : inspectedSpeaker.enrolled
                      ? `${inspectedSpeaker.clips} clips · ${inspectedSpeaker.speech_secs.toFixed(1)}s · vouched=${inspectedSpeaker.vouched ? "yes" : "no"}`
                      : "RAM only (expires after 10m idle)"}
                </span>

                <span className="text-muted-foreground">Last Heard</span>
                <span>{formatSpeakerLast(inspectedSpeaker, nowUnixSec)}</span>
              </div>
            </>
          ) : null}
        </DialogContent>
      </Dialog>
    </section>
  );
}
