import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { api } from "./api";

// ---------------------------------------------------------------------------
// Types (mirrors server models)
// ---------------------------------------------------------------------------

export interface CaseParty {
  _id?: string;
  clientId?: string | { _id: string; name?: string; email?: string; phone?: string } | undefined;
  name: string;
  role: string;
  type: "client" | "sub_client" | "opposing_party" | "counsel" | "other";
}

export interface CaseNote {
  _id?: string;
  text: string;
  author: string;
  authorId: string;
  createdAt: string;
}

export interface CaseTimelineEntry {
  _id?: string;
  event: string;
  by: string;
  when: string;
}

export interface AssignmentHistoryEntry {
  _id?: string;
  fromUser?: { _id: string; name: string; email?: string } | null;
  toUser: { _id: string; name: string; email?: string };
  assignedBy: { _id: string; name: string; email?: string };
  action: "assigned" | "reassigned" | "forwarded";
  note?: string;
  timestamp: string;
}

export interface HearingRecord {
  _id: string;
  caseId: string;
  hearingDate: string;
  status: "held" | "rescheduled" | "cancelled" | "scheduled";
  remarks: string;
  nextHearingDate?: string | null;
  recordedBy?: { _id: string; name: string; email?: string; title?: string };
  calendarEventId?: string;
  createdAt: string;
  updatedAt: string;
}

export interface CaseRecord {
  _id: string;
  number: string;
  courtCaseId?: string;
  title: string;
  description: string;
  category?: string;
  practice: string;
  mainCategory?: string;
  subCategory?: string;
  categoryPath?: string[];
  countCaseNumber?: string;
  court: string;
  judge?: string;
  status: "Active" | "On Hold" | "Closed" | "Urgent" | "Archived";
  priority: "High" | "Medium" | "Low";
  nextHearing?: string | null;
  localPath?: string;
  parties: CaseParty[];
  assignedTo?: {
    _id: string;
    name: string;
    email?: string;
    title?: string;
    role?: string;
    avatar?: string;
    avatarUrl?: string;
  };
  assignedUsers?: Array<{
    _id: string;
    name: string;
    email?: string;
    title?: string;
    role?: string;
    avatar?: string;
    avatarUrl?: string;
  }>;
  assignedBy?: { _id: string; name: string; email?: string; title?: string };
  assignedAt?: string | null;
  startedAt?: string | null;
  completedAt?: string | null;
  submittedForApprovalAt?: string | null;
  approvedAt?: string | null;
  rejectedAt?: string | null;
  pendingDeletion?: boolean;
  deletionReason?: string;
  updatedBy?: { _id: string; name: string; email?: string } | string;
  assignmentHistory?: AssignmentHistoryEntry[];
  createdBy?: { _id: string; name: string; email?: string };
  notes: CaseNote[];
  timeline: CaseTimelineEntry[];
  progress: number;
  tags: string[];
  hearingHistory?: HearingRecord[];
  createdAt: string;
  updatedAt: string;
}

export interface CasesResponse {
  cases: CaseRecord[];
  total: number;
  page: number;
  totalPages: number;
  stats?: {
    total: number;
    active: number;
    urgent: number;
    onHold: number;
    closed: number;
    archived?: number;
  };
}

export interface CaseResponse {
  case: CaseRecord;
}

export interface CaseTaskPayload {
  title: string;
  description?: string;
  notes?: string;
  category?: string;
  mainCategory?: string;
  subCategory?: string;
  priority?: "High" | "Medium" | "Low";
  deadline?: string;
  assignedTo?: string | string[] | null;
  assignedUsers?: string[];
  checklist?: { text: string; done?: boolean; subItems?: { text: string; done?: boolean }[] }[];
  agent?: string;
  documentIds?: string[];
}

export interface CreateCasePayload {
  title: string;
  description?: string;
  category?: string;
  mainCategory?: string;
  subCategory?: string;
  categoryPath?: string[];
  courtCaseId?: string;
  countCaseNumber?: string;
  practice?: string;
  court?: string;
  judge?: string;
  status?: string;
  priority?: string;
  nextHearing?: string | null;
  localPath?: string;
  parties?: CaseParty[];
  clientId?: string;
  clientRole?: string;
  assignedTo?: string | string[] | null;
  assignedUsers?: string[];
  tags?: string[];
  progress?: number;
  tasks?: CaseTaskPayload[];
}

// ---------------------------------------------------------------------------
// Query keys
// ---------------------------------------------------------------------------

export const caseKeys = {
  all: ["cases"] as const,
  list: (filters: Record<string, string>) => ["cases", "list", filters] as const,
  detail: (id: string) => ["cases", id] as const,
};

// ---------------------------------------------------------------------------
// Hooks
// ---------------------------------------------------------------------------

