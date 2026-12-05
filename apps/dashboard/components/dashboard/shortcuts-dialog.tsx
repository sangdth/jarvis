"use client";

import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Kbd, KbdGroup } from "@/components/ui/kbd";

export interface ShortcutsDialogProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
}

interface ShortcutRow {
  readonly id: string;
  readonly keys: readonly string[];
  readonly description: string;
}

const SHORTCUTS: readonly ShortcutRow[] = [
  {
    id: "focus",
    keys: ["1", "…", "6"],
    description: "Focus Flow · Payload · Tasks · Ledger · X-Ray · Speakers",
  },
  {
    id: "zoom",
    keys: ["z"],
    description: "Zoom or unzoom the focused pane to fill the workspace",
  },
  {
    id: "payload",
    keys: ["p"],
    description: "Cycle Payload tab (Voice Ctx · Runner · Retell · Pi Session)",
  },
  {
    id: "ledger",
    keys: ["[", "]"],
    description: "Cycle Ledger tab (Attempts · Skills · Outbox · Notes · DB)",
  },
  {
    id: "filter",
    keys: ["A", "v", "b", "e"],
    description: "Event & X-Ray filter: All · Voice · Brain · Errors",
  },
  {
    id: "follow",
    keys: ["f"],
    description: "Toggle live follow on newest turn & unpin Pi session",
  },
  {
    id: "approval",
    keys: ["a", "r"],
    description: "Approve or reject the first queued outbox approval",
  },
  {
    id: "mode",
    keys: ["m"],
    description: "Toggle brain mode (ASSIST ↔ AUTONOMOUS)",
  },
  { id: "stop", keys: ["x"], description: "Stop the active brain run" },
  {
    id: "ask",
    keys: ["/", ":"],
    description: "Focus the Ask Jarvis operator command input",
  },
  {
    id: "help",
    keys: ["?"],
    description: "Toggle this keyboard shortcuts dialog",
  },
  {
    id: "esc",
    keys: ["Esc"],
    description: "Close dialog / sheet or exit zoomed pane",
  },
];

export function ShortcutsDialog({ open, onOpenChange }: ShortcutsDialogProps) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle className="font-mono text-sm tracking-wide uppercase">
            Operator Keyboard Shortcuts
          </DialogTitle>
          <DialogDescription className="text-xs">
            Single-key shortcuts work anywhere outside text inputs.
          </DialogDescription>
        </DialogHeader>

        <div className="divide-y divide-border/60 rounded-lg border border-border/60 bg-background/50">
          {SHORTCUTS.map((row) => (
            <div
              key={row.id}
              className="flex items-center justify-between gap-4 px-3 py-2 text-xs"
            >
              <span className="text-muted-foreground">{row.description}</span>
              <KbdGroup className="shrink-0">
                {row.keys.map((key) => (
                  <Kbd key={`${row.id}-${key}`} className="font-mono">
                    {key}
                  </Kbd>
                ))}
              </KbdGroup>
            </div>
          ))}
        </div>
      </DialogContent>
    </Dialog>
  );
}
