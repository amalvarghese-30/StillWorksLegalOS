export type DailyActivityEventType =
  | "client"
  | "case"
  | "task"
  | "remark"
  | "document"
  | "visit"
  | "audit";

export interface ClientDailyActivityEvent {
  id: string;
  timestamp: string;
  dateKey: string;
  type: DailyActivityEventType;
  action: string;
  title: string;
  detail?: string;
  actor?: string;
  entityId?: string;
  entityType?: "client" | "case" | "task" | "document" | "visit";
}

export interface ClientDailyActivityDay {
  date: string; // YYYY-MM-DD (IST)
  label: string; // "Today" | "Yesterday" | "14 Dec 2026"
  count: number;
  events: ClientDailyActivityEvent[];
}

const IST_DATE_FMT = new Intl.DateTimeFormat("en-CA", {
  timeZone: "Asia/Kolkata",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});

const IST_LABEL_FMT = new Intl.DateTimeFormat("en-IN", {
  timeZone: "Asia/Kolkata",
  day: "2-digit",
  month: "short",
  year: "numeric",
});

function toIstDateKey(date: Date): string {
  return IST_DATE_FMT.format(date);
}

function formatDateLabel(dateKey: string, now: Date): string {
  const todayKey = toIstDateKey(now);
  const yesterday = new Date(now.getTime() - 24 * 60 * 60 * 1000);
  const yesterdayKey = toIstDateKey(yesterday);
  if (dateKey === todayKey) return "Today";
  if (dateKey === yesterdayKey) return "Yesterday";
  const parsed = new Date(`${dateKey}T12:00:00+05:30`);
  if (isNaN(parsed.getTime())) return dateKey;
  return IST_LABEL_FMT.format(parsed);
}

function extractUserName(user: any): string | undefined {
  if (!user) return undefined;
  if (typeof user === "object" && typeof user.name === "string" && user.name.trim()) {
    return user.name.trim();
  }
  return undefined;
}

function validDate(raw: unknown): Date | null {
  if (!raw) return null;
  const d = raw instanceof Date ? raw : new Date(String(raw));
  return isNaN(d.getTime()) ? null : d;
}