export function useCases(
  filters: Record<string, string | undefined> = {},
  options?: { enabled?: boolean }
) {
  // Strip undefined / null / empty values so URLSearchParams never sends
  // "status=undefined" or "priority=undefined" which would match zero MongoDB docs.
  const cleanFilters: Record<string, string> = {};
  for (const [k, v] of Object.entries(filters)) {
    if (v !== undefined && v !== null && v !== "" && v !== "undefined" && v !== "null") {
      cleanFilters[k] = v;
    }
  }
  const params = new URLSearchParams(cleanFilters).toString();
  return useQuery<CasesResponse>({
    queryKey: caseKeys.list(cleanFilters),
    queryFn: () => api.get(`/cases${params ? `?${params}` : ""}`),
    enabled: options?.enabled ?? true,
  });
}

export function useCase(id: string | undefined) {
  return useQuery<CaseResponse>({
    queryKey: caseKeys.detail(id!),
    queryFn: () => api.get(`/cases/${id}`),
    enabled: !!id,
  });
}

export function useCaseHearings(caseId?: string) {
  return useQuery<{ hearings: HearingRecord[] }>({
    queryKey: ["cases", caseId, "hearings"],
    queryFn: () => api.get(`/cases/${caseId}/hearings`),
    enabled: Boolean(caseId),
  });
}

export function useCreateCase() {
  const qc = useQueryClient();
  return useMutation<CaseResponse, Error, CreateCasePayload>({
    mutationFn: (payload) => api.post("/cases", payload),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: caseKeys.all });
      qc.invalidateQueries({ queryKey: ["tasks"] });
      qc.invalidateQueries({ queryKey: ["reports"] });
      qc.invalidateQueries({ queryKey: ["calendar"] });
      qc.invalidateQueries({ queryKey: ["calendar", "events"] });
    },
  });
}

export function useUpdateCase() {
  const qc = useQueryClient();
  return useMutation<CaseResponse, Error, { id: string; data: Partial<CreateCasePayload> }>({
    mutationFn: ({ id, data }) => api.patch(`/cases/${id}`, data),
    onSuccess: (_data, vars) => {
      qc.invalidateQueries({ queryKey: caseKeys.detail(vars.id) });
      qc.invalidateQueries({ queryKey: caseKeys.all });
      qc.invalidateQueries({ queryKey: ["calendar"] });
      qc.invalidateQueries({ queryKey: ["calendar", "events"] });
      qc.invalidateQueries({ queryKey: ["reports"] });
    },
  });
}

export function useDeleteCase() {
  const qc = useQueryClient();
  return useMutation<{ message: string }, Error, string | { id: string; permanent?: boolean }>({
    mutationFn: (arg) => {
      const id = typeof arg === "string" ? arg : arg.id;
      const permanent = typeof arg === "object" && arg.permanent;
      return api.delete(`/cases/${id}${permanent ? "?permanent=true" : ""}`);
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: caseKeys.all });
      qc.invalidateQueries({ queryKey: ["tasks"] });
      qc.invalidateQueries({ queryKey: ["calendar"] });
      qc.invalidateQueries({ queryKey: ["calendar", "events"] });
    },
  });
}

export function useAddCaseParty() {
  const qc = useQueryClient();
  return useMutation<CaseResponse, Error, { caseId: string; party: CaseParty }>({
    mutationFn: ({ caseId, party }) => api.post(`/cases/${caseId}/parties`, party),
    onSuccess: (_data, vars) => {
      qc.invalidateQueries({ queryKey: caseKeys.detail(vars.caseId) });
      qc.invalidateQueries({ queryKey: caseKeys.all });
    },
  });
}

export function useRemoveCaseParty() {
  const qc = useQueryClient();
  return useMutation<CaseResponse, Error, { caseId: string; partyId: string }>({
    mutationFn: ({ caseId, partyId }) => api.delete(`/cases/${caseId}/parties/${partyId}`),
    onSuccess: (_data, vars) => {
      qc.invalidateQueries({ queryKey: caseKeys.detail(vars.caseId) });
      qc.invalidateQueries({ queryKey: caseKeys.all });
    },
  });
}

export function useLinkClientToCase() {
  const qc = useQueryClient();
  return useMutation<CaseResponse, Error, { caseId: string; clientId: string; clientRole?: string }>({
    mutationFn: ({ caseId, clientId, clientRole }) =>
      api.post(`/cases/${caseId}/link-client`, { clientId, clientRole }),
    onSuccess: (_data, vars) => {
      qc.invalidateQueries({ queryKey: caseKeys.detail(vars.caseId) });
      qc.invalidateQueries({ queryKey: caseKeys.all });
      qc.invalidateQueries({ queryKey: ["clients"] });
    },
  });
}

export function useAddCaseNote() {
  const qc = useQueryClient();
  return useMutation<CaseResponse, Error, { caseId: string; text: string }>({
    mutationFn: ({ caseId, text }) => api.post(`/cases/${caseId}/notes`, { text }),
    onSuccess: (_data, vars) => {
      qc.invalidateQueries({ queryKey: caseKeys.detail(vars.caseId) });
    },
  });
}

