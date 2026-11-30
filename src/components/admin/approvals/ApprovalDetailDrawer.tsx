import React, { useState, useEffect, useCallback } from "react";
import {
  Sheet,
  SheetContent,
  SheetHeader,
  SheetTitle,
  SheetDescription,
} from "@/components/ui/sheet";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Button } from "@/components/ui/button";
import { Progress } from "@/components/ui/progress";
import { StatusPill } from "@/components/common/StatusPill";
import {
  Calendar,
  Clock,
  User,
  Briefcase,
  ExternalLink,
  CheckCircle2,
  XCircle,
  AlertTriangle,
  FileText,
  Download,
  Check,
  X,
  Loader2,
  ListTodo,
  History,
  ShieldCheck,
  ChevronRight,
  ArrowRight,
  CheckSquare,
} from "lucide-react";
import { type ApprovalItem, useApprovalDetail } from "@/services/admin";
import { downloadDocument } from "@/services/documents";
import { resolveAvatarUrl } from "@/lib/avatarUrl";
import { toast } from "sonner";
import { iconForKind, priorityBadge, agingBadge } from "./ApprovalTable";
import { Link } from "@tanstack/react-router";
import { cn } from "@/lib/utils";

function safeFormatDateTime(
  iso: string | number | Date | null | undefined,
  fallback = "—",
): string {
  if (!iso) return fallback;
  try {
    const d = new Date(iso);
    if (isNaN(d.getTime())) return fallback;
    return new Intl.DateTimeFormat("en-IN", {
      timeZone: "Asia/Kolkata",
      dateStyle: "medium",
      timeStyle: "short",
    }).format(d);
  } catch {
    return fallback;
  }
}

function safeFormatDateOnly(
  iso: string | number | Date | null | undefined,
  fallback = "—",
): string {
  if (!iso) return fallback;
  try {
    const d = new Date(iso);
    if (isNaN(d.getTime())) return fallback;
    return new Intl.DateTimeFormat("en-IN", {
      timeZone: "Asia/Kolkata",
      dateStyle: "medium",
    }).format(d);
  } catch {
    return fallback;
  }
}

interface ApprovalDetailDrawerProps {
  item: ApprovalItem | null;
  isOpen: boolean;
  onClose: () => void;
  onApprove: (item: ApprovalItem) => void;
  onReject: (item: ApprovalItem) => void;
  isProcessing?: boolean;
}