export function buildClientDailyActivity(input: {
  client: any;
  cases: any[];
  tasks: any[];
  documents: any[];
  auditLogs: any[];
  now?: Date;
}): ClientDailyActivityDay[] {
  const now = input.now ?? new Date();
  const events: ClientDailyActivityEvent[] = [];
  const seenKeys = new Set<string>();

  const pushEvent = (ev: Omit<ClientDailyActivityEvent, "dateKey">, rawDate: unknown) => {
    const d = validDate(rawDate);
    if (!d) return;
    const dateKey = toIstDateKey(d);
    const normalizedAction = ev.action
      .toLowerCase()
      .replace(/\bcreate\b/, "created")
      .replace(/\bapprove\b/, "approved");
    const dedupKey = `${ev.entityType ?? ev.type}:${ev.entityId ?? ""}:${normalizedAction}:${dateKey}:${ev.title.toLowerCase()}`;
    if (seenKeys.has(dedupKey)) return;
    seenKeys.add(dedupKey);
    events.push({
      ...ev,
      timestamp: d.toISOString(),
      dateKey,
    });
  };

  const client = input.client;
  if (client) {
    pushEvent(
      {
        id: `client-created-${client._id}`,
        timestamp: "",
        type: "client",
        action: "Client Created",
        title: client.name || "Client Profile",
        detail: `Client onboarded (${client.type || "Individual"} · ${client.tag || "Active"})`,
        actor: extractUserName(client.createdBy),
        entityId: String(client._id),
        entityType: "client",
      },
      client.createdAt,
    );

    if (Array.isArray(client.visits)) {
      for (const v of client.visits) {
        pushEvent(
          {
            id: `visit-${v._id || v.visitedAt}`,
            timestamp: "",
            type: "visit",
            action: "Office Visit",
            title: v.purpose || "Law-Firm Consultation",
            detail: v.notes || undefined,
            actor: extractUserName(v.handledBy) || extractUserName(v.recordedBy),
            entityId: v._id ? String(v._id) : undefined,
            entityType: "visit",
          },
          v.visitedAt || v.createdAt,
        );
      }
    }
  }

  for (const c of input.cases) {
    const caseId = String(c._id);
    const caseLabel = c.number ? `${c.number} · ${c.title}` : c.title || "Case";
    pushEvent(
      {
        id: `case-created-${caseId}`,
        timestamp: "",
        type: "case",
        action: "Case Created",
        title: caseLabel,
        detail: c.practice ? `Practice: ${c.practice}` : undefined,
        actor: extractUserName(c.createdBy) || extractUserName(c.assignedTo),
        entityId: caseId,
        entityType: "case",
      },
      c.createdAt,
    );

    if (Array.isArray(c.timeline)) {
      for (const tl of c.timeline) {
        pushEvent(
          {
            id: `case-tl-${caseId}-${tl._id || tl.date || tl.title}`,
            timestamp: "",
            type: "case",
            action: tl.type ? `Case ${String(tl.type).replace(/_/g, " ")}` : "Case Update",
            title: `${caseLabel}${tl.title ? ` — ${tl.title}` : ""}`,
            detail: tl.description || undefined,
            actor: extractUserName(tl.createdBy) || tl.authorName || undefined,
            entityId: caseId,
            entityType: "case",
          },
          tl.date || tl.createdAt,
        );
      }
    }
  }

  for (const t of input.tasks) {
    const taskId = String(t._id);
    const taskTitle = t.title || "Task";

    pushEvent(
      {
        id: `task-created-${taskId}`,
        timestamp: "",
        type: "task",
        action: "Task Created",
        title: taskTitle,
        detail: t.category ? `Category: ${t.category} · Priority: ${t.priority || "Medium"}` : undefined,
        actor: extractUserName(t.createdBy),
        entityId: taskId,
        entityType: "task",
      },
      t.createdAt,
    );

    if (t.startedAt) {
      pushEvent(
        {
          id: `task-started-${taskId}`,
          timestamp: "",
          type: "task",
          action: "Task Started",
          title: taskTitle,
          actor: extractUserName(Array.isArray(t.assignedTo) ? t.assignedTo[0] : t.assignedTo),
          entityId: taskId,
          entityType: "task",
        },
        t.startedAt,
      );
    }

    if (t.submittedForApprovalAt) {
      pushEvent(
        {
          id: `task-submitted-${taskId}`,
          timestamp: "",
          type: "task",
          action: "Submitted for Approval",
          title: taskTitle,
          actor: extractUserName(t.submittedBy) || extractUserName(t.submittedForApprovalBy),
          entityId: taskId,
          entityType: "task",
        },
        t.submittedForApprovalAt,
      );
    }

    if (t.approvedAt) {
      pushEvent(
        {
          id: `task-approved-${taskId}`,
          timestamp: "",
          type: "task",
          action: "Task Approved",
          title: taskTitle,
          actor: extractUserName(t.approvedBy),
          entityId: taskId,
          entityType: "task",
        },
        t.approvedAt,
      );
    }

    if (t.rejectedAt) {
      pushEvent(
        {
          id: `task-rejected-${taskId}`,
          timestamp: "",
          type: "task",
          action: "Changes Requested",
          title: taskTitle,
          detail: t.rejectionReason || undefined,
          actor: t.rejectedByName || extractUserName(t.rejectedBy),
          entityId: taskId,
          entityType: "task",
        },
        t.rejectedAt,
      );
    }

    if (t.completedAt || t.status === "completed") {
      pushEvent(
        {
          id: `task-completed-${taskId}`,
          timestamp: "",
          type: "task",
          action: "Task Completed",
          title: taskTitle,
          actor:
            extractUserName(t.approvedBy) ||
            extractUserName(Array.isArray(t.assignedTo) ? t.assignedTo[0] : t.assignedTo),
          entityId: taskId,
          entityType: "task",
        },
        t.completedAt || t.approvedAt || t.updatedAt,
      );
    }

    if (Array.isArray(t.remarks)) {
      for (const r of t.remarks) {
        if (!r?.text) continue;
        pushEvent(
          {
            id: `task-remark-${taskId}-${r._id || r.createdAt}`,
            timestamp: "",
            type: "remark",
            action: "Note / Remark",
            title: taskTitle,
            detail: r.text,
            actor: r.authorName || r.author || undefined,
            entityId: taskId,
            entityType: "task",
          },
          r.createdAt,
        );
      }
    }

    if (Array.isArray(t.assignmentHistory)) {
      for (const ah of t.assignmentHistory) {
        if (!ah?.timestamp || ah.action === "assigned") continue;
        const toName = extractUserName(ah.toUser);
        pushEvent(
          {
            id: `task-assign-${taskId}-${ah.timestamp}`,
            timestamp: "",
            type: "task",
            action: `Task ${String(ah.action || "reassigned").replace(/_/g, " ")}`,
            title: taskTitle,
            detail: [toName ? `To: ${toName}` : "", ah.note || ""].filter(Boolean).join(" — ") || undefined,
            actor: extractUserName(ah.assignedBy),
            entityId: taskId,
            entityType: "task",
          },
          ah.timestamp,
        );
      }
    }
  }

  for (const d of input.documents) {
    const docId = String(d._id);
    pushEvent(
      {
        id: `doc-${docId}`,
        timestamp: "",
        type: "document",
        action: "Document Uploaded",
        title: d.originalName || d.title || "Document",
        detail: d.state ? `Status: ${d.state}` : undefined,
        actor: extractUserName(d.uploadedBy),
        entityId: docId,
        entityType: "document",
      },
      d.createdAt,
    );
  }

  for (const log of input.auditLogs) {
    const logId = String(log._id);
    const resType = String(log.resource || "audit").toLowerCase();
    const mappedType: DailyActivityEventType =
      resType === "client" || resType === "case" || resType === "task" || resType === "document"
        ? (resType as DailyActivityEventType)
        : "audit";
    const actionLabel = String(log.action || "update")
      .replace(/_/g, " ")
      .replace(/\b\w/g, (ch) => ch.toUpperCase());

    pushEvent(
      {
        id: `audit-${logId}`,
        timestamp: "",
        type: mappedType,
        action: `${resType.charAt(0).toUpperCase() + resType.slice(1)} ${actionLabel}`,
        title: log.resourceName || `${resType} record`,
        detail: log.details || undefined,
        actor: log.userName || undefined,
        entityId: log.resourceId ? String(log.resourceId) : undefined,
        entityType:
          mappedType === "client" || mappedType === "case" || mappedType === "task" || mappedType === "document"
            ? mappedType
            : undefined,
      },
      log.createdAt,
    );
  }

  // Group by dateKey (descending) and sort events within each day (descending)
  const byDay = new Map<string, ClientDailyActivityEvent[]>();
  for (const ev of events) {
    const list = byDay.get(ev.dateKey);
    if (list) list.push(ev);
    else byDay.set(ev.dateKey, [ev]);
  }

  return Array.from(byDay.entries())
    .sort(([a], [b]) => b.localeCompare(a))
    .map(([dateKey, dayEvents]) => {
      dayEvents.sort((a, b) => b.timestamp.localeCompare(a.timestamp));
      return {
        date: dateKey,
        label: formatDateLabel(dateKey, now),
        count: dayEvents.length,
        events: dayEvents,
      };
    });
}
