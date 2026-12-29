import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { useState, useRef, useEffect } from "react";
import {
  Gavel,
  FileText,
  CheckSquare,
  StickyNote,
  History,
  Users,
  LayoutDashboard,
  Plus,
  Loader2,
  ChevronDown,
  Clock,
  Send,
  Check,
  X,
  UserPlus,
  Activity as ActivityIcon,
  CalendarDays,
  Edit3,
  Trash2,
  RotateCcw,
  Download,
  Eye,
  MoreHorizontal,
  FolderOpen,
  Share2,
  UserCheck,
} from "lucide-react";
import { openLocalPath } from "@/platform/localPath";
import { PageHeader } from "@/components/layout/PageHeader";
import { SectionCard } from "@/components/common/Surface";
import { StatusPill, toneForStatus } from "@/components/common/StatusPill";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";
import { Label } from "@/components/ui/label";
import { Progress } from "@/components/ui/progress";
import { formatSafeDate, formatSafeDateTime } from "@/lib/dates";
import {
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
} from "@/components/ui/dropdown-menu";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { MobileSectionNav } from "@/components/layout/MobileSectionNav";
import { RecordNavBar } from "@/components/common/RecordNavBar";
import { ErrorState } from "@/components/common/ErrorState";
import { StaleDataBanner } from "@/components/common/StaleDataBanner";
import {
  useCase,
  useUpdateCase,
  useDeleteCase,
  useAddCaseNote,
  useAddCaseParty,
  useRemoveCaseParty,
  useForwardCase,
  useReassignCase,
  useRequestCaseDeletion,
  useCompleteCase,
  useReopenCase,
  useCaseHearings,
  type CaseRecord,
  type CaseParty,
  type HearingRecord,
} from "@/services/cases";
import { useAuth } from "@/lib/auth";
import { useTasks, type TaskRecord } from "@/services/tasks";
import { useDocuments, downloadDocument } from "@/services/documents";
import { DocumentPreviewModal } from "@/components/documents/DocumentPreviewModal";
import { useClients } from "@/services/clients";
import { useEmployees } from "@/services/admin";
import { useCalendarEvents } from "@/services/calendar";
import { toast } from "sonner";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from "@/components/ui/dialog";
import { EditCaseDialog } from "@/components/cases/EditCaseDialog";
import { parseFlexibleDate, toSafeIso } from "@/lib/dates";
import { AddTaskDialog } from "@/components/tasks/AddTaskDialog";
import { TaskDetailDialog } from "@/components/tasks/TaskDetailDialog";
import { UploadDocumentDialog } from "@/components/documents/UploadDocumentDialog";

export const Route = createFileRoute("/_shell/cases/$caseId")({
  head: () => ({
    meta: [
      { title: "Case workspace · SS Associates Legal-Tech LLP" },
      {
        name: "description",
        content:
          "A single operating screen for a matter: hearings, documents, tasks, parties and timeline.",
      },
      { property: "og:title", content: "Case workspace · SS Associates Legal-Tech LLP" },
      {
        property: "og:description",
        content: "Hearings, documents, tasks, parties and timeline for one matter.",
      },
    ],
  }),
  component: CaseWorkspace,
});

const sections = [
  { id: "overview", label: "Overview", icon: LayoutDashboard },
  { id: "hearings", label: "Hearings", icon: Gavel },
  { id: "documents", label: "Documents", icon: FileText },
  { id: "tasks", label: "Tasks", icon: CheckSquare },
  { id: "notes", label: "Notes", icon: StickyNote },
  { id: "parties", label: "Parties", icon: Users },
  { id: "timeline", label: "Timeline", icon: History },
  { id: "activity", label: "Activity", icon: ActivityIcon },
] as const;

function formatDate(iso: string | null | undefined): string {
  if (!iso) return "Not scheduled";
  return formatSafeDate(iso, "Not scheduled");
}

function formatRelative(iso: string): string {
  const d = new Date(iso);
  const now = new Date();
  const diffMs = now.getTime() - d.getTime();
  const diffMin = Math.floor(diffMs / 60000);
  if (diffMin < 1) return "Just now";
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHrs = Math.floor(diffMin / 60);
  if (diffHrs < 24) return `${diffHrs}h ago`;
  const diffDays = Math.floor(diffHrs / 24);
  if (diffDays < 7) return `${diffDays}d ago`;
  return d.toLocaleDateString("en-IN", { day: "numeric", month: "short" });
}

// ---------------------------------------------------------------------------
// Sub-components
// ---------------------------------------------------------------------------

/** Inline status/priority/assigned editor dropdown */
function QuickEditDropdown({ record, caseId }: { record: CaseRecord; caseId: string }) {
  const [open, setOpen] = useState(false);
  const updateCase = useUpdateCase();

  const statuses = ["Active", "Urgent", "On Hold", "Closed"] as const;
  const priorities = ["High", "Medium", "Low"] as const;

  return (
    <div className="relative">
      <Button variant="outline" size="sm" className="rounded-md" onClick={() => setOpen(!open)}>
        <Edit3 size={14} strokeWidth={1.75} />
        Edit
        <ChevronDown size={14} strokeWidth={1.75} />
      </Button>
      {open && (
        <>
          <div className="fixed inset-0 z-10" onClick={() => setOpen(false)} />
          <div className="absolute right-0 z-20 mt-2 w-64 rounded-lg border border-border bg-card p-3 shadow-lift">
            {/* Status */}
            <p className="mb-2 text-caption font-semibold text-muted-foreground">Status</p>
            <div className="mb-3 flex gap-1">
              {statuses.map((s) => (
                <button
                  key={s}
                  onClick={() => {
                    updateCase.mutate({ id: caseId, data: { status: s } });
                    setOpen(false);
                  }}
                  disabled={updateCase.isPending}
                  className={`flex-1 rounded-sm px-2 py-1.5 text-caption font-medium transition-colors ${
                    record.status === s
                      ? "bg-primary/15 text-primary ring-1 ring-primary/30"
                      : "bg-muted text-muted-foreground hover:bg-accent"
                  }`}
                >
                  {s}
                </button>
              ))}
            </div>

            {/* Priority */}
            <p className="mb-2 text-caption font-semibold text-muted-foreground">Priority</p>
            <div className="flex gap-1">
              {priorities.map((p) => (
                <button
                  key={p}
                  onClick={() => {
                    updateCase.mutate({ id: caseId, data: { priority: p } });
                    setOpen(false);
                  }}
                  disabled={updateCase.isPending}
                  className={`flex-1 rounded-sm px-2 py-1.5 text-caption font-medium transition-colors ${
                    record.priority === p
                      ? "bg-primary/15 text-primary ring-1 ring-primary/30"
                      : "bg-muted text-muted-foreground hover:bg-accent"
                  }`}
                >
                  {p}
                </button>
              ))}
            </div>
          </div>
        </>
      )}
    </div>
  );
}

/** Add note form */
function AddNoteForm({ caseId }: { caseId: string }) {
  const [text, setText] = useState("");
  const addNote = useAddCaseNote();
  const inputRef = useRef<HTMLInputElement>(null);

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!text.trim() || addNote.isPending) return;
    addNote.mutate(
      { caseId, text: text.trim() },
      {
        onSuccess: () => {
          setText("");
          inputRef.current?.focus();
        },
      },
    );
  };

  return (
    <form onSubmit={handleSubmit} className="flex items-center gap-2">
      <Input
        ref={inputRef}
        value={text}
        onChange={(e) => setText(e.target.value)}
        placeholder="Write a case note…"
        className="h-10 flex-1 rounded-md"
      />
      <Button
        type="submit"
        size="sm"
        className="gradient-primary rounded-md text-primary-foreground"
        disabled={!text.trim() || addNote.isPending}
      >
        {addNote.isPending ? <Loader2 size={15} className="animate-spin" /> : <Send size={15} />}
      </Button>
    </form>
  );
}

function getPartyClientId(party: CaseParty | undefined): string | null {
  if (!party || !party.clientId) return null;
  if (typeof party.clientId === "object" && party.clientId !== null) {
    return (party.clientId as unknown as { _id?: string })._id?.toString() || null;
  }
  return typeof party.clientId === "string" ? party.clientId : null;
}