export function ApprovalDetailDrawer({
  item: initialItem,
  isOpen,
  onClose,
  onApprove,
  onReject,
  isProcessing = false,
}: ApprovalDetailDrawerProps) {
  // ── Stable Hooks (MUST be called unconditionally on EVERY render) ─────────
  const [activeTab, setActiveTab] = useState<string>("overview");
  const [downloadingDocId, setDownloadingDocId] = useState<string | null>(null);

  // Fetch full details by ID when drawer is open
  const approvalId = initialItem?._id;
  const {
    data: detailData,
    isLoading: isDetailLoading,
    isError: isDetailError,
    refetch: refetchDetail,
  } = useApprovalDetail(approvalId, { enabled: isOpen && Boolean(approvalId) });

  // Reset tab & download state when selected item or drawer state changes
  useEffect(() => {
    if (isOpen) {
      setActiveTab("overview");
      setDownloadingDocId(null);
    }
  }, [isOpen, approvalId]);

  const handleDownloadDoc = useCallback(async (docId: string, name?: string) => {
    setDownloadingDocId(docId);
    try {
      await downloadDocument(docId);
      toast.success(`Downloaded ${name || "document"}`);
    } catch (err) {
      console.error("Download failed:", err);
      toast.error("Failed to download document");
    } finally {
      setDownloadingDocId(null);
    }
  }, []);

  // ── Derived data ──────────────────────────────────────────────────────────
  const item = detailData?.approval || initialItem;

  // ── Conditional UI returns (ALL hooks have executed above) ────────────────
  if (!item && !isDetailLoading && !isDetailError) return null;

  if (!item && isDetailLoading) {
    return (
      <Sheet open={isOpen} onOpenChange={(open) => !open && onClose()}>
        <SheetContent
          side="right"
          className="w-full sm:max-w-xl md:max-w-2xl p-6 flex flex-col items-center justify-center bg-card border-l border-border shadow-2xl z-50"
        >
          <Loader2 className="size-8 animate-spin text-primary mb-3" />
          <p className="text-sm font-medium text-foreground">Loading approval details…</p>
          <p className="text-xs text-muted-foreground mt-1">
            Retrieving request history and assignments
          </p>
        </SheetContent>
      </Sheet>
    );
  }

  if (!item && isDetailError) {
    return (
      <Sheet open={isOpen} onOpenChange={(open) => !open && onClose()}>
        <SheetContent
          side="right"
          className="w-full sm:max-w-xl md:max-w-2xl p-6 flex flex-col items-center justify-center bg-card border-l border-border shadow-2xl z-50"
        >
          <AlertTriangle className="size-8 text-destructive mb-3" />
          <p className="text-sm font-medium text-foreground">Failed to load approval details</p>
          <p className="text-xs text-muted-foreground mt-1 mb-4">
            The approval record could not be retrieved from the server.
          </p>
          <div className="flex items-center gap-2">
            <Button variant="outline" size="sm" onClick={() => refetchDetail()}>
              Retry
            </Button>
            <Button variant="ghost" size="sm" onClick={onClose}>
              Close
            </Button>
          </div>
        </SheetContent>
      </Sheet>
    );
  }

  if (!item) return null;

  const Icon = iconForKind(item.kind);
  const priorityInfo = priorityBadge(item.priority);
  const agingInfo = agingBadge(item.agingLabel, item.status);
  const displayStatus = item.status || "pending";

  const task = item.taskDetails;
  const doc = item.documentDetails;
  const req = item.requestDetails;
  const isDelete = item.kind?.toLowerCase().includes("delete") || (req?.type && req.type.includes("delete"));
  const isReassign = item.kind?.toLowerCase().includes("reassign") || (req?.type && req.type.includes("reassign"));
  const isCompletion = item.kind?.toLowerCase().includes("completion") || (req?.type && req.type.includes("completion"));

  const caseData =
    task?.case ||
    (task as any)?.caseId ||
    doc?.case ||
    (doc as any)?.caseId ||
    item.caseDetails ||
    (req as any)?.case;
  const clientData =
    item.client ||
    (item.clientName ? { name: item.clientName } : null) ||
    task?.client ||
    (task as any)?.clientId ||
    doc?.client ||
    (doc as any)?.clientId ||
    (item.caseDetails as any)?.client ||
    (req as any)?.client;

  interface AttachedDoc {
    _id: string;
    name: string;
    originalName?: string;
    size?: number;
    sizeFormatted?: string;
    mimeType?: string;
    state?: string;
    createdAt?: string;
    task?: { _id: string; title: string; status?: string } | null;
  }

  const allDocs: AttachedDoc[] = (
    doc
      ? [doc]
      : task?.documents && task.documents.length > 0
        ? task.documents
        : item.documents || []
  ) as AttachedDoc[];

  // Subtask statistics
  const totalSubtasks = task?.checklist?.length ?? 0;
  const doneSubtasks = task?.checklist?.filter((c: any) => c.done).length ?? 0;
  const subtaskProgress = totalSubtasks > 0 ? Math.round((doneSubtasks / totalSubtasks) * 100) : 0;

  const formattedDate = safeFormatDateTime(item.submittedAt || item.when);
  const formattedAssignedDate = safeFormatDateTime(item.assignedAt);

  return (
    <Sheet open={isOpen} onOpenChange={(open) => !open && onClose()}>
      <SheetContent
        side="right"
        className="w-full sm:max-w-xl md:max-w-2xl p-0 flex flex-col bg-card border-l border-border shadow-2xl z-50 overflow-hidden"
      >
        {/* Drawer Header */}
        <div className="p-5 sm:p-6 border-b border-border bg-card/60 backdrop-blur-sm shrink-0">
          <div className="flex flex-wrap items-center justify-between gap-2 mb-2.5">
            <div className="flex items-center gap-2">
              <span className="inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-semibold bg-primary/10 text-primary border border-primary/20">
                {item.kind}
              </span>
              <span
                className={cn(
                  "inline-flex items-center px-2 py-0.5 rounded-md text-[11px] font-medium border",
                  priorityInfo.className,
                )}
              >
                {priorityInfo.label}
              </span>
            </div>
            <div>
              {displayStatus === "pending" ? (
                <StatusPill tone="warning">Pending Review</StatusPill>
              ) : displayStatus === "approved" ? (
                <StatusPill tone="success">Approved & Completed</StatusPill>
              ) : (
                <StatusPill tone="danger">Changes Requested</StatusPill>
              )}
            </div>
          </div>

          <SheetTitle className="text-lg sm:text-xl font-bold text-foreground tracking-tight leading-snug">
            {item.title}
          </SheetTitle>

          <SheetDescription className="text-xs text-muted-foreground mt-1 flex flex-wrap items-center gap-3">
            <span className="flex items-center gap-1">
              <Clock size={13} className="text-muted-foreground/80" />
              {formattedDate}
            </span>
            <span>•</span>
            <span
              className={cn(
                "text-[10px] px-1.5 py-0.2 rounded border font-medium",
                agingInfo.className,
              )}
            >
              {agingInfo.label}
            </span>
            {item._id && (
              <>
                <span>•</span>
                <span className="font-mono text-[11px] text-muted-foreground/70">
                  ID: {item._id.slice(0, 16)}…
                </span>
              </>
            )}
          </SheetDescription>
        </div>

        {/* Navigation Tabs */}
        <Tabs
          value={activeTab}
          onValueChange={setActiveTab}
          className="flex-1 flex flex-col min-h-0"
        >
          <div className="px-5 border-b border-border bg-muted/20 shrink-0">
            <TabsList className="bg-transparent p-0 h-10 gap-4">
              <TabsTrigger
                value="overview"
                className="data-[state=active]:bg-transparent data-[state=active]:border-b-2 data-[state=active]:border-primary data-[state=active]:shadow-none rounded-none px-1 text-xs font-semibold text-muted-foreground hover:text-foreground"
              >
                Overview
              </TabsTrigger>
              {totalSubtasks > 0 && (
                <TabsTrigger
                  value="subtasks"
                  className="data-[state=active]:bg-transparent data-[state=active]:border-b-2 data-[state=active]:border-primary data-[state=active]:shadow-none rounded-none px-1 text-xs font-semibold text-muted-foreground hover:text-foreground flex items-center gap-1.5"
                >
                  Subtasks
                  <span className="size-4 rounded-full bg-primary/10 text-primary text-[10px] font-bold grid place-items-center">
                    {totalSubtasks}
                  </span>
                </TabsTrigger>
              )}
              <TabsTrigger
                value="documents"
                className="data-[state=active]:bg-transparent data-[state=active]:border-b-2 data-[state=active]:border-primary data-[state=active]:shadow-none rounded-none px-1 text-xs font-semibold text-muted-foreground hover:text-foreground flex items-center gap-1.5"
              >
                Documents
                {allDocs.length > 0 && (
                  <span className="size-4 rounded-full bg-primary/10 text-primary text-[10px] font-bold grid place-items-center">
                    {allDocs.length}
                  </span>
                )}
              </TabsTrigger>
              <TabsTrigger
                value="activity"
                className="data-[state=active]:bg-transparent data-[state=active]:border-b-2 data-[state=active]:border-primary data-[state=active]:shadow-none rounded-none px-1 text-xs font-semibold text-muted-foreground hover:text-foreground"
              >
                Activity
              </TabsTrigger>
            </TabsList>
          </div>

          <div className="flex-1 overflow-y-auto p-5 sm:p-6 space-y-6">
            {/* OVERVIEW TAB */}
            <TabsContent value="overview" className="mt-0 space-y-5">
              {/* Deletion Request Highlight Box */}
              {isDelete && (
                <div className="rounded-xl border border-rose-500/40 bg-rose-500/10 p-4 space-y-2">
                  <div className="flex items-center gap-2 font-bold text-rose-700 dark:text-rose-300 text-sm">
                    <AlertTriangle size={18} className="text-rose-600" />
                    <span>Deletion Authorization Required</span>
                  </div>
                  <p className="text-xs text-rose-900 dark:text-rose-100 leading-relaxed">
                    An employee has submitted this {item.category === "cases" ? "case" : "task"} for permanent deletion / archiving.
                  </p>
                  {(req?.reason || item.rejectionReason) && (
                    <div className="bg-background/80 p-3 rounded-lg border border-rose-500/20 text-xs text-foreground">
                      <span className="font-semibold text-rose-600 dark:text-rose-400 block mb-1">
                        Reason Stated by Requester:
                      </span>
                      <p className="italic">"{req?.reason || item.rejectionReason}"</p>
                    </div>
                  )}
                </div>
              )}

              {/* Reassignment Highlight Box */}
              {isReassign && (
                <div className="rounded-xl border border-amber-500/40 bg-amber-500/10 p-4 space-y-2">
                  <div className="flex items-center gap-2 font-bold text-amber-700 dark:text-amber-300 text-sm">
                    <ArrowRight size={18} className="text-amber-600" />
                    <span>Work Reassignment Request</span>
                  </div>
                  <p className="text-xs text-amber-900 dark:text-amber-100 leading-relaxed">
                    Request to transfer ownership of this work to <strong>{item.assignedTo?.name || "new assignee"}</strong>.
                  </p>
                  {req?.reason && (
                    <div className="bg-background/80 p-3 rounded-lg border border-amber-500/20 text-xs text-foreground">
                      <span className="font-semibold text-amber-600 dark:text-amber-400 block mb-1">
                        Reason Provided:
                      </span>
                      <p className="italic">"{req.reason}"</p>
                    </div>
                  )}
                </div>
              )}

              {/* Prior Rejection / Changes Requested Notice */}
              {item.rejectionReason && (
                <div className="rounded-xl border border-rose-500/30 bg-rose-500/10 p-4 text-xs space-y-1.5">
                  <div className="flex items-center gap-1.5 font-semibold text-rose-700 dark:text-rose-300">
                    <AlertTriangle size={15} />
                    <span>Previous Feedback / Changes Requested</span>
                  </div>
                  <p className="text-rose-900 dark:text-rose-100 italic bg-background/50 p-2.5 rounded-lg border border-rose-500/20">
                    "{item.rejectionReason}"
                  </p>
                  {item.reviewedBy?.name && (
                    <p className="text-[11px] text-rose-600 dark:text-rose-400">
                      Returned by {item.reviewedBy.name}
                    </p>
                  )}
                </div>
              )}

              {/* Description / Context */}
              <div className="space-y-1.5">
                <h4 className="text-xs font-semibold text-muted-foreground uppercase tracking-wider">
                  Request Context
                </h4>
                <div className="p-3.5 rounded-xl border border-border/80 bg-muted/30 text-sm text-foreground">
                  <p className="whitespace-pre-wrap leading-relaxed">
                    {task?.description ||
                      req?.reason ||
                      item.context ||
                      "No additional description provided."}
                  </p>
                </div>
              </div>

              {/* People Involved Grid */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                {/* 1. Submitted By */}
                <div className="p-3.5 rounded-xl border border-border/80 bg-muted/20 space-y-1">
                  <div className="flex items-center justify-between">
                    <span className="text-[11px] font-medium text-muted-foreground uppercase tracking-wider">
                      Submitted By
                    </span>
                    <span className="text-[10px] text-muted-foreground font-mono">
                      {formattedDate}
                    </span>
                  </div>
                  <div className="flex items-center gap-2.5 pt-1">
                    {resolveAvatarUrl(item.submittedBy?.avatarUrl) ? (
                      <img
                        src={resolveAvatarUrl(item.submittedBy?.avatarUrl)}
                        alt={item.submittedBy?.name || "User"}
                        className="size-8 rounded-full object-cover shrink-0"
                        onError={(e) => {
                          (e.currentTarget as HTMLElement).style.display = "none";
                        }}
                      />
                    ) : (
                      <div className="size-8 rounded-full bg-primary/10 text-primary grid place-items-center text-xs font-bold shrink-0">
                        {item.submittedBy?.name
                          ? item.submittedBy.name
                              .split(" ")
                              .map((w: string) => w[0])
                              .join("")
                              .slice(0, 2)
                              .toUpperCase()
                          : "U"}
                      </div>
                    )}
                    <div className="min-w-0">
                      <p
                        className="text-sm font-semibold text-foreground truncate"
                        title={item.submittedBy?.name}
                      >
                        {item.submittedBy?.name || "Staff Submitter"}
                      </p>
                      <p className="text-xs text-muted-foreground truncate capitalize">
                        {item.submittedBy?.role?.replace(/_/g, " ") ||
                          item.submittedBy?.email ||
                          "Staff"}
                      </p>
                    </div>
                  </div>
                </div>

                {/* 2. Assigned To */}
                <div className="p-3.5 rounded-xl border border-border/80 bg-muted/20 space-y-1">
                  <span className="text-[11px] font-medium text-muted-foreground uppercase tracking-wider">
                    Assigned To
                  </span>
                  <div className="flex items-center gap-2.5 pt-1">
                    <div className="size-8 rounded-full bg-blue-500/10 text-blue-600 grid place-items-center text-xs font-bold shrink-0">
                      {item.assignedTo?.name || task?.assignedTo?.name
                        ? (item.assignedTo?.name || task?.assignedTo?.name || "A")
                            .split(" ")
                            .map((w: string) => w[0])
                            .join("")
                            .slice(0, 2)
                            .toUpperCase()
                        : "A"}
                    </div>
                    <div className="min-w-0">
                      <p
                        className="text-sm font-semibold text-foreground truncate"
                        title={item.assignedTo?.name || task?.assignedTo?.name || "Unassigned"}
                      >
                        {item.assignedTo?.name ||
                          task?.assignedTo?.name ||
                          (item.kind === "Task Completion" ? "Unassigned" : "—")}
                      </p>
                      <p className="text-xs text-muted-foreground truncate capitalize">
                        {item.assignedTo?.role?.replace(/_/g, " ") ||
                          task?.assignedTo?.role?.replace(/_/g, " ") ||
                          "Assignee"}
                      </p>
                    </div>
                  </div>
                </div>

                {/* 3. Assigned By */}
                <div className="p-3.5 rounded-xl border border-border/80 bg-muted/20 space-y-1">
                  <span className="text-[11px] font-medium text-muted-foreground uppercase tracking-wider">
                    Assigned By
                  </span>
                  <div className="flex items-center gap-2.5 pt-1">
                    <div className="size-8 rounded-full bg-amber-500/10 text-amber-600 grid place-items-center text-xs font-bold shrink-0">
                      {item.assignedBy?.name || task?.assignedBy?.name
                        ? (item.assignedBy?.name || task?.assignedBy?.name || "B")
                            .split(" ")
                            .map((w: string) => w[0])
                            .join("")
                            .slice(0, 2)
                            .toUpperCase()
                        : "B"}
                    </div>
                    <div className="min-w-0">
                      <p
                        className="text-sm font-semibold text-foreground truncate"
                        title={item.assignedBy?.name || task?.assignedBy?.name || "Unavailable"}
                      >
                        {item.assignedBy?.name ||
                          task?.assignedBy?.name ||
                          (item.kind === "Task Completion"
                            ? "Historical information unavailable"
                            : "—")}
                      </p>
                      <p className="text-xs text-muted-foreground truncate capitalize">
                        {item.assignedBy?.role?.replace(/_/g, " ") ||
                          task?.assignedBy?.role?.replace(/_/g, " ") ||
                          "Assigner"}
                      </p>
                    </div>
                  </div>
                </div>

                {/* 4. Assignment Date & Time */}
                <div className="p-3.5 rounded-xl border border-border/80 bg-muted/20 space-y-1">
                  <span className="text-[11px] font-medium text-muted-foreground uppercase tracking-wider">
                    Assignment Date & Time
                  </span>
                  <div className="flex items-center gap-2.5 pt-1">
                    <div className="size-8 rounded-full bg-purple-500/10 text-purple-600 grid place-items-center text-xs font-bold shrink-0">
                      <Clock size={16} />
                    </div>
                    <div className="min-w-0">
                      <p className="text-sm font-semibold text-foreground truncate">
                        {formattedAssignedDate !== "—"
                          ? formattedAssignedDate
                          : "Historical date unavailable"}
                      </p>
                      <p className="text-xs text-muted-foreground truncate">
                        {item.assignedAt
                          ? "Original assignment timestamp"
                          : "Not recorded in early records"}
                      </p>
                    </div>
                  </div>
                </div>
              </div>

              {/* Related Entity Links */}
              <div className="space-y-2 pt-1">
                <h4 className="text-xs font-semibold text-muted-foreground uppercase tracking-wider">
                  Associated Records
                </h4>

                <div className="space-y-2">
                  {/* Task Card (if task details available) */}
                  {task && (
                    <div className="flex items-center justify-between p-3 rounded-xl border border-border/80 bg-card text-xs">
                      <div className="flex items-center gap-2.5 min-w-0">
                        <span className="grid size-7 place-items-center rounded-lg bg-blue-500/10 text-blue-600 shrink-0">
                          <CheckSquare size={14} />
                        </span>
                        <div className="min-w-0">
                          <span className="font-semibold text-foreground truncate block">
                            {task.title}
                          </span>
                          <span className="text-[11px] text-muted-foreground">
                            Task Priority: {task.priority || "Medium"} · Status: {task.status || "Pending"}
                          </span>
                        </div>
                      </div>
                    </div>
                  )}

                  {/* Case Card */}
                  {caseData && (caseData.number || caseData.title) ? (
                    caseData._id && String(caseData._id).length >= 12 ? (
                      <Link
                        to="/cases/$caseId"
                        params={{ caseId: String(caseData._id) }}
                        className="group flex items-center justify-between p-3 rounded-xl border border-border/80 bg-card hover:border-primary/40 hover:bg-muted/30 transition-all text-xs"
                      >
                        <div className="flex items-center gap-2.5 min-w-0">
                          <span className="grid size-7 place-items-center rounded-lg bg-blue-500/10 text-blue-600 shrink-0">
                            <Briefcase size={14} />
                          </span>
                          <div className="min-w-0">
                            <span className="font-semibold text-foreground group-hover:text-primary transition-colors truncate block">
                              {caseData.number ? `${caseData.number} — ` : ""}{caseData.title}
                            </span>
                            <span className="text-[11px] text-muted-foreground">
                              Click to open case dossier
                            </span>
                          </div>
                        </div>
                        <ExternalLink
                          size={14}
                          className="text-muted-foreground group-hover:text-primary shrink-0"
                        />
                      </Link>
                    ) : (
                      <div className="flex items-center justify-between p-3 rounded-xl border border-border/80 bg-card text-xs">
                        <div className="flex items-center gap-2.5 min-w-0">
                          <span className="grid size-7 place-items-center rounded-lg bg-blue-500/10 text-blue-600 shrink-0">
                            <Briefcase size={14} />
                          </span>
                          <div className="min-w-0">
                            <span className="font-semibold text-foreground truncate block">
                              {caseData.number ? `${caseData.number} — ` : ""}{caseData.title}
                            </span>
                            <span className="text-[11px] text-muted-foreground">
                              Associated Case Record
                            </span>
                          </div>
                        </div>
                      </div>
                    )
                  ) : null}

                  {/* Client Card */}
                  {clientData && clientData.name ? (
                    clientData._id && String(clientData._id).length >= 12 ? (
                      <Link
                        to="/clients/$clientId"
                        params={{ clientId: String(clientData._id) }}
                        className="group flex items-center justify-between p-3 rounded-xl border border-border/80 bg-card hover:border-primary/40 hover:bg-muted/30 transition-all text-xs"
                      >
                        <div className="flex items-center gap-2.5 min-w-0">
                          <span className="grid size-7 place-items-center rounded-lg bg-emerald-500/10 text-emerald-600 shrink-0">
                            <User size={14} />
                          </span>
                          <div className="min-w-0">
                            <span className="font-semibold text-foreground group-hover:text-primary transition-colors truncate block">
                              {clientData.name}
                            </span>
                            {"phone" in clientData && clientData.phone ? (
                              <span className="text-[11px] text-muted-foreground">
                                {clientData.phone}
                              </span>
                            ) : null}
                          </div>
                        </div>
                        <ExternalLink
                          size={14}
                          className="text-muted-foreground group-hover:text-primary shrink-0"
                        />
                      </Link>
                    ) : (
                      <div className="flex items-center justify-between p-3 rounded-xl border border-border/80 bg-card text-xs">
                        <div className="flex items-center gap-2.5 min-w-0">
                          <span className="grid size-7 place-items-center rounded-lg bg-emerald-500/10 text-emerald-600 shrink-0">
                            <User size={14} />
                          </span>
                          <div className="min-w-0">
                            <span className="font-semibold text-foreground truncate block">
                              {clientData.name}
                            </span>
                            {"phone" in clientData && clientData.phone ? (
                              <span className="text-[11px] text-muted-foreground">
                                {clientData.phone}
                              </span>
                            ) : null}
                          </div>
                        </div>
                      </div>
                    )
                  ) : null}

                  {doc?.task && (
                    <div className="flex items-center justify-between p-3 rounded-xl border border-border/80 bg-card text-xs">
                      <div className="flex items-center gap-2.5 min-w-0">
                        <span className="grid size-7 place-items-center rounded-lg bg-amber-500/10 text-amber-600 shrink-0">
                          <CheckSquare size={14} />
                        </span>
                        <div className="min-w-0">
                          <span className="font-semibold text-foreground truncate block">
                            Task: {doc.task.title}
                          </span>
                          <span className="text-[11px] text-muted-foreground capitalize">
                            Status: {doc.task.status?.replace(/_/g, " ") || "Active"}
                          </span>
                        </div>
                      </div>
                    </div>
                  )}
                </div>
              </div>

              {/* Task Details Metadata if Task */}
              {task && (
                <div className="p-4 rounded-xl border border-border/80 bg-muted/20 space-y-2.5 text-xs">
                  <div className="flex items-center justify-between">
                    <span className="text-muted-foreground">Category:</span>
                    <span className="font-medium text-foreground">
                      {[task.mainCategory, task.category, task.subCategory]
                        .filter(Boolean)
                        .join(" › ") ||
                        task.category ||
                        "General Legal Work"}
                    </span>
                  </div>
                  {task.deadline && (
                    <div className="flex items-center justify-between">
                      <span className="text-muted-foreground">Deadline:</span>
                      <span className="font-medium text-foreground">
                        {safeFormatDateOnly(task.deadline)}
                      </span>
                    </div>
                  )}
                  {task.completedAt && (
                    <div className="flex items-center justify-between">
                      <span className="text-muted-foreground">Completed At:</span>
                      <span className="font-medium text-emerald-600 dark:text-emerald-400">
                        {safeFormatDateTime(task.completedAt)}
                      </span>
                    </div>
                  )}
                </div>
              )}
            </TabsContent>

            {/* SUBTASKS TAB */}
            {totalSubtasks > 0 && (
              <TabsContent value="subtasks" className="mt-0 space-y-5">
                <div className="p-4 rounded-xl border border-border/80 bg-muted/20 space-y-2">
                  <div className="flex items-center justify-between text-xs">
                    <span className="font-semibold text-foreground">Completion Progress</span>
                    <span className="font-bold text-primary">
                      {doneSubtasks} / {totalSubtasks} done ({subtaskProgress}%)
                    </span>
                  </div>
                  <Progress value={subtaskProgress} className="h-2" />
                </div>

                <div className="space-y-2">
                  <h4 className="text-xs font-semibold text-muted-foreground uppercase tracking-wider">
                    Checklist Items
                  </h4>
                  <div className="space-y-2">
                    {task?.checklist?.map((item: any, idx: number) => (
                      <div
                        key={item._id || item.id || idx}
                        className={cn(
                          "flex items-start gap-3 p-3 rounded-xl border transition-all text-xs",
                          item.done
                            ? "border-emerald-500/30 bg-emerald-500/5 text-foreground"
                            : "border-border/80 bg-card text-muted-foreground",
                        )}
                      >
                        <span
                          className={cn(
                            "grid size-5 rounded shrink-0 place-items-center mt-0.5",
                            item.done
                              ? "bg-emerald-600 text-white"
                              : "border border-border bg-background",
                          )}
                        >
                          {item.done && <Check size={12} strokeWidth={3} />}
                        </span>
                        <div className="min-w-0 flex-1">
                          <p
                            className={cn(
                              "font-medium",
                              item.done && "line-through text-muted-foreground",
                            )}
                          >
                            {item.text}
                          </p>
                          {item.remarks && (
                            <p className="text-[11px] text-muted-foreground italic mt-0.5">
                              Note: {item.remarks}
                            </p>
                          )}
                        </div>
                        <span
                          className={cn(
                            "text-[10px] font-semibold px-2 py-0.5 rounded-full shrink-0",
                            item.done
                              ? "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300"
                              : "bg-amber-500/15 text-amber-700 dark:text-amber-300",
                          )}
                        >
                          {item.done ? "Done" : "Pending"}
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
              </TabsContent>
            )}

            {/* DOCUMENTS TAB */}
            <TabsContent value="documents" className="mt-0 space-y-4">
              {allDocs.length > 0 ? (
                <div className="space-y-3">
                  {allDocs.map((d) => {
                    const docState = (d.state || "Pending").toLowerCase();
                    const stateTone: "success" | "danger" | "warning" =
                      docState === "approved"
                        ? "success"
                        : docState === "rejected"
                          ? "danger"
                          : "warning";
                    const stateLabel =
                      docState === "approved"
                        ? "Approved"
                        : docState === "rejected"
                          ? "Rejected"
                          : "Pending Review";
                    return (
                      <div
                        key={d._id}
                        className="p-4 rounded-xl border border-border/80 bg-card shadow-soft space-y-3"
                      >
                        <div className="flex items-start gap-3">
                          <span className="grid size-10 place-items-center rounded-lg bg-primary/10 text-primary shrink-0">
                            <FileText size={20} />
                          </span>
                          <div className="min-w-0 flex-1">
                            <h4
                              className="font-semibold text-sm text-foreground truncate"
                              title={d.name}
                            >
                              {d.name}
                            </h4>
                            <p className="text-xs text-muted-foreground mt-0.5">
                              {d.sizeFormatted || "Document"} • {d.mimeType || "application/pdf"}
                              {d.createdAt && ` • ${safeFormatDateOnly(d.createdAt)}`}
                            </p>
                            {d.task?.title && (
                              <p className="text-[11px] text-primary/80 mt-1 font-medium truncate">
                                Attached to task: {d.task.title}
                              </p>
                            )}
                          </div>
                        </div>

                        <div className="pt-2 border-t border-border/60 flex items-center justify-between">
                          <StatusPill tone={stateTone}>{stateLabel}</StatusPill>
                          <Button
                            type="button"
                            size="sm"
                            disabled={downloadingDocId === d._id}
                            onClick={() => handleDownloadDoc(d._id, d.name)}
                            className="inline-flex items-center gap-1.5 px-3 py-1.5 h-8 rounded-lg text-xs font-semibold bg-primary text-primary-foreground hover:bg-primary/90 shadow-soft transition-colors"
                          >
                            {downloadingDocId === d._id ? (
                              <Loader2 size={13} className="animate-spin" />
                            ) : (
                              <Download size={13} />
                            )}
                            Download file
                          </Button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              ) : (
                <div className="p-8 rounded-xl border border-dashed border-border text-center space-y-2">
                  <FileText size={32} className="mx-auto text-muted-foreground/40" />
                  <p className="text-xs font-medium text-muted-foreground">
                    No dedicated document upload attached to this request.
                  </p>
                  {caseData?._id && (
                    <Link
                      to="/cases/$caseId"
                      params={{ caseId: caseData._id }}
                      className="text-xs text-primary hover:underline inline-flex items-center gap-1 mt-1"
                    >
                      Inspect case documents <ArrowRight size={12} />
                    </Link>
                  )}
                </div>
              )}
            </TabsContent>

            {/* ACTIVITY TAB */}
            <TabsContent value="activity" className="mt-0 space-y-4">
              <div className="space-y-3">
                <div className="flex items-start gap-3 p-3 rounded-xl border border-border/60 bg-muted/20 text-xs">
                  <span className="grid size-7 place-items-center rounded-full bg-blue-500/10 text-blue-600 shrink-0 mt-0.5">
                    <Calendar size={13} />
                  </span>
                  <div>
                    <p className="font-semibold text-foreground">Request Submitted</p>
                    <p className="text-muted-foreground text-[11px] mt-0.5">
                      Submitted on {formattedDate} by {item.submittedBy?.name || "Employee"}
                    </p>
                  </div>
                </div>

                {task?.assignmentHistory && task.assignmentHistory.length > 0 ? (
                  task.assignmentHistory.map((hist: any, idx: number) => {
                    const fromName = hist.fromUser?.name;
                    const toName = hist.toUser?.name;
                    const assignerName = hist.assignedBy?.name;
                    return (
                      <div
                        key={idx}
                        className="flex items-start gap-3 p-3 rounded-xl border border-border/60 bg-muted/20 text-xs"
                      >
                        <span className="grid size-7 place-items-center rounded-full bg-primary/10 text-primary shrink-0 mt-0.5">
                          <ArrowRight size={13} />
                        </span>
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center justify-between gap-2">
                            <p className="font-semibold text-foreground capitalize">
                              {hist.action || "Task Assignment"}
                            </p>
                            <span className="text-[10px] text-muted-foreground font-mono">
                              {safeFormatDateTime(hist.timestamp)}
                            </span>
                          </div>
                          <p className="text-muted-foreground text-xs mt-0.5">
                            {toName ? (
                              <>
                                Assigned to <strong className="text-foreground">{toName}</strong>
                                {fromName ? ` (previously ${fromName})` : ""}
                                {assignerName ? ` by ${assignerName}` : ""}
                              </>
                            ) : (
                              hist.note || "Assignment logged"
                            )}
                          </p>
                          {hist.note && toName && (
                            <p className="text-muted-foreground text-[11px] mt-0.5 italic">
                              "{hist.note}"
                            </p>
                          )}
                        </div>
                      </div>
                    );
                  })
                ) : (
                  <div className="p-3 rounded-xl border border-dashed border-border/70 text-xs text-muted-foreground">
                    <p>
                      Current assignment:{" "}
                      <strong className="text-foreground">
                        {item.assignedTo?.name || task?.assignedTo?.name || "Unassigned"}
                      </strong>
                      {item.assignedBy?.name ? ` by ${item.assignedBy.name}` : ""}
                      {formattedAssignedDate !== "—" ? ` on ${formattedAssignedDate}` : ""}
                    </p>
                  </div>
                )}

                {task?.remarks?.map((rem: any, idx: number) => (
                  <div
                    key={rem._id || idx}
                    className="flex items-start gap-3 p-3 rounded-xl border border-border/60 bg-muted/20 text-xs"
                  >
                    <span className="grid size-7 place-items-center rounded-full bg-purple-500/10 text-purple-600 shrink-0 mt-0.5">
                      <History size={13} />
                    </span>
                    <div>
                      <p className="font-semibold text-foreground">{rem.author || "Comment"}</p>
                      <p className="text-muted-foreground text-[11px] mt-0.5">{rem.text}</p>
                      <p className="text-muted-foreground text-[10px] mt-1">
                        {safeFormatDateTime(rem.createdAt)}
                      </p>
                    </div>
                  </div>
                ))}

                {item.reviewedAt && (
                  <div className="flex items-start gap-3 p-3 rounded-xl border border-emerald-500/30 bg-emerald-500/10 text-xs">
                    <span className="grid size-7 place-items-center rounded-full bg-emerald-600 text-white shrink-0 mt-0.5">
                      <ShieldCheck size={13} />
                    </span>
                    <div>
                      <p className="font-semibold text-emerald-800 dark:text-emerald-200">
                        Administrative Decision Logged
                      </p>
                      <p className="text-emerald-700 dark:text-emerald-300 text-[11px] mt-0.5">
                        Status: <strong className="capitalize">{item.status}</strong> on{" "}
                        {safeFormatDateTime(item.reviewedAt)}
                      </p>
                    </div>
                  </div>
                )}
              </div>
            </TabsContent>
          </div>
        </Tabs>

        {/* Sticky Action Footer */}
        <div className="p-4 sm:p-5 border-t border-border bg-card/95 backdrop-blur-sm shrink-0 flex items-center justify-between gap-3">
          {displayStatus === "pending" ? (
            <>
              <Button
                variant="outline"
                disabled={isProcessing}
                onClick={() => onReject(item)}
                className="text-xs h-10 px-4 border-rose-500/40 text-rose-600 hover:text-rose-700 hover:bg-rose-500/10"
              >
                <X size={15} className="mr-1.5" />
                Reject / Request Changes
              </Button>
              <Button
                variant="default"
                disabled={isProcessing}
                onClick={() => onApprove(item)}
                className="text-xs h-10 px-5 bg-emerald-600 hover:bg-emerald-700 text-white shadow-soft"
              >
                {isProcessing ? (
                  <>
                    <Loader2 size={15} className="mr-1.5 animate-spin" />
                    Processing…
                  </>
                ) : (
                  <>
                    <Check size={15} className="mr-1.5" />
                    Approve & Sign Off
                  </>
                )}
              </Button>
            </>
          ) : (
            <div className="w-full flex items-center justify-between text-xs text-muted-foreground">
              <span className="flex items-center gap-1.5">
                {displayStatus === "approved" ? (
                  <CheckCircle2 size={16} className="text-emerald-600" />
                ) : (
                  <XCircle size={16} className="text-rose-600" />
                )}
                This request has been {displayStatus}.
              </span>
              <Button variant="ghost" size="sm" onClick={onClose} className="text-xs">
                Close
              </Button>
            </div>
          )}
        </div>
      </SheetContent>
    </Sheet>
  );
}
