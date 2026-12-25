import React, { useState, useEffect } from "react";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { AlertTriangle, CheckCircle2, Loader2 } from "lucide-react";
import type { ApprovalItem } from "@/services/admin";

interface ApprovalRejectModalProps {
  item: ApprovalItem | null;
  isOpen: boolean;
  onClose: () => void;
  onConfirm: (item: ApprovalItem, reason: string) => Promise<void>;
  isSubmitting?: boolean;
  mode?: "approve" | "reject";
}

export function ApprovalRejectModal({
  item,
  isOpen,
  onClose,
  onConfirm,
  isSubmitting = false,
  mode = "reject",
}: ApprovalRejectModalProps) {
  const [reason, setReason] = useState("");
  const [error, setError] = useState<string | null>(null);
  const isApprove = mode === "approve";

  useEffect(() => {
    if (isOpen) {
      setReason("");
      setError(null);
    }
  }, [isOpen, item]);

  if (!item) return null;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleanReason = reason.trim();
    if (!cleanReason) {
      setError(
        isApprove
          ? "Please enter a compulsory approval remark before confirming."
          : "Please provide a reason or instructions explaining why changes are requested."
      );
      return;
    }
    if (cleanReason.length > 1000) {
      setError("Remark cannot exceed 1000 characters.");
      return;
    }

    try {
      await onConfirm(item, cleanReason);
      onClose();
    } catch (err: any) {
      setError(err?.message || (isApprove ? "Failed to approve request. Please try again." : "Failed to process rejection. Please try again."));
    }
  };

  return (
    <Dialog open={isOpen} onOpenChange={(open) => !open && !isSubmitting && onClose()}>
      <DialogContent className="w-[calc(100vw-2rem)] max-w-md max-h-[90vh] overflow-y-auto overflow-x-hidden">
        <form onSubmit={handleSubmit} className="min-w-0 space-y-4">
          <DialogHeader className="min-w-0 text-left">
            <div className={`flex items-center gap-2 min-w-0 ${isApprove ? "text-emerald-600 dark:text-emerald-400" : "text-rose-600 dark:text-rose-400"}`}>
              <span className={`grid size-8 shrink-0 place-items-center rounded-lg ${isApprove ? "bg-emerald-500/10" : "bg-rose-500/10"}`}>
                {isApprove ? <CheckCircle2 size={18} /> : <AlertTriangle size={18} />}
              </span>
              <DialogTitle className="text-lg font-semibold text-foreground break-words">
                {isApprove ? "Approve Request" : "Request Changes / Reject"}
              </DialogTitle>
            </div>
            <DialogDescription className="text-xs text-muted-foreground pt-1 whitespace-normal break-words">
              {isApprove
                ? "A compulsory approval remark is required for audit compliance before approving this request."
                : "Provide feedback or specific instructions so the requester can make necessary corrections."}
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-3 min-w-0">
            <div className="rounded-lg border border-border/80 bg-muted/40 p-3 text-xs space-y-1.5 min-w-0">
              <div className="flex items-center justify-between gap-2 text-muted-foreground">
                <span>Request:</span>
                <span className="font-medium text-foreground text-right break-words">{item.kind}</span>
              </div>
              <p className="font-semibold text-foreground break-words whitespace-normal leading-snug">
                {item.title}
              </p>
              <div className="flex items-center justify-between gap-2 text-muted-foreground pt-1 border-t border-border/50">
                <span>Submitted by:</span>
                <span className="text-foreground text-right break-words">{item.submittedBy?.name || "Employee"}</span>
              </div>
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="reject-reason" className="text-xs font-semibold text-foreground">
                {isApprove ? "Approval Remark" : "Reason for Rejection / Instructions"}{" "}
                <span className={isApprove ? "text-emerald-600" : "text-rose-500"}>*</span>
              </Label>
              <textarea
                id="reject-reason"
                rows={4}
                value={reason}
                onChange={(e) => {
                  setReason(e.target.value);
                  if (error) setError(null);
                }}
                disabled={isSubmitting}
                placeholder={
                  isApprove
                    ? "e.g. Verified all uploaded documents and client details. Approved for completion."
                    : "e.g. Please verify the client affidavit signature and attach the stamped counter-deed before re-submitting."
                }
                className={`w-full rounded-lg border border-border bg-background px-3 py-2 text-sm placeholder:text-muted-foreground/60 focus:outline-none focus:ring-1 disabled:opacity-50 resize-none ${
                  isApprove
                    ? "focus:border-emerald-500 focus:ring-emerald-500"
                    : "focus:border-rose-500 focus:ring-rose-500"
                }`}
              />
              <div className="flex items-center justify-between text-[11px] text-muted-foreground">
                <span>Required for transparency & audit compliance</span>
                <span>{reason.length}/1000</span>
              </div>
            </div>

            {error && (
              <p className="text-xs font-medium text-rose-600 dark:text-rose-400 bg-rose-500/10 p-2.5 rounded-lg border border-rose-500/20">
                {error}
              </p>
            )}
          </div>

          <DialogFooter className="flex flex-row items-center justify-end gap-2 pt-2">
            <Button
              type="button"
              variant="outline"
              disabled={isSubmitting}
              onClick={onClose}
              className="text-xs"
            >
              Cancel
            </Button>
            <Button
              type="submit"
              disabled={isSubmitting}
              className={
                isApprove
                  ? "bg-emerald-600 hover:bg-emerald-700 text-white text-xs shadow-soft"
                  : "bg-rose-600 hover:bg-rose-700 text-white text-xs shadow-soft"
              }
            >
              {isSubmitting ? (
                <>
                  <Loader2 size={14} className="mr-1.5 animate-spin" />
                  Submitting…
                </>
              ) : isApprove ? (
                "Confirm Approval"
              ) : (
                "Confirm Rejection"
              )}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
