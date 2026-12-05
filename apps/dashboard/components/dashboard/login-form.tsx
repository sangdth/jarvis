"use client";

import {
  KeyRoundIcon,
  Loader2Icon,
  ShieldAlertIcon,
  TerminalIcon,
} from "lucide-react";
import { useRouter, useSearchParams } from "next/navigation";
import { Suspense, useState } from "react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import {
  CodeBlock,
  CodeBlockActions,
  CodeBlockContent,
  CodeBlockCopyButton,
} from "@/components/ui/code-block";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

export interface LoginFormProps {
  readonly onAuthenticated?: () => void;
}

function parseErrorPayload(raw: unknown): string | null {
  if (typeof raw === "object" && raw !== null && "error" in raw) {
    const err = (raw as { readonly error?: unknown }).error;
    if (typeof err === "string" && err.length > 0) {
      return err;
    }
  }
  return null;
}

function AuthErrorBanner() {
  const searchParams = useSearchParams();
  const authError = searchParams.get("auth_error");

  if (!authError) return null;

  const message =
    authError === "expired"
      ? "Your dashboard session or bootstrap ticket expired. Sign in again with the owner token."
      : `Authentication notice: ${authError}`;

  return (
    <div
      role="alert"
      className="flex items-start gap-2.5 rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2.5 text-xs text-amber-200"
    >
      <ShieldAlertIcon className="mt-0.5 size-4 shrink-0 text-amber-400" />
      <span>{message}</span>
    </div>
  );
}

export function LoginForm({ onAuthenticated }: LoginFormProps) {
  const router = useRouter();
  const [token, setToken] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleSubmit = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const trimmed = token.trim();
    if (!trimmed || submitting) return;

    setSubmitting(true);
    setError(null);
    try {
      const response = await fetch("/api/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ token: trimmed }),
      });

      if (response.ok) {
        setToken("");
        if (onAuthenticated) {
          onAuthenticated();
        } else {
          router.replace("/");
          router.refresh();
        }
        return;
      }

      const payload: unknown = await response.json().catch(() => null);
      const serverMsg = parseErrorPayload(payload);
      if (response.status === 429) {
        setError(
          serverMsg ??
            "Too many failed sign-in attempts. Wait a moment and retry.",
        );
      } else if (response.status === 401) {
        setError(serverMsg ?? "Invalid owner token.");
      } else {
        setError(serverMsg ?? `Sign-in failed (HTTP ${response.status}).`);
      }
    } catch {
      setError("Could not reach the dashboard server.");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="flex min-h-screen w-full items-center justify-center bg-background p-4">
      <Card className="w-full max-w-md border-border/80 bg-card/95 shadow-2xl">
        <CardHeader className="gap-2 border-b border-border/60 pb-4">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2">
              <span className="inline-flex size-2 rounded-full bg-active" />
              <span className="font-mono text-xs font-semibold tracking-widest text-foreground uppercase">
                JARVIS · MISSION CONTROL
              </span>
            </div>
            <Badge variant="outline" className="font-mono text-[10px]">
              AUTH REQUIRED
            </Badge>
          </div>
          <CardTitle className="text-lg font-semibold">
            Sign in with Owner Token
          </CardTitle>
          <CardDescription className="text-xs leading-relaxed">
            Enter your{" "}
            <code className="font-mono text-foreground">BRAIN_API_KEY</code> or{" "}
            <code className="font-mono text-foreground">
              JARVIS_HOME/brain_token
            </code>{" "}
            to open a signed HttpOnly operator session.
          </CardDescription>
        </CardHeader>

        <CardContent className="flex flex-col gap-4 pt-4">
          <Suspense fallback={null}>
            <AuthErrorBanner />
          </Suspense>

          {error ? (
            <div
              role="alert"
              className="flex items-start gap-2 rounded-lg border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs text-destructive"
            >
              <ShieldAlertIcon className="mt-0.5 size-4 shrink-0" />
              <span>{error}</span>
            </div>
          ) : null}

          <form
            onSubmit={(e) => void handleSubmit(e)}
            className="flex flex-col gap-3"
          >
            <div className="flex flex-col gap-1.5">
              <Label
                htmlFor="jarvis-owner-token"
                className="text-xs font-medium"
              >
                Owner Token
              </Label>
              <div className="relative">
                <KeyRoundIcon className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" />
                <Input
                  id="jarvis-owner-token"
                  type="password"
                  autoComplete="current-password"
                  autoFocus
                  placeholder="Paste brain_token or BRAIN_API_KEY…"
                  value={token}
                  onChange={(e) => setToken(e.target.value)}
                  disabled={submitting}
                  className="pl-8 font-mono text-xs"
                />
              </div>
            </div>

            <Button
              type="submit"
              disabled={submitting || token.trim().length === 0}
              className="w-full font-medium"
            >
              {submitting ? (
                <>
                  <Loader2Icon className="animate-spin" />
                  Verifying…
                </>
              ) : (
                "Unlock Dashboard"
              )}
            </Button>
          </form>

          <div className="flex flex-col gap-2 border-t border-border/60 pt-3">
            <div className="flex items-center gap-1.5 text-[11px] font-medium text-muted-foreground">
              <TerminalIcon className="size-3.5" />
              <span>Where to find your token on the host Mac</span>
            </div>
            <CodeBlock size="sm">
              <CodeBlockActions>
                <CodeBlockCopyButton value="cat ~/.config/jarvis/brain_token" />
              </CodeBlockActions>
              <CodeBlockContent>
                cat ~/.config/jarvis/brain_token
              </CodeBlockContent>
            </CodeBlock>
            <p className="text-[11px] leading-relaxed text-muted-foreground">
              Or run{" "}
              <code className="rounded bg-muted px-1 py-0.5 font-mono text-foreground">
                jarvis dashboard
              </code>{" "}
              on the host Mac to open an instant single-use bootstrap link.
            </p>
          </div>
        </CardContent>
      </Card>
    </div>
  );
}

export function LoginGate({ onAuthenticated }: LoginFormProps) {
  return (
    <Suspense
      fallback={
        <div className="flex min-h-screen items-center justify-center bg-background font-mono text-xs text-muted-foreground">
          Loading authentication gate…
        </div>
      }
    >
      <LoginForm onAuthenticated={onAuthenticated} />
    </Suspense>
  );
}