/** Add party form */
function AddPartyForm({ caseId }: { caseId: string }) {
  const [name, setName] = useState("");
  const [role, setRole] = useState("");
  const [type, setType] = useState<CaseParty["type"]>("client");
  const [selectedClientId, setSelectedClientId] = useState<string>("");
  const [show, setShow] = useState(false);
  const addParty = useAddCaseParty();
  const { data: clientsData } = useClients({ limit: "100" });

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim() || addParty.isPending) return;
    addParty.mutate(
      {
        caseId,
        party: {
          name: name.trim(),
          role: role.trim() || "Party",
          type,
          clientId: type === "client" && selectedClientId ? selectedClientId : undefined,
        },
      },
      {
        onSuccess: () => {
          setName("");
          setRole("");
          setSelectedClientId("");
          setShow(false);
        },
      },
    );
  };

  if (!show) {
    return (
      <Button variant="outline" size="sm" className="rounded-md" onClick={() => setShow(true)}>
        <UserPlus size={14} /> Add party
      </Button>
    );
  }

  return (
    <form onSubmit={handleSubmit} className="rounded-md border border-border bg-muted/30 p-4">
      <div className="grid gap-3 sm:grid-cols-2">
        <div className="space-y-1.5">
          <Label className="text-caption">Type</Label>
          <select
            value={type}
            onChange={(e) => {
              const newType = e.target.value as CaseParty["type"];
              setType(newType);
              if (newType !== "client") {
                setSelectedClientId("");
              }
            }}
            className="h-10 w-full rounded-md border border-border bg-card px-3 text-helper outline-none"
          >
            <option value="client">Client</option>
            <option value="sub_client">Sub-client</option>
            <option value="opposing_party">Opposing Party</option>
            <option value="counsel">Counsel</option>
            <option value="other">Other</option>
          </select>
        </div>
        <div className="space-y-1.5">
          <Label className="text-caption">Role</Label>
          <Input
            value={role}
            onChange={(e) => setRole(e.target.value)}
            placeholder="Plaintiff, Defendant…"
            className="h-10 rounded-md"
          />
        </div>

        {type === "client" && (
          <div className="space-y-1.5 sm:col-span-2">
            <Label className="text-caption text-muted-foreground">Link Client Profile</Label>
            <select
              value={selectedClientId}
              onChange={(e) => {
                const id = e.target.value;
                setSelectedClientId(id);
                const found = clientsData?.clients.find((c) => c._id === id);
                if (found) {
                  setName(found.name);
                }
              }}
              className="h-10 w-full rounded-md border border-border bg-card px-3 text-helper outline-none"
            >
              <option value="">— Select an existing client or enter name below —</option>
              {clientsData?.clients.map((c) => (
                <option key={c._id} value={c._id}>
                  {c.name} {c.phone ? `(${c.phone})` : ""}
                </option>
              ))}
            </select>
          </div>
        )}

        <div className="space-y-1.5 sm:col-span-2">
          <Label className="text-caption">Name *</Label>
          <Input
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="Party name"
            className="h-10 rounded-md"
          />
        </div>
      </div>
      <div className="mt-3 flex justify-end gap-2">
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="rounded-md"
          onClick={() => setShow(false)}
        >
          <X size={14} /> Cancel
        </Button>
        <Button
          type="submit"
          size="sm"
          className="gradient-primary rounded-md text-primary-foreground"
          disabled={!name.trim() || addParty.isPending}
        >
          {addParty.isPending ? (
            <Loader2 size={14} className="animate-spin" />
          ) : (
            <Check size={14} />
          )}{" "}
          Save
        </Button>
      </div>
    </form>
  );
}

// ---------------------------------------------------------------------------
// Main page
// ---------------------------------------------------------------------------

