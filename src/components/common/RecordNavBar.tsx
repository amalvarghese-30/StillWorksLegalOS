import { useEffect } from "react";
import { useNavigate } from "@tanstack/react-router";
import { ArrowLeft, ArrowRight, ExternalLink } from "lucide-react";
import { Button } from "@/components/ui/button";
import { isElectron } from "@/platform";

interface RecordNavBarProps {
  /** Fallback list route when the page was opened directly without browser history */
  fallbackTo: string;
  /** Label for the fallback parent list link (e.g. "All Clients", "All Cases") */
  fallbackLabel: string;
  /** Current record route path for "Open in New Window" (e.g. `/cases/${caseId}`) */
  newWindowRoute?: string;
  /** Optional dirty-state check before navigating back/forward */
  onBeforeNavigate?: () => boolean;
}

export function RecordNavBar({
  fallbackTo,
  fallbackLabel,
  newWindowRoute,
  onBeforeNavigate,
}: RecordNavBarProps) {
  const navigate = useNavigate();
  const hasHistory = typeof window !== "undefined" && window.history.length > 1;

  const handleBack = () => {
    if (onBeforeNavigate && !onBeforeNavigate()) return;
    if (typeof window !== "undefined" && window.history.length > 1) {
      window.history.back();
    } else {
      navigate({ to: fallbackTo as any });
    }
  };

  const handleForward = () => {
    if (onBeforeNavigate && !onBeforeNavigate()) return;
    if (typeof window !== "undefined") {
      window.history.forward();
    }
  };

  const handleOpenNewWindow = async () => {
    if (!newWindowRoute) return;
    if (isElectron() && window.electronAPI?.openInNewWindow) {
      await window.electronAPI.openInNewWindow(newWindowRoute);
      return;
    }
    const cleanRoute = newWindowRoute.startsWith("/") ? newWindowRoute : `/${newWindowRoute}`;
    window.open(`#${cleanRoute}`, "_blank", "noopener");
  };

  // Support Alt + LeftArrow (Back) and Alt + RightArrow (Forward)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (!e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
      if (e.key === "ArrowLeft") {
        e.preventDefault();
        handleBack();
      } else if (e.key === "ArrowRight") {
        e.preventDefault();
        handleForward();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  });

  return (
    <div className="mb-3 flex flex-wrap items-center justify-between gap-2 print:hidden">
      <div className="flex items-center gap-1.5">
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={handleBack}
          className="h-8 rounded-md px-2.5 text-xs gap-1"
          title="Back (Alt + Left Arrow)"
        >
          <ArrowLeft size={14} />
          <span>Back</span>
        </Button>
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={handleForward}
          className="h-8 rounded-md px-2 text-xs"
          title="Forward (Alt + Right Arrow)"
          aria-label="Forward"
        >
          <ArrowRight size={14} />
        </Button>
        {!hasHistory && (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={() => navigate({ to: fallbackTo as any })}
            className="h-8 rounded-md px-2.5 text-xs text-primary hover:text-primary"
          >
            {fallbackLabel}
          </Button>
        )}
      </div>

      {newWindowRoute && (
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={handleOpenNewWindow}
          className="h-8 rounded-md px-2.5 text-xs gap-1.5"
          title="Open this record in a separate window"
        >
          <ExternalLink size={13} />
          <span>Open in New Window</span>
        </Button>
      )}
    </div>
  );
}