export interface RequestableCase {
  _id: string;
  number: string;
  title: string;
  court: string;
  practice: string;
  status: string;
  assignedToName: string;
  myRequestStatus: "pending" | "approved" | "rejected" | null;
  myRequestReason: string | null;
}

export function useRequestableCases() {
  return useQuery<{ cases: RequestableCase[] }>({
    queryKey: ["cases", "requestable"],
    queryFn: () => api.get("/cases/requestable"),
  });
}

export function useRequestCaseAccess() {
  const qc = useQueryClient();
  return useMutation<{ message: string }, Error, { caseId: string; reason: string }>({
    mutationFn: ({ caseId, reason }) => api.post(`/cases/${caseId}/request-access`, { reason }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["cases", "requestable"] });
      qc.invalidateQueries({ queryKey: caseKeys.all });
    },
  });
}

export function useReviewCaseAccessRequest() {
  const qc = useQueryClient();
  return useMutation<
    { message: string },
    Error,
    { caseId: string; requestId: string; status: "approved" | "rejected" }
  >({
    mutationFn: ({ caseId, requestId, status }) =>
      api.patch(`/cases/${caseId}/access-requests/${requestId}`, { status }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: caseKeys.all });
      qc.invalidateQueries({ queryKey: ["admin", "approvals"] });
    },
  });
}

export function useForwardCase() {
  const qc = useQueryClient();
  return useMutation<
    CaseResponse,
    Error,
    { caseId?: string; id?: string; toUserId: string; note?: string }
  >({
    mutationFn: ({ caseId, id, toUserId, note }) => {
      const targetId = caseId || id;
      return api.post(`/cases/${targetId}/forward`, { toUserId, note });
    },
    onSuccess: (_data, vars) => {
      const targetId = vars.caseId || vars.id;
      if (targetId) {
        qc.invalidateQueries({ queryKey: caseKeys.detail(targetId) });
      }
      qc.invalidateQueries({ queryKey: caseKeys.all });
      qc.invalidateQueries({ queryKey: ["notifications"] });
    },
  });
}

export function useReassignCase() {
  const qc = useQueryClient();
  return useMutation<
    CaseResponse,
    Error,
    { caseId?: string; id?: string; toUserId: string; note?: string }
  >({
    mutationFn: ({ caseId, id, toUserId, note }) => {
      const targetId = caseId || id;
      return api.post(`/cases/${targetId}/reassign`, { toUserId, note });
    },
    onSuccess: (_data, vars) => {
      const targetId = vars.caseId || vars.id;
      if (targetId) {
        qc.invalidateQueries({ queryKey: caseKeys.detail(targetId) });
      }
      qc.invalidateQueries({ queryKey: caseKeys.all });
      qc.invalidateQueries({ queryKey: ["notifications"] });
    },
  });
}

export function useRequestCaseDeletion() {
  const qc = useQueryClient();
  return useMutation<
    { case: CaseRecord; message: string },
    Error,
    { caseId: string; reason: string }
  >({
    mutationFn: ({ caseId, reason }) => api.post(`/cases/${caseId}/request-deletion`, { reason }),
    onSuccess: (_data, vars) => {
      qc.invalidateQueries({ queryKey: caseKeys.detail(vars.caseId) });
      qc.invalidateQueries({ queryKey: caseKeys.all });
      qc.invalidateQueries({ queryKey: ["admin", "approvals"] });
      qc.invalidateQueries({ queryKey: ["notifications"] });
    },
  });
}
export function useCompleteCase() {
  const qc = useQueryClient();
  return useMutation<
    { case: CaseRecord; message: string; pendingApproval?: boolean },
    Error,
    { caseId: string; note?: string }
  >({
    mutationFn: ({ caseId, note }) => api.post(`/cases/${caseId}/complete`, { note }),
    onSuccess: (_data, vars) => {
      qc.invalidateQueries({ queryKey: caseKeys.detail(vars.caseId) });
      qc.invalidateQueries({ queryKey: caseKeys.all });
      qc.invalidateQueries({ queryKey: ["tasks"] });
      qc.invalidateQueries({ queryKey: ["admin", "approvals"] });
      qc.invalidateQueries({ queryKey: ["notifications"] });
    },
  });
}

export function useReopenCase() {
  const qc = useQueryClient();
  return useMutation<{ case: CaseRecord; message: string }, Error, { caseId: string }>({
    mutationFn: ({ caseId }) => api.post(`/cases/${caseId}/reopen`, {}),
    onSuccess: (_data, vars) => {
      qc.invalidateQueries({ queryKey: caseKeys.detail(vars.caseId) });
      qc.invalidateQueries({ queryKey: caseKeys.all });
      qc.invalidateQueries({ queryKey: ["tasks"] });
      qc.invalidateQueries({ queryKey: ["admin", "approvals"] });
      qc.invalidateQueries({ queryKey: ["notifications"] });
    },
  });
}