function CaseWorkspace() {
  const { caseId } = Route.useParams();
  const { data, isLoading, isError, error, refetch, isFetching } = useCase(caseId);
  const [active, setActive] = useState("overview");

  // Linked data — queried only when tab is active
  const { data: docsData } = useDocuments({ caseId });
  const { data: tasksData } = useTasks({ caseId });
  const { data: hearingsData } = useCalendarEvents({
    start: "1970-01-01",
    end: "2099-12-31",
    caseId,
  });
  const { data: hearingHistoryData } = useCaseHearings(caseId);
  const hearingHistory = hearingHistoryData?.hearings ?? [];
  const navigate = useNavigate();
  const updateCase = useUpdateCase();
  const deleteCase = useDeleteCase();
  const forwardCase = useForwardCase();
  const reassignCase = useReassignCase();
  const { user } = useAuth();
  const isAdmin = user?.role === "admin";
  const requestCaseDeletion = useRequestCaseDeletion();
  const { data: empData } = useEmployees(undefined, { enabled: isAdmin || Boolean(user?.permissions?.employees) });
  const employees = empData?.employees ?? [];
  const [showEditDialog, setShowEditDialog] = useState(false);
  const [showDeleteConfirm, setShowDeleteConfirm] = useState(false);
  const [showRequestDeleteDialog, setShowRequestDeleteDialog] = useState(false);
  const [caseDeleteReason, setCaseDeleteReason] = useState("");
  const [showReopenConfirm, setShowReopenConfirm] = useState(false);
  const [showCompleteConfirm, setShowCompleteConfirm] = useState(false);
  const [completeNote, setCompleteNote] = useState("");
  const completeCase = useCompleteCase();
  const reopenCase = useReopenCase();
  const [showForwardDialog, setShowForwardDialog] = useState(false);
  const [showReassignDialog, setShowReassignDialog] = useState(false);
  const [targetUserId, setTargetUserId] = useState("");
  const [actionNote, setActionNote] = useState("");
  const [showAddTaskDialog, setShowAddTaskDialog] = useState(false);
  const [showUploadDocDialog, setShowUploadDocDialog] = useState(false);
  const [selectedTask, setSelectedTask] = useState<TaskRecord | null>(null);

  useEffect(() => {
    if (selectedTask?._id && tasksData?.tasks && tasksData.tasks.length > 0) {
      const updated = tasksData.tasks.find((t) => t._id === selectedTask._id);
      if (updated && updated !== selectedTask) {
        setSelectedTask(updated);
      }
    }
  }, [tasksData?.tasks, selectedTask?._id]);
  const [isDeleting, setIsDeleting] = useState(false);
  const [previewDoc, setPreviewDoc] = useState<any | null>(null);
  const [partyToDelete, setPartyToDelete] = useState<CaseParty | null>(null);
  const removeParty = useRemoveCaseParty();

  const [showHearingDialog, setShowHearingDialog] = useState(false);
  const [hearingDateInput, setHearingDateInput] = useState("");
  const [hearingRemarks, setHearingRemarks] = useState("");
  const [hearingStatus, setHearingStatus] = useState<"held" | "rescheduled" | "cancelled">("held");

  const openHearingDialog = () => {
    setHearingRemarks("");
    setHearingStatus("held");
    if (record?.nextHearing) {
      const d = parseFlexibleDate(record.nextHearing);
      if (d) {
        const pad = (n: number) => String(n).padStart(2, "0");
        setHearingDateInput(
          `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`,
        );
      } else {
        setHearingDateInput("");
      }
    } else {
      const tomorrow = new Date();
      tomorrow.setDate(tomorrow.getDate() + 1);
      tomorrow.setHours(10, 0, 0, 0);
      const pad = (n: number) => String(n).padStart(2, "0");
      setHearingDateInput(
        `${tomorrow.getFullYear()}-${pad(tomorrow.getMonth() + 1)}-${pad(tomorrow.getDate())}T${pad(tomorrow.getHours())}:${pad(tomorrow.getMinutes())}`,
      );
    }
    setShowHearingDialog(true);
  };

  const handleSaveHearing = (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    if (!hearingDateInput) {
      toast.error("Please pick a valid hearing date");
      return;
    }
    const iso = toSafeIso(hearingDateInput);
    if (!iso) {
      toast.error("Invalid hearing date format");
      return;
    }
    updateCase.mutate(
      {
        id: caseId,
        data: {
          nextHearing: iso,
          hearingRemarks: hearingRemarks.trim() || undefined,
          hearingStatus,
        } as any,
      },
      {
        onSuccess: () => {
          toast.success("Next hearing date saved and automatically marked on calendar!");
          setShowHearingDialog(false);
        },
        onError: (err: Error) => {
          toast.error(err.message || "Failed to update next hearing date");
        },
      },
    );
  };

  const handleClearHearing = () => {
    updateCase.mutate(
      { id: caseId, data: { nextHearing: null } },
      {
        onSuccess: () => {
          toast.success("Next hearing date cleared and removed from calendar");
          setShowHearingDialog(false);
        },
        onError: (err: Error) => {
          toast.error(err.message || "Failed to clear hearing date");
        },
      },
    );
  };

  const handleForwardCase = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!targetUserId) {
      toast.error("Please select a colleague to forward this matter to");
      return;
    }
    try {
      await forwardCase.mutateAsync({
        caseId,
        id: caseId,
        toUserId: targetUserId,
        note: actionNote.trim() || undefined,
      });
      toast.success("Case forwarded successfully");
      setShowForwardDialog(false);
      setTargetUserId("");
      setActionNote("");
    } catch (err: any) {
      toast.error(err?.response?.data?.message || "Failed to forward case");
    }
  };

  const handleReassignCase = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!targetUserId) {
      toast.error("Please select a member to assign");
      return;
    }
    try {
      await reassignCase.mutateAsync({
        caseId,
        id: caseId,
        toUserId: targetUserId,
        note: actionNote.trim() || undefined,
      });
      toast.success("Case reassigned successfully");
      setShowReassignDialog(false);
      setTargetUserId("");
      setActionNote("");
    } catch (err: any) {
      toast.error(err?.response?.data?.message || "Failed to reassign case");
    }
  };

  const handleDeleteCase = async () => {
    setIsDeleting(true);
    try {
      await deleteCase.mutateAsync({ id: caseId, permanent: true });
      navigate({ to: "/cases" });
    } catch (err) {
      console.error("Failed to delete case:", err);
      setIsDeleting(false);
    }
  };

  const handleReopenCase = async () => {
    try {
      await reopenCase.mutateAsync({ caseId });
      toast.success("Case reopened successfully and administrators notified.");
      setShowReopenConfirm(false);
    } catch (err: any) {
      toast.error(err?.message || "Failed to reopen case");
    }
  };

  const handleCompleteCase = async () => {
    try {
      const res = await completeCase.mutateAsync({
        caseId,
        note: completeNote.trim() || undefined,
      });
      if (res.pendingApproval) {
        toast.success("Case completion submitted for administrator approval.");
      } else {
        toast.success("Case and all associated tasks marked as completed.");
      }
      setShowCompleteConfirm(false);
      setCompleteNote("");
    } catch (err: any) {
      toast.error(err?.message || "Failed to complete case");
    }
  };

  if (isLoading) {
    return (
      <div className="flex min-h-[60vh] items-center justify-center">
        <div className="text-center">
          <Loader2 size={32} className="mx-auto animate-spin text-muted-foreground" />
          <p className="mt-4 text-helper text-muted-foreground">Loading case workspace…</p>
        </div>
      </div>
    );
  }

  if (!data) {
    const errStatus = (error as any)?.status;
    if (errStatus === 404) {
      return (
        <div className="flex min-h-[60vh] items-center justify-center p-4">
          <ErrorState
            variant="not-found"
            title="Case not found"
            description="This matter may have been deleted, archived, or moved."
            secondaryAction={{
              label: "← Back to cases",
              onClick: () => navigate({ to: "/cases" }),
            }}
          />
        </div>
      );
    }

    if (errStatus === 403) {
      return (
        <div className="flex min-h-[60vh] items-center justify-center p-4">
          <ErrorState
            variant="access-denied"
            title="Access denied"
            description="You do not have permission to view this case workspace."
            secondaryAction={{
              label: "← Back to cases",
              onClick: () => navigate({ to: "/cases" }),
            }}
          />
        </div>
      );
    }

    return (
      <div className="flex min-h-[60vh] items-center justify-center p-4">
        <ErrorState
          title="Couldn't load case workspace"
          description={
            error instanceof Error
              ? error.message
              : "We couldn't reach the server. Please check your connection."
          }
          onRetry={() => refetch()}
          isRetrying={isFetching}
          secondaryAction={{
            label: "← Back to cases",
            onClick: () => navigate({ to: "/cases" }),
          }}
        />
      </div>
    );
  }

  const record = data.case;
  const documents = docsData?.documents ?? [];
  const tasks = tasksData?.tasks ?? [];
  const hearings = (hearingsData?.events ?? []).filter((e) => e.type === "hearing");
  const primaryClientParty = record.parties?.find((p) => p.type === "client");
  const primaryClientId = getPartyClientId(primaryClientParty);

  return (
    <div>
      {isError && (
        <StaleDataBanner
          message="Could not refresh the latest case details from the server. Showing cached workspace."
          onRefresh={() => refetch()}
          isRefreshing={isFetching}
          className="mb-4"
        />
      )}
      <RecordNavBar
        fallbackTo="/cases"
        fallbackLabel="All Cases"
        newWindowRoute={`/cases/${caseId}`}
      />
      <PageHeader
        breadcrumb={[
          { label: "SS Associates", to: "/" },
          { label: "Cases", to: "/cases" },
          { label: record.number },
        ]}
        title={record.title}
        subtitle={
          <span className="flex flex-wrap items-center gap-1.5">
            {primaryClientParty ? (
              primaryClientId ? (
                <Link
                  to="/clients/$clientId"
                  params={{ clientId: primaryClientId }}
                  className="font-medium text-primary hover:underline"
                >
                  {primaryClientParty.name}
                </Link>
              ) : (
                <span>{primaryClientParty.name}</span>
              )
            ) : (
              <span>No client</span>
            )}
            <span>·</span>
            <span>
              {record.mainCategory
                ? `${record.mainCategory}${record.subCategory ? ` › ${record.subCategory}` : ""}`
                : record.category || record.practice || "General Legal"}
            </span>
            {(record.courtCaseId || record.countCaseNumber) && (
              <>
                <span>·</span>
                <span className="font-mono text-xs rounded bg-muted px-2 py-0.5 border border-border">
                  {record.courtCaseId || record.countCaseNumber}
                </span>
              </>
            )}
          </span>
        }
        actions={
          <div className="flex items-center gap-2">
            <Button
              variant="outline"
              className="rounded-md"
              onClick={() => setShowEditDialog(true)}
            >
              <Edit3 size={15} strokeWidth={1.75} />
              <span>Edit Case</span>
            </Button>
            <Button
              variant="outline"
              className="rounded-md"
              onClick={() => setShowForwardDialog(true)}
            >
              <Share2 size={15} strokeWidth={1.75} />
              <span>Forward</span>
            </Button>
            <Button
              variant="outline"
              className="rounded-md"
              onClick={() => setShowReassignDialog(true)}
            >
              <UserCheck size={15} strokeWidth={1.75} />
              <span>Reassign</span>
            </Button>
            {/* Desktop Full Actions */}
            <div className="hidden sm:flex items-center gap-2">
              <Button variant="outline" className="rounded-md" asChild>
                <Link to="/calendar">
                  <CalendarDays size={17} strokeWidth={1.75} /> View calendar
                </Link>
              </Button>
              {record.status === "Closed" ? (
                <Button
                  variant="default"
                  className="bg-emerald-600 hover:bg-emerald-700 text-white rounded-md gap-1.5 shadow-soft"
                  disabled={reopenCase.isPending}
                  onClick={() => setShowReopenConfirm(true)}
                >
                  <RotateCcw size={15} strokeWidth={1.75} />
                  Reopen Case
                </Button>
              ) : (
                <Button
                  variant="default"
                  className="bg-primary hover:bg-primary/90 text-primary-foreground rounded-md gap-1.5 shadow-soft"
                  disabled={completeCase.isPending}
                  onClick={() => setShowCompleteConfirm(true)}
                >
                  <CheckSquare size={15} strokeWidth={1.75} />
                  Complete Case
                </Button>
              )}
              {isAdmin ? (
                <Button
                  variant="outline"
                  className="rounded-md text-destructive hover:bg-destructive/10 hover:text-destructive hover:border-destructive/30"
                  onClick={() => setShowDeleteConfirm(true)}
                >
                  <Trash2 size={15} strokeWidth={1.75} />
                  Delete Case
                </Button>
              ) : (
                <Button
                  variant="outline"
                  className="rounded-md text-destructive hover:bg-destructive/10 hover:text-destructive hover:border-destructive/30"
                  onClick={() => setShowRequestDeleteDialog(true)}
                >
                  <Trash2 size={15} strokeWidth={1.75} />
                  Request Deletion
                </Button>
              )}
            </div>
            {/* Mobile Dropdown for Secondary Actions */}
            <div className="sm:hidden">
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button
                    variant="outline"
                    size="icon"
                    className="size-9 rounded-md"
                    aria-label="More options"
                  >
                    <MoreHorizontal size={17} />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end" className="w-48">
                  <DropdownMenuItem asChild>
                    <Link to="/calendar" className="flex items-center gap-2 w-full">
                      <CalendarDays size={15} />
                      <span>View calendar</span>
                    </Link>
                  </DropdownMenuItem>
                  {record.status === "Closed" ? (
                    <DropdownMenuItem
                      className="text-emerald-600 dark:text-emerald-400 font-medium"
                      onClick={() => setShowReopenConfirm(true)}
                    >
                      <RotateCcw size={15} />
                      <span>Reopen Case</span>
                    </DropdownMenuItem>
                  ) : (
                    <DropdownMenuItem
                      className="text-primary font-medium"
                      onClick={() => setShowCompleteConfirm(true)}
                    >
                      <CheckSquare size={15} />
                      <span>Complete Case</span>
                    </DropdownMenuItem>
                  )}
                  <DropdownMenuSeparator />
                  <DropdownMenuItem
                    className="text-destructive focus:bg-destructive/10 focus:text-destructive"
                    onClick={() =>
                      isAdmin ? setShowDeleteConfirm(true) : setShowRequestDeleteDialog(true)
                    }
                  >
                    <Trash2 size={15} className="mr-2" />
                    <span>{isAdmin ? "Delete Case" : "Request Deletion"}</span>
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            </div>
          </div>
        }
      />

      {/* Closed matter banner */}
      {record.status === "Closed" && (
        <div className="mb-6 flex flex-wrap items-center justify-between gap-4 rounded-lg border border-amber-500/30 bg-amber-500/10 p-4 text-amber-950 dark:text-amber-200">
          <div className="flex items-center gap-3">
            <span className="grid size-9 shrink-0 place-items-center rounded-full bg-amber-500/20 text-amber-600 dark:text-amber-400">
              <RotateCcw size={18} strokeWidth={2} />
            </span>
            <div>
              <p className="font-semibold">This matter is currently Marked as Closed</p>
              <p className="text-caption opacity-90">
                All records, hearings, notes, and documents remain safely preserved. You can edit
                any details or reopen the case at any time.
              </p>
            </div>
          </div>
          <Button
            size="sm"
            className="bg-emerald-600 hover:bg-emerald-700 text-white rounded-md gap-1.5 shadow-sm"
            disabled={reopenCase.isPending}
            onClick={handleReopenCase}
          >
            <RotateCcw size={14} strokeWidth={2} />
            Reopen This Case
          </Button>
        </div>
      )}

      {/* Pending completion approval banner */}
      {record.submittedForApprovalAt && record.status !== "Closed" && (
        <div className="mb-6 flex items-center justify-between gap-4 rounded-lg border border-primary/30 bg-primary/10 p-4 text-primary">
          <div className="flex items-center gap-3">
            <span className="grid size-9 shrink-0 place-items-center rounded-full bg-primary/20 text-primary">
              <Clock size={18} strokeWidth={2} />
            </span>
            <div>
              <p className="font-semibold">Case Completion Requested</p>
              <p className="text-caption opacity-90">
                An employee has marked this case as completed. Pending administrator verification
                and approval.
              </p>
            </div>
          </div>
        </div>
      )}

      {/* Hero card */}
      <div className="gradient-primary mb-6 rounded-xl sm:rounded-2xl p-4 sm:p-6 text-primary-foreground shadow-lift">
        <div className="grid gap-3.5 sm:gap-6 grid-cols-2 sm:grid-cols-4">
          {[
            ["Status", record.status],
            ["Priority", record.priority],
            ["Category", record.category || record.practice || "General Legal"],
            [
              "Assigned To",
              record.assignedUsers && record.assignedUsers.length > 0
                ? record.assignedUsers.map((u) => u.name).join(", ")
                : (record.assignedTo?.name ?? "Unassigned"),
            ],
          ].map(([label, value]) => (
            <div key={label} className="min-w-0">
              <p className="text-[11px] sm:text-caption opacity-85">{label}</p>
              <p className="mt-0.5 sm:mt-1 truncate text-sm sm:text-body font-semibold">{value}</p>
            </div>
          ))}
          <div className="min-w-0 col-span-2 sm:col-span-1">
            <p className="text-[11px] sm:text-caption opacity-85">Primary Client</p>
            {primaryClientId ? (
              <Link
                to="/clients/$clientId"
                params={{ clientId: primaryClientId }}
                className="mt-0.5 sm:mt-1 block truncate text-sm sm:text-body font-semibold underline underline-offset-2 hover:opacity-90"
              >
                {primaryClientParty?.name || "View Client"}
              </Link>
            ) : (
              <p className="mt-0.5 sm:mt-1 truncate text-sm sm:text-body font-semibold">
                {primaryClientParty?.name || "None"}
              </p>
            )}
          </div>
          {/* Next Hearing Date tile — always visible in hero card */}
          <div className="min-w-0 col-span-2 sm:col-span-1">
            <p className="text-[11px] sm:text-caption opacity-85">Next Hearing</p>
            {record.nextHearing ? (
              <button
                type="button"
                onClick={openHearingDialog}
                className="mt-0.5 sm:mt-1 flex items-center gap-1 text-left group"
                title="Click to update hearing date"
              >
                <CalendarDays
                  size={13}
                  className="shrink-0 opacity-75 group-hover:opacity-100 transition-opacity"
                />
                <span className="text-sm sm:text-body font-semibold underline underline-offset-2 opacity-95 group-hover:opacity-100 transition-opacity">
                  {formatDate(record.nextHearing)}
                </span>
              </button>
            ) : (
              <button
                type="button"
                onClick={openHearingDialog}
                className="mt-0.5 sm:mt-1 flex items-center gap-1 text-left group"
                title="Set next hearing date"
              >
                <CalendarDays
                  size={13}
                  className="shrink-0 opacity-60 group-hover:opacity-90 transition-opacity"
                />
                <span className="text-sm sm:text-body font-medium opacity-60 group-hover:opacity-90 transition-opacity">
                  Not scheduled
                </span>
              </button>
            )}
          </div>

          {record.localPath && (
            <div className="min-w-0 col-span-2 sm:col-span-2 flex items-center justify-between rounded-lg bg-white/10 px-3 py-2 mt-1">
              <div className="min-w-0">
                <p className="text-[10px] uppercase font-bold tracking-wider opacity-80">
                  Local Matter Folder
                </p>
                <p className="truncate font-mono text-xs text-white/95">{record.localPath}</p>
              </div>
              <Button
                type="button"
                size="sm"
                variant="secondary"
                className="h-7 text-xs rounded-md bg-white text-primary hover:bg-white/90 shrink-0 ml-2"
                onClick={() => openLocalPath(record.localPath!)}
              >
                <FolderOpen size={12} className="mr-1" /> Open
              </Button>
            </div>
          )}
        </div>
        <div className="mt-4 sm:mt-6 flex items-center gap-3">
          <Progress value={record.progress} className="h-1.5 bg-white/25" />
          <span className="num shrink-0 text-caption">{record.progress}% complete</span>
        </div>
      </div>

      <div className="grid grid-cols-1 gap-4 sm:gap-6 lg:grid-cols-[220px_minmax(0,1fr)] w-full min-w-0">
        {/* Section nav */}
        <MobileSectionNav
          sections={sections}
          active={active}
          onChange={(id) => setActive(id as typeof active)}
          ariaLabel="Case sections"
        />

        {/* Tab content */}
        <div className="min-w-0 space-y-6">
          {/* ── Overview ── */}
          {active === "overview" && (
            <>
              <SectionCard
                title="Matter summary"
                description="The essentials, nothing else."
                icon={LayoutDashboard}
              >
                <p className="text-body text-muted-foreground">
                  {record.description || "No description provided yet."}
                </p>
                <dl className="mt-6 grid gap-4 sm:grid-cols-3">
                  {[
                    ["Category", record.category || record.practice || "General Legal"],
                    ["Filed on", formatDate(record.createdAt)],
                    ["Case number", record.number],
                    [
                      "Created by",
                      typeof record.createdBy === "object" ? record.createdBy?.name : "System",
                    ],
                    [
                      "Assigned By",
                      typeof record.assignedBy === "object"
                        ? record.assignedBy?.name
                        : record.assignedBy || "Direct",
                    ],
                  ].map(([k, v]) => (
                    <div key={k} className="rounded-md bg-muted/60 p-4">
                      <dt className="text-caption text-muted-foreground">{k}</dt>
                      <dd className="mt-1 truncate text-helper font-medium">{v}</dd>
                    </div>
                  ))}

                  {/* ── 6th Item: Next Hearing Date (Linked to Calendar) ── */}
                  <div className="rounded-md bg-muted/60 p-4 flex flex-col justify-between group transition-all border border-transparent hover:border-primary/30">
                    <div className="flex items-center justify-between gap-1.5">
                      <dt className="text-caption text-muted-foreground flex items-center gap-1.5 font-medium">
                        <CalendarDays size={13} className="text-primary" />
                        Next hearing date
                      </dt>
                      <button
                        type="button"
                        onClick={openHearingDialog}
                        className="text-[11px] font-semibold text-primary hover:text-primary/80 transition-colors inline-flex items-center gap-1 cursor-pointer"
                        title="Update next hearing and mark on calendar"
                      >
                        <Edit3 size={11} />
                        {record.nextHearing ? "Change" : "Set date"}
                      </button>
                    </div>

                    <div className="mt-1.5 flex items-baseline justify-between gap-2 flex-wrap">
                      <dd className="text-helper font-semibold text-foreground">
                        {record.nextHearing ? formatDate(record.nextHearing) : "No hearing set"}
                      </dd>
                      {record.nextHearing &&
                        (() => {
                          const d = new Date(record.nextHearing);
                          const now = new Date();
                          const diffDays = Math.ceil(
                            (d.getTime() - now.getTime()) / (1000 * 60 * 60 * 24),
                          );
                          const isOverdue = diffDays < 0;
                          const label =
                            diffDays === 0
                              ? "Today"
                              : isOverdue
                                ? `${Math.abs(diffDays)}d overdue`
                                : `${diffDays}d left`;
                          return (
                            <span
                              className={cn(
                                "text-[10px] font-bold px-2 py-0.5 rounded-full shrink-0",
                                isOverdue
                                  ? "bg-rose-100 text-rose-700 dark:bg-rose-950/60 dark:text-rose-300"
                                  : diffDays === 0
                                    ? "bg-amber-100 text-amber-700 dark:bg-amber-950/60 dark:text-amber-300"
                                    : "bg-primary/10 text-primary border border-primary/20",
                              )}
                            >
                              {label}
                            </span>
                          );
                        })()}
                    </div>

                    {record.nextHearing && (
                      <div className="mt-2 flex items-center justify-between text-[11px] text-muted-foreground border-t border-border/40 pt-1.5">
                        <span className="flex items-center gap-1">
                          <Clock size={11} />
                          {new Date(record.nextHearing).toLocaleTimeString("en-IN", {
                            hour: "2-digit",
                            minute: "2-digit",
                          })}
                        </span>
                        <Link
                          to="/calendar"
                          className="text-primary hover:underline font-medium inline-flex items-center gap-0.5"
                        >
                          View in calendar →
                        </Link>
                      </div>
                    )}
                  </div>
                </dl>
                {record.tags && record.tags.length > 0 && (
                  <div className="mt-4 flex flex-wrap gap-1.5">
                    {record.tags.map((t) => (
                      <span
                        key={t}
                        className="rounded-pill bg-primary/10 px-3 py-1 text-caption font-medium text-primary"
                      >
                        {t}
                      </span>
                    ))}
                  </div>
                )}
              </SectionCard>

              {record.assignmentHistory && record.assignmentHistory.length > 0 && (
                <SectionCard
                  title="Assignment audit trail"
                  description="Who assigned or forwarded this matter."
                  icon={History}
                >
                  <ol className="relative space-y-4 border-l border-border pl-6">
                    {record.assignmentHistory
                      .slice()
                      .reverse()
                      .map((h, i) => (
                        <li key={i} className="relative text-xs">
                          <span className="absolute top-1.5 -left-[1.9rem] size-2 rounded-full bg-primary ring-4 ring-card" />
                          <p className="font-semibold text-foreground">
                            {h.action ? h.action.toUpperCase() : "ASSIGNED"}:{" "}
                            {typeof h.fromUser === "object" ? h.fromUser?.name : "—"} →{" "}
                            {typeof h.toUser === "object" ? h.toUser?.name : "—"}
                          </p>
                          <p className="text-muted-foreground mt-0.5">
                            Assigned By:{" "}
                            {typeof h.assignedBy === "object" ? h.assignedBy?.name : "Admin"} •{" "}
                            {formatDate(h.timestamp)}
                          </p>
                          {h.note && (
                            <p className="text-muted-foreground italic mt-0.5">"{h.note}"</p>
                          )}
                        </li>
                      ))}
                  </ol>
                </SectionCard>
              )}

              {record.timeline && record.timeline.length > 0 && (
                <SectionCard
                  title="Recent timeline"
                  description="How the matter progressed."
                  icon={History}
                >
                  <ol className="relative space-y-5 border-l border-border pl-6">
                    {record.timeline
                      .slice(-6)
                      .reverse()
                      .map((t) => (
                        <li key={t._id ?? t.event} className="relative">
                          <span className="absolute top-1.5 -left-[1.9rem] size-2.5 rounded-full bg-primary ring-4 ring-card" />
                          <p className="font-medium">{t.event}</p>
                          <p className="text-helper text-muted-foreground">
                            {formatDate(t.when)} · {t.by}
                          </p>
                        </li>
                      ))}
                  </ol>
                </SectionCard>
              )}
            </>
          )}

          {/* ── Hearings ── */}
          {active === "hearings" && (
            <SectionCard
              title="Hearings"
              description="Court dates, hearing history, and scheduled hearings for this matter."
              icon={Gavel}
              action={
                <Button size="sm" variant="outline" onClick={openHearingDialog} className="gap-1.5">
                  <CalendarDays size={14} />
                  {record.nextHearing ? "Record Hearing & Add Next Date" : "Schedule Next Hearing"}
                </Button>
              }
            >
              {/* Upcoming Hearing Banner */}
              {record.nextHearing && (
                <div className="mb-6 rounded-xl border border-primary/30 bg-primary/5 p-4 sm:p-5 shadow-soft">
                  <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
                    <div className="space-y-1">
                      <div className="flex items-center gap-2">
                        <span className="inline-flex items-center gap-1.5 rounded-pill bg-primary/15 px-2.5 py-0.5 text-caption font-semibold text-primary">
                          <Clock size={12} /> Upcoming Next Hearing
                        </span>
                      </div>
                      <p className="text-title font-semibold text-foreground pt-1">
                        {formatDate(record.nextHearing)}
                      </p>
                      <p className="text-helper text-muted-foreground">
                        {new Date(record.nextHearing).toLocaleTimeString("en-IN", {
                          hour: "2-digit",
                          minute: "2-digit",
                        })}
                        {record.court ? ` · ${record.court}` : ""}
                        {record.judge ? ` · Judge: ${record.judge}` : ""}
                      </p>
                    </div>
                    <Button
                      size="sm"
                      className="gradient-primary text-primary-foreground shrink-0 self-start sm:self-auto gap-1.5"
                      onClick={openHearingDialog}
                    >
                      <Gavel size={14} /> Record Hearing &amp; Add Next Date
                    </Button>
                  </div>
                </div>
              )}

              {/* Permanent Hearing History */}
              {hearingHistory.length > 0 && (
                <div className="space-y-3 mb-6">
                  <div className="flex items-center justify-between">
                    <h4 className="text-helper font-semibold text-foreground uppercase tracking-wider">
                      Hearing History &amp; Recorded Outcomes
                    </h4>
                    <span className="text-caption text-muted-foreground">
                      {hearingHistory.length} entry/entries
                    </span>
                  </div>
                  <ol className="relative space-y-4 border-l border-border pl-6">
                    {hearingHistory.map((h) => {
                      const statusColor =
                        h.status === "held"
                          ? "bg-emerald-500/15 text-emerald-700 dark:text-emerald-400 border-emerald-500/30"
                          : h.status === "rescheduled"
                            ? "bg-amber-500/15 text-amber-700 dark:text-amber-400 border-amber-500/30"
                            : h.status === "cancelled"
                              ? "bg-rose-500/15 text-rose-700 dark:text-rose-400 border-rose-500/30"
                              : "bg-primary/10 text-primary border border-primary/20";

                      return (
                        <li key={h._id} className="relative">
                          <span className="absolute top-2 -left-[1.9rem] size-2.5 rounded-full bg-primary ring-4 ring-card" />
                          <div className="rounded-lg border border-border bg-card p-4 space-y-2">
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <span className="font-semibold text-foreground">
                                {formatDate(h.hearingDate)}
                              </span>
                              <span
                                className={`rounded-pill border px-2 py-0.5 text-[11px] font-semibold uppercase tracking-wider ${statusColor}`}
                              >
                                {h.status === "held"
                                  ? "Held"
                                  : h.status === "rescheduled"
                                    ? "Rescheduled"
                                    : h.status}
                              </span>
                            </div>

                            {h.remarks ? (
                              <p className="text-body text-foreground/90 bg-muted/30 p-2.5 rounded border border-border/50 break-words">
                                {h.remarks}
                              </p>
                            ) : (
                              <p className="text-caption text-muted-foreground italic">
                                No remarks recorded
                              </p>
                            )}

                            <div className="flex flex-wrap items-center justify-between gap-2 pt-1 border-t border-border/40 text-caption text-muted-foreground">
                              {h.nextHearingDate && (
                                <span className="font-medium text-foreground">
                                  Next date fixed: {formatDate(h.nextHearingDate)}
                                </span>
                              )}
                              <span>
                                Recorded by {h.recordedBy?.name || "System"} on{" "}
                                {formatSafeDate(h.createdAt)}
                              </span>
                            </div>
                          </div>
                        </li>
                      );
                    })}
                  </ol>
                </div>
              )}

              {/* Fallback to calendar events if no dedicated history */}
              {hearingHistory.length === 0 && hearings.length > 0 && (
                <ol className="relative space-y-5 border-l border-border pl-6">
                  {hearings.map((h) => (
                    <li key={h._id} className="relative">
                      <span className="absolute top-2 -left-[1.9rem] size-2.5 rounded-full bg-primary ring-4 ring-card" />
                      <div className="rounded-md border border-border bg-card p-4">
                        <p className="font-medium">{h.title}</p>
                        {h.description && (
                          <p className="mt-1 text-helper text-muted-foreground">{h.description}</p>
                        )}
                        <p className="num mt-2 flex items-center gap-1 text-caption text-muted-foreground">
                          <Clock size={12} />
                          {formatDate(h.start)}
                          {" · "}
                          {new Date(h.start).toLocaleTimeString("en-IN", {
                            hour: "2-digit",
                            minute: "2-digit",
                          })}
                        </p>
                      </div>
                    </li>
                  ))}
                </ol>
              )}

              {/* Empty state */}
              {hearingHistory.length === 0 && hearings.length === 0 && !record.nextHearing && (
                <div className="rounded-lg border border-dashed p-12 text-center">
                  <Gavel size={32} className="mx-auto text-muted-foreground" strokeWidth={1.5} />
                  <p className="mt-4 font-medium">No hearings scheduled or recorded</p>
                  <p className="mt-1 text-helper text-muted-foreground">
                    Set a hearing date or schedule from the Calendar module.
                  </p>
                  <Button
                    className="mt-4 gradient-primary rounded-md text-primary-foreground"
                    asChild
                  >
                    <Link to="/calendar">
                      <CalendarDays size={16} /> Open calendar
                    </Link>
                  </Button>
                </div>
              )}
            </SectionCard>
          )}

          {/* ── Documents ── */}
          {active === "documents" && (
            <SectionCard
              title="Documents"
              description="Files and case records linked to this matter."
              icon={FileText}
              action={
                <Button
                  size="sm"
                  className="gap-1.5 rounded-md"
                  onClick={() => setShowUploadDocDialog(true)}
                >
                  <Plus size={14} /> Upload Document
                </Button>
              }
            >
              {documents.length === 0 ? (
                <div className="rounded-lg border border-dashed p-12 text-center">
                  <FileText size={32} className="mx-auto text-muted-foreground" strokeWidth={1.5} />
                  <p className="mt-4 font-medium">No documents yet</p>
                  <p className="mt-1 text-helper text-muted-foreground">
                    Upload documents directly to this matter or link them from the document
                    repository.
                  </p>
                  <Button
                    size="sm"
                    variant="outline"
                    className="mt-4 gap-1.5 rounded-md"
                    onClick={() => setShowUploadDocDialog(true)}
                  >
                    <Plus size={14} /> Upload first document
                  </Button>
                </div>
              ) : (
                <ul className="divide-y divide-border/60">
                  {documents.map((d) => (
                    <li
                      key={d._id}
                      className="flex flex-wrap items-center justify-between gap-4 py-3"
                    >
                      <div className="flex items-center gap-3 min-w-0">
                        <span className="num grid size-9 shrink-0 place-items-center rounded-sm bg-muted text-caption font-semibold text-muted-foreground">
                          {(d.kind ?? "DOC").slice(0, 3).toUpperCase()}
                        </span>
                        <div className="min-w-0">
                          <p className="truncate text-helper font-medium text-foreground">
                            {d.name}
                          </p>
                          <p className="truncate text-caption text-muted-foreground">
                            {d.sizeFormatted || `${(d.size / 1024).toFixed(1)} KB`} •{" "}
                            {formatDate(d.createdAt)}
                          </p>
                        </div>
                      </div>

                      <div className="flex items-center gap-2">
                        <StatusPill tone={toneForStatus(d.state)}>{d.state}</StatusPill>
                        <Button
                          variant="ghost"
                          size="sm"
                          className="h-8 rounded-md px-2 text-muted-foreground hover:text-foreground"
                          onClick={() => setPreviewDoc(d)}
                          title="Preview document"
                        >
                          <Eye size={15} />
                        </Button>
                        <Button
                          variant="ghost"
                          size="sm"
                          className="h-8 rounded-md px-2 text-muted-foreground hover:text-foreground"
                          onClick={() => downloadDocument(d._id)}
                          title="Download document"
                        >
                          <Download size={15} />
                        </Button>
                      </div>
                    </li>
                  ))}
                </ul>
              )}
            </SectionCard>
          )}

          {/* ── Tasks ── */}
          {active === "tasks" && (
            <SectionCard
              title="Tasks"
              description="Work assigned on this matter."
              icon={CheckSquare}
              action={
                <Button
                  size="sm"
                  onClick={() => setShowAddTaskDialog(true)}
                  className="gap-1.5 rounded-md"
                >
                  <Plus size={14} /> Add Task
                </Button>
              }
            >
              {tasks.length === 0 ? (
                <div className="rounded-lg border border-dashed p-12 text-center">
                  <CheckSquare
                    size={32}
                    className="mx-auto text-muted-foreground"
                    strokeWidth={1.5}
                  />
                  <p className="mt-4 font-medium">No tasks yet</p>
                  <p className="mt-1 text-helper text-muted-foreground">
                    Create a task directly for this case or link existing tasks from the Tasks
                    module.
                  </p>
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => setShowAddTaskDialog(true)}
                    className="mt-4 gap-1.5 rounded-md"
                  >
                    <Plus size={14} /> Create first task
                  </Button>
                </div>
              ) : (
                <ul className="divide-y divide-border/60">
                  {tasks.map((t) => (
                    <li
                      key={t._id}
                      onClick={() => setSelectedTask(t)}
                      className="flex items-center gap-3 py-3 px-2 rounded-md cursor-pointer hover:bg-muted/50 transition-colors group"
                    >
                      <span className="grid size-9 shrink-0 place-items-center rounded-md bg-muted text-muted-foreground group-hover:bg-primary/10 group-hover:text-primary transition-colors">
                        <CheckSquare size={17} strokeWidth={1.75} />
                      </span>
                      <div className="min-w-0 flex-1">
                        <p className="truncate text-helper font-medium text-foreground group-hover:text-primary transition-colors">
                          {t.title}
                        </p>
                        <p className="truncate text-caption text-muted-foreground">
                          {t.category?.replace(/_/g, " ")} · Due {formatDate(t.deadline)}
                        </p>
                      </div>
                      <StatusPill tone={toneForStatus(t.status)}>
                        {t.status.replace(/_/g, " ")}
                      </StatusPill>
                    </li>
                  ))}
                </ul>
              )}
            </SectionCard>
          )}

          {/* ── Notes ── */}
          {active === "notes" && (
            <SectionCard
              title="Notes"
              description="Case notes and observations."
              icon={StickyNote}
              action={<AddNoteForm caseId={caseId} />}
            >
              {record.notes && record.notes.length > 0 ? (
                <ul className="space-y-4">
                  {record.notes.map((n) => (
                    <li key={n._id ?? n.text} className="rounded-md border border-border p-4">
                      <p className="text-body">{n.text}</p>
                      <p className="mt-2 text-caption text-muted-foreground">
                        {n.author} · {formatRelative(n.createdAt)}
                      </p>
                    </li>
                  ))}
                </ul>
              ) : (
                <div className="rounded-lg border border-dashed p-12 text-center">
                  <StickyNote
                    size={32}
                    className="mx-auto text-muted-foreground"
                    strokeWidth={1.5}
                  />
                  <p className="mt-4 font-medium">No notes yet</p>
                  <p className="mt-1 text-helper text-muted-foreground">
                    Add a note above to start documenting this matter.
                  </p>
                </div>
              )}
            </SectionCard>
          )}

          {/* ── Parties ── */}
          {active === "parties" && (
            <SectionCard
              title="Parties"
              description="Clients, sub-clients and relationships."
              icon={Users}
              action={<AddPartyForm caseId={caseId} />}
            >
              {record.parties && record.parties.length > 0 ? (
                <ul className="grid gap-3 sm:grid-cols-2">
                  {record.parties.map((p) => {
                    const partyClientId = getPartyClientId(p);
                    return (
                      <li key={p._id ?? p.name} className="rounded-md border border-border p-4">
                        <div className="flex items-center justify-between gap-2">
                          <div className="flex items-center gap-2 min-w-0">
                            {partyClientId ? (
                              <Link
                                to="/clients/$clientId"
                                params={{ clientId: partyClientId }}
                                className="truncate font-medium text-foreground hover:text-primary hover:underline"
                              >
                                {p.name}
                              </Link>
                            ) : (
                              <p className="truncate font-medium">{p.name}</p>
                            )}
                          </div>
                          <div className="flex items-center gap-1.5 shrink-0">
                            <StatusPill
                              tone={
                                p.type === "client"
                                  ? "primary"
                                  : p.type === "opposing_party"
                                    ? "destructive"
                                    : "muted"
                              }
                            >
                              {p.type.replace(/_/g, " ")}
                            </StatusPill>
                            <button
                              type="button"
                              onClick={() => setPartyToDelete(p)}
                              className="p-1 text-muted-foreground hover:text-destructive rounded transition-colors"
                              title="Remove party from case"
                            >
                              <Trash2 size={13} />
                            </button>
                          </div>
                        </div>
                        <p className="mt-1 truncate text-helper text-muted-foreground">{p.role}</p>
                      </li>
                    );
                  })}
                </ul>
              ) : (
                <div className="rounded-lg border border-dashed p-12 text-center">
                  <Users size={32} className="mx-auto text-muted-foreground" strokeWidth={1.5} />
                  <p className="mt-4 font-medium">No parties added</p>
                  <p className="mt-1 text-helper text-muted-foreground">
                    Add clients, sub-clients, opposing parties and counsel.
                  </p>
                </div>
              )}
            </SectionCard>
          )}

          {/* ── Timeline ── */}
          {active === "timeline" && (
            <SectionCard
              title="Timeline"
              description="Every milestone in this matter."
              icon={History}
            >
              {record.timeline && record.timeline.length > 0 ? (
                <ol className="relative space-y-5 border-l border-border pl-6">
                  {record.timeline.map((t) => (
                    <li key={t._id ?? t.event} className="relative">
                      <span className="absolute top-1.5 -left-[1.9rem] size-2.5 rounded-full bg-primary ring-4 ring-card" />
                      <p className="font-medium">{t.event}</p>
                      <p className="text-helper text-muted-foreground">
                        {formatDate(t.when)} · {t.by}
                      </p>
                    </li>
                  ))}
                </ol>
              ) : (
                <div className="rounded-lg border border-dashed p-12 text-center">
                  <History size={32} className="mx-auto text-muted-foreground" strokeWidth={1.5} />
                  <p className="mt-4 font-medium">No timeline entries</p>
                </div>
              )}
            </SectionCard>
          )}

          {/* ── Activity ── */}
          {active === "activity" && (
            <SectionCard
              title="Activity log"
              description="Notes and timeline entries — everything that's happened."
              icon={ActivityIcon}
            >
              {(() => {
                const items = [
                  ...(record.timeline ?? []).map((t) => ({
                    kind: "timeline",
                    text: t.event,
                    by: t.by,
                    when: t.when,
                  })),
                  ...(record.notes ?? []).map((n) => ({
                    kind: "note",
                    text: n.text,
                    by: n.author,
                    when: n.createdAt,
                  })),
                ].sort((a, b) => new Date(b.when).getTime() - new Date(a.when).getTime());

                if (items.length === 0) {
                  return (
                    <div className="rounded-lg border border-dashed p-12 text-center">
                      <ActivityIcon
                        size={32}
                        className="mx-auto text-muted-foreground"
                        strokeWidth={1.5}
                      />
                      <p className="mt-4 font-medium">No activity yet</p>
                      <p className="mt-1 text-helper text-muted-foreground">
                        Notes and timeline events will appear here.
                      </p>
                    </div>
                  );
                }

                return (
                  <ul className="space-y-3">
                    {items.map((item, i) => (
                      <li key={i} className="flex gap-3">
                        <span className="mt-1 grid size-8 shrink-0 place-items-center rounded-full bg-primary/10 text-caption font-semibold text-primary">
                          {item.kind === "timeline" ? (
                            <History size={14} />
                          ) : (
                            <StickyNote size={14} />
                          )}
                        </span>
                        <div className="min-w-0">
                          <p className="text-helper">
                            <span className="font-medium">{item.by}</span>{" "}
                            <span className="text-muted-foreground">{item.text}</span>
                          </p>
                          <p className="text-caption text-muted-foreground">
                            {formatRelative(item.when)}
                          </p>
                        </div>
                      </li>
                    ))}
                  </ul>
                );
              })()}
            </SectionCard>
          )}
        </div>
      </div>

      <EditCaseDialog
        open={showEditDialog}
        onClose={() => setShowEditDialog(false)}
        record={record}
        caseId={caseId}
      />

      <AlertDialog open={showDeleteConfirm} onOpenChange={setShowDeleteConfirm}>
        <AlertDialogContent className="rounded-xl border border-border bg-card p-6 shadow-lift max-w-md">
          <AlertDialogHeader>
            <AlertDialogTitle className="text-title font-semibold text-destructive flex items-center gap-2">
              <Trash2 size={18} />
              Delete Case
            </AlertDialogTitle>
            <AlertDialogDescription className="text-helper text-muted-foreground mt-2">
              Are you sure you want to delete case{" "}
              <span className="font-semibold text-foreground">
                "{record.number} — {record.title}"
              </span>
              ? This will permanently delete the matter and its associated records.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter className="mt-5 flex justify-end gap-2">
            <AlertDialogCancel className="rounded-md" disabled={isDeleting}>
              Cancel
            </AlertDialogCancel>
            <AlertDialogAction
              className="rounded-md bg-destructive text-destructive-foreground hover:bg-destructive/90"
              onClick={handleDeleteCase}
              disabled={isDeleting}
            >
              {isDeleting ? "Deleting…" : "Delete Case"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/* Request Case Deletion Dialog */}
      <Dialog open={showRequestDeleteDialog} onOpenChange={setShowRequestDeleteDialog}>
        <DialogContent className="rounded-xl border border-border bg-card p-6 shadow-lift max-w-md">
          <DialogHeader>
            <DialogTitle className="text-title font-semibold text-destructive flex items-center gap-2">
              <Trash2 size={18} /> Request Case Deletion
            </DialogTitle>
            <DialogDescription className="text-helper text-muted-foreground mt-1">
              Submit a deletion request for matter "{record.number} — {record.title}" for
              administrator approval.
            </DialogDescription>
          </DialogHeader>
          <form
            onSubmit={async (e) => {
              e.preventDefault();
              if (!caseDeleteReason.trim()) {
                toast.error("Please enter a reason for deletion");
                return;
              }
              try {
                await requestCaseDeletion.mutateAsync({
                  caseId,
                  reason: caseDeleteReason.trim(),
                });
                toast.success("Case deletion request submitted for administrator approval");
                setShowRequestDeleteDialog(false);
                setCaseDeleteReason("");
              } catch (err: any) {
                toast.error(
                  err?.response?.data?.message ||
                    err?.message ||
                    "Failed to submit deletion request",
                );
              }
            }}
            className="mt-4 space-y-4"
          >
            <div className="space-y-1.5">
              <Label className="text-helper">Reason for Deletion</Label>
              <textarea
                value={caseDeleteReason}
                onChange={(e) => setCaseDeleteReason(e.target.value)}
                placeholder="Explain why this case should be deleted..."
                rows={3}
                required
                className="w-full rounded-md border border-border bg-background p-2.5 text-xs text-foreground resize-none focus:outline-none focus:ring-1 focus:ring-primary"
              />
            </div>
            <DialogFooter className="mt-5 flex justify-end gap-2">
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => setShowRequestDeleteDialog(false)}
              >
                Cancel
              </Button>
              <Button
                type="submit"
                size="sm"
                variant="destructive"
                disabled={requestCaseDeletion.isPending || !caseDeleteReason.trim()}
              >
                {requestCaseDeletion.isPending ? (
                  <Loader2 size={14} className="animate-spin mr-1" />
                ) : (
                  <Trash2 size={14} className="mr-1" />
                )}
                Submit Request
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      <AlertDialog open={showCompleteConfirm} onOpenChange={setShowCompleteConfirm}>
        <AlertDialogContent className="rounded-xl border border-border bg-card p-6 shadow-lift max-w-md">
          <AlertDialogHeader>
            <AlertDialogTitle className="text-title font-semibold text-foreground flex items-center gap-2">
              <CheckSquare size={18} className="text-primary" />
              Complete Case
            </AlertDialogTitle>
            <AlertDialogDescription className="text-helper text-muted-foreground mt-2 space-y-3">
              <span>
                Are you sure you want to mark case{" "}
                <span className="font-semibold text-foreground">
                  "{record.number} — {record.title}"
                </span>{" "}
                as completed?
              </span>
              <div className="rounded-md border border-primary/20 bg-primary/5 p-3 text-xs text-foreground/80 space-y-1 text-left">
                <p className="font-medium text-foreground">
                  {isAdmin ? "✓ Automatic Task Completion:" : "✓ Admin Approval Workflow:"}
                </p>
                <p>
                  {isAdmin
                    ? "All existing tasks associated with this case will also be automatically marked as completed."
                    : "Your completion request will be submitted to firm administrators for approval. Once approved, the case and all tasks under it will be marked as completed."}
                </p>
              </div>
              <div className="pt-2 text-left">
                <Label className="text-xs font-medium text-muted-foreground">
                  Completion remarks / notes (optional)
                </Label>
                <Input
                  value={completeNote}
                  onChange={(e) => setCompleteNote(e.target.value)}
                  placeholder="e.g. Orders received / registration concluded..."
                  className="mt-1 h-9 text-xs"
                />
              </div>
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter className="mt-5 flex justify-end gap-2">
            <AlertDialogCancel className="rounded-md" disabled={completeCase.isPending}>
              Cancel
            </AlertDialogCancel>
            <AlertDialogAction
              className="rounded-md bg-primary text-primary-foreground hover:bg-primary/90"
              onClick={(e) => {
                e.preventDefault();
                handleCompleteCase();
              }}
              disabled={completeCase.isPending}
            >
              {completeCase.isPending
                ? "Submitting…"
                : isAdmin
                  ? "Complete Case & Tasks"
                  : "Submit for Approval"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <AlertDialog open={showReopenConfirm} onOpenChange={setShowReopenConfirm}>
        <AlertDialogContent className="rounded-xl border border-border bg-card p-6 shadow-lift max-w-md">
          <AlertDialogHeader>
            <AlertDialogTitle className="text-title font-semibold text-emerald-600 dark:text-emerald-400 flex items-center gap-2">
              <RotateCcw size={18} />
              Reopen Case
            </AlertDialogTitle>
            <AlertDialogDescription className="text-helper text-muted-foreground mt-2">
              Are you sure you want to reopen case{" "}
              <span className="font-semibold text-foreground">
                "{record.number} — {record.title}"
              </span>
              ? Its status will be restored to <strong className="text-foreground">Active</strong>,
              and firm administrators will be notified.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter className="mt-5 flex justify-end gap-2">
            <AlertDialogCancel className="rounded-md" disabled={reopenCase.isPending}>
              Cancel
            </AlertDialogCancel>
            <AlertDialogAction
              className="rounded-md bg-emerald-600 text-white hover:bg-emerald-700"
              onClick={handleReopenCase}
              disabled={reopenCase.isPending}
            >
              {reopenCase.isPending ? "Reopening…" : "Reopen Case"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <AlertDialog
        open={Boolean(partyToDelete)}
        onOpenChange={(open) => !open && setPartyToDelete(null)}
      >
        <AlertDialogContent className="rounded-xl border border-border bg-card p-6 shadow-lift max-w-md">
          <AlertDialogHeader>
            <AlertDialogTitle className="text-title font-semibold text-destructive flex items-center gap-2">
              <Trash2 size={18} />
              Remove Party
            </AlertDialogTitle>
            <AlertDialogDescription className="text-helper text-muted-foreground mt-2">
              Are you sure you want to remove{" "}
              <span className="font-semibold text-foreground">"{partyToDelete?.name}"</span> from
              this matter? The party will be unlinked from this case.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter className="mt-5 flex justify-end gap-2">
            <AlertDialogCancel className="rounded-md" disabled={removeParty.isPending}>
              Cancel
            </AlertDialogCancel>
            <AlertDialogAction
              className="rounded-md bg-destructive text-destructive-foreground hover:bg-destructive/90"
              onClick={() => {
                if (partyToDelete?._id) {
                  removeParty.mutate(
                    { caseId, partyId: partyToDelete._id },
                    { onSettled: () => setPartyToDelete(null) },
                  );
                } else {
                  setPartyToDelete(null);
                }
              }}
              disabled={removeParty.isPending}
            >
              {removeParty.isPending ? "Removing…" : "Remove Party"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <AddTaskDialog
        open={showAddTaskDialog}
        onClose={() => setShowAddTaskDialog(false)}
        initialCaseId={caseId}
      />

      <TaskDetailDialog
        open={!!selectedTask}
        onClose={() => setSelectedTask(null)}
        task={selectedTask}
      />

      <UploadDocumentDialog
        open={showUploadDocDialog}
        onClose={() => setShowUploadDocDialog(false)}
        preSelectedCaseId={caseId}
      />

      {previewDoc && (
        <DocumentPreviewModal
          open={!!previewDoc}
          onClose={() => setPreviewDoc(null)}
          documentId={previewDoc._id}
          documentName={previewDoc.name}
          documentMimeType={previewDoc.mimeType}
          documentSize={previewDoc.sizeFormatted ?? previewDoc.size}
        />
      )}

      {/* Forward Case Dialog */}
      <Dialog open={showForwardDialog} onOpenChange={setShowForwardDialog}>
        <DialogContent className="rounded-xl border border-border bg-card p-6 shadow-lift max-w-md">
          <DialogHeader>
            <DialogTitle className="text-title font-semibold text-foreground flex items-center gap-2">
              <Share2 size={18} /> Forward Case
            </DialogTitle>
            <DialogDescription className="text-helper text-muted-foreground mt-1">
              Forward case "{record.number} — {record.title}" to another colleague.
            </DialogDescription>
          </DialogHeader>
          <form onSubmit={handleForwardCase} className="mt-4 space-y-4">
            <div className="space-y-1.5">
              <Label className="text-helper">Forward To</Label>
              <select
                value={targetUserId}
                onChange={(e) => setTargetUserId(e.target.value)}
                className="h-10 w-full rounded-md border border-border bg-background px-3 text-helper"
                required
              >
                <option value="">Select team member...</option>
                {employees.map((emp) => (
                  <option key={emp._id} value={emp._id}>
                    {emp.name} ({emp.title || emp.role})
                  </option>
                ))}
              </select>
            </div>
            <div className="space-y-1.5">
              <Label className="text-helper">Transfer Note / Reason (Optional)</Label>
              <Input
                value={actionNote}
                onChange={(e) => setActionNote(e.target.value)}
                placeholder="Reason for forwarding..."
                className="h-10 rounded-md"
              />
            </div>
            <DialogFooter className="mt-5 flex justify-end gap-2">
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => setShowForwardDialog(false)}
              >
                Cancel
              </Button>
              <Button
                type="submit"
                size="sm"
                className="gradient-primary text-primary-foreground"
                disabled={forwardCase.isPending}
              >
                {forwardCase.isPending ? (
                  <Loader2 size={14} className="animate-spin mr-1" />
                ) : (
                  <Share2 size={14} className="mr-1" />
                )}
                Forward Case
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {/* Reassign Case Dialog */}
      <Dialog open={showReassignDialog} onOpenChange={setShowReassignDialog}>
        <DialogContent className="rounded-xl border border-border bg-card p-6 shadow-lift max-w-md">
          <DialogHeader>
            <DialogTitle className="text-title font-semibold text-foreground flex items-center gap-2">
              <UserCheck size={18} /> Reassign Case
            </DialogTitle>
            <DialogDescription className="text-helper text-muted-foreground mt-1">
              Reassign matter lead counsel for "{record.number} — {record.title}".
            </DialogDescription>
          </DialogHeader>
          <form onSubmit={handleReassignCase} className="mt-4 space-y-4">
            <div className="space-y-1.5">
              <Label className="text-helper">Assigned To</Label>
              <select
                value={targetUserId}
                onChange={(e) => setTargetUserId(e.target.value)}
                className="h-10 w-full rounded-md border border-border bg-background px-3 text-helper"
                required
              >
                <option value="">Select counsel...</option>
                {employees.map((emp) => (
                  <option key={emp._id} value={emp._id}>
                    {emp.name} ({emp.title || emp.role})
                  </option>
                ))}
              </select>
            </div>
            <div className="space-y-1.5">
              <Label className="text-helper">Reassignment Note (Optional)</Label>
              <Input
                value={actionNote}
                onChange={(e) => setActionNote(e.target.value)}
                placeholder="Reason or assignment details..."
                className="h-10 rounded-md"
              />
            </div>
            <DialogFooter className="mt-5 flex justify-end gap-2">
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => setShowReassignDialog(false)}
              >
                Cancel
              </Button>
              <Button
                type="submit"
                size="sm"
                className="gradient-primary text-primary-foreground"
                disabled={reassignCase.isPending}
              >
                {reassignCase.isPending ? (
                  <Loader2 size={14} className="animate-spin mr-1" />
                ) : (
                  <UserCheck size={14} className="mr-1" />
                )}
                Reassign Case
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {/* Next Hearing Dialog */}
      <Dialog open={showHearingDialog} onOpenChange={setShowHearingDialog}>
        <DialogContent className="rounded-xl border border-border bg-card p-6 shadow-lift max-w-md w-full">
          <DialogHeader>
            <DialogTitle className="text-title font-semibold text-foreground flex items-center gap-2">
              <CalendarDays size={18} className="text-primary" />
              {record.nextHearing ? "Record Hearing & Add Next Date" : "Schedule Next Hearing Date"}
            </DialogTitle>
            <DialogDescription className="text-helper text-muted-foreground mt-1">
              {record.nextHearing
                ? `Record the outcome of the current hearing and set the next date for "${record.number} — ${record.title}".`
                : `Set the upcoming court hearing for "${record.number} — ${record.title}".`}
            </DialogDescription>
          </DialogHeader>

          <form onSubmit={handleSaveHearing} className="mt-4 space-y-4">
            {record.nextHearing && (
              <div className="rounded-md border border-border bg-muted/30 p-3 space-y-1">
                <p className="text-[11px] font-semibold text-muted-foreground uppercase tracking-wider">
                  Current Scheduled Hearing
                </p>
                <p className="text-helper font-medium text-foreground">
                  {formatDate(record.nextHearing)} at{" "}
                  {new Date(record.nextHearing).toLocaleTimeString("en-IN", {
                    hour: "2-digit",
                    minute: "2-digit",
                  })}
                </p>
              </div>
            )}

            {record.nextHearing && (
              <div className="space-y-1.5">
                <Label className="text-helper font-semibold">
                  Current Hearing Status / Outcome
                </Label>
                <select
                  value={hearingStatus}
                  onChange={(e) =>
                    setHearingStatus(e.target.value as "held" | "rescheduled" | "cancelled")
                  }
                  className="w-full rounded-md border border-input bg-background px-3 py-2 text-body shadow-xs focus:outline-none focus:ring-2 focus:ring-ring"
                >
                  <option value="held">Hearing Held / Conducted</option>
                  <option value="rescheduled">Rescheduled / Adjourned without hearing</option>
                  <option value="cancelled">Matter Disposed / Cancelled</option>
                </select>
              </div>
            )}

            <div className="space-y-1.5">
              <div className="flex items-center justify-between">
                <Label className="text-helper font-semibold">Work done / Hearing remarks</Label>
                <span className="text-[11px] text-muted-foreground">(Optional)</span>
              </div>
              <Textarea
                rows={2}
                placeholder="e.g. Matter heard; additional documents requested."
                value={hearingRemarks}
                onChange={(e) => setHearingRemarks(e.target.value)}
                className="resize-none"
              />
            </div>

            <div className="space-y-1.5">
              <Label className="text-helper font-semibold">Next Hearing Date &amp; Time</Label>
              <Input
                type="datetime-local"
                value={hearingDateInput}
                onChange={(e) => setHearingDateInput(e.target.value)}
                className="h-10 rounded-md"
                required
              />
              <p className="text-[11px] text-muted-foreground mt-1 flex items-center gap-1">
                <Clock size={12} className="text-primary shrink-0" />
                This will update the case and be automatically marked on the calendar.
              </p>
            </div>

            {(record.court || record.judge) && (
              <div className="rounded-md bg-muted/60 p-3 text-xs text-muted-foreground">
                {record.court && (
                  <p>
                    <span className="font-semibold text-foreground">Court:</span> {record.court}
                  </p>
                )}
                {record.judge && (
                  <p className="mt-0.5">
                    <span className="font-semibold text-foreground">Judge:</span> {record.judge}
                  </p>
                )}
              </div>
            )}

            <DialogFooter className="mt-5 flex flex-col-reverse sm:flex-row sm:justify-between gap-2">
              {record.nextHearing ? (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="border-destructive/30 text-destructive hover:bg-destructive/10"
                  disabled={updateCase.isPending}
                  onClick={handleClearHearing}
                >
                  Clear hearing
                </Button>
              ) : (
                <div />
              )}

              <div className="flex items-center gap-2 self-end">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => setShowHearingDialog(false)}
                >
                  Cancel
                </Button>
                <Button
                  type="submit"
                  size="sm"
                  className="gradient-primary text-primary-foreground"
                  disabled={updateCase.isPending || !hearingDateInput}
                >
                  {updateCase.isPending ? (
                    <Loader2 size={14} className="animate-spin mr-1" />
                  ) : (
                    <Check size={14} className="mr-1" />
                  )}
                  Save Hearing &amp; Next Date
                </Button>
              </div>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  );
}
