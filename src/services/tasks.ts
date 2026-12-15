import { useQuery, useMutation, useQueryClient, type QueryClient } from "@tanstack/react-query";
import { api, ApiError } from "./api";
import { reportKeys } from "./reports";

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export interface ChecklistSubItem {
  _id?: string;
  id?: string;
  text: string;
  done: boolean;
}

export interface ChecklistItem {
  _id?: string;
  id?: string;
  text: string;
  done: boolean;
  subItems?: ChecklistSubItem[];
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

export interface CallReminder {
  _id?: string;
  clientName: string;
  phone: string;
  scheduledAt: string;
  notes: string;
  completed: boolean;
}

export interface ChecklistTemplate {
  name: string;
  items: string[];
}

export interface AgentDirectoryEntry {
  name: string;
  phone?: string;
}

export interface TaskOptions {
  categories: string[];
  checklistTemplates: ChecklistTemplate[];
  agents: string[];
  agentDirectory?: AgentDirectoryEntry[];
}

export interface StaffMember {
  _id: string;
  name: string;
}

export interface TaskOptionsResponse extends TaskOptions {
  staff: StaffMember[];
}

export interface TaskRecord {
  _id: string;
  title: string;
  description: string;
  notes?: string;
  category: string;
  priority: "High" | "Medium" | "Low";
  status: "pending" | "in_progress" | "pending_approval" | "completed" | "overdue";
  deadline: string | null;
  assignedTo?: { _id: string; name: string; email?: string; title?: string; role?: string; avatar?: string; avatarUrl?: string };
  assignedUsers?: Array<{ _id: string; name: string; email?: string; title?: string; role?: string; avatar?: string; avatarUrl?: string }>;
  assignedBy?: { _id: string; name: string; email?: string; title?: string };
  assignedAt?: string | null;
  startedAt?: string | null;
  completedAt?: string | null;
  submittedForApprovalAt?: string | null;
  approvedAt?: string | null;
  rejectedAt?: string | null;
  rejectionReason?: string;
  rejectedBy?: { _id: string; name: string; email?: string } | string | null;
  rejectedByName?: string;
  localPath?: string;
  assignmentHistory?: AssignmentHistoryEntry[];
  caseId?: string | { _id: string; title: string; number?: string; parties?: Array<{ name?: string; role?: string; type?: string; clientId?: any }> } | null;
  caseName?: string;
  clientId?: string | { _id: string; name: string; phone?: string } | null;
  clientName?: string;
  clientPhone?: string;
  checklist: ChecklistItem[];
  documents?: Array<{
    _id: string;
    name: string;
    originalName?: string;
    size?: number;
    sizeFormatted?: string;
    mimeType?: string;
    state?: string;
    createdAt?: string;
    uploadedBy?: any;
    version?: number;
  }>;
  callReminder?: CallReminder;
  agent?: string;
  agentPhone?: string;
  isCall?: boolean;
  mainCategory?: string;
  subCategory?: string;
  categoryPath?: string[];
  customCategory?: string;
  remarks?: Array<{
    _id?: string;
    id?: string;
    text: string;
    author?: string;
    authorName?: string;
    authorId?: any;
    createdAt: string;
  }>;
  pendingReassignment?: boolean;
  pendingDeletion?: boolean;
  deletionReason?: string;
  updatedBy?: { _id: string; name: string; email?: string } | string;
  createdBy: string | { _id: string; name: string; email?: string };
  createdAt: string;
  updatedAt: string;
}

export interface TasksResponse {
  tasks: TaskRecord[];
  total: number;
  page: number;
  totalPages: number;
  stats?: {
    total: number;
    overdue: number;
    dueToday: number;
    inProgress: number;
    inReview: number;
    completed: number;
    calls: number;
  };
}

export interface CreateTaskPayload {
  title: string;
  description?: string | undefined;
  category?: string | undefined;
  priority?: string | undefined;
  status?: "pending" | "in_progress" | "pending_approval" | "completed" | "overdue" | undefined;
  deadline?: string | undefined;
  assignedTo?: string | string[] | undefined;
  assignedUsers?: string[] | undefined;
  localPath?: string | undefined;
  caseId?: string | null | undefined;
  clientId?: string | null | undefined;
  checklist?: { text: string; done: boolean; subItems?: { text: string; done: boolean }[] }[] | undefined;
  callReminder?: {
    clientName: string;
    phone: string;
    scheduledAt: string;
    notes: string;
    completed?: boolean | undefined;
  } | undefined;
  agent?: string | undefined;
  agentPhone?: string | undefined;
  isCall?: boolean | undefined;
  mainCategory?: string | undefined;
  subCategory?: string | undefined;
  categoryPath?: string[] | undefined;
  customCategory?: string | undefined;
  remark?: string | undefined;
  note?: string | undefined;
  notes?: string | undefined;
  documentIds?: string[] | undefined;
  completionNote?: string | undefined;
}

export type UpdateTaskPayload = Partial<CreateTaskPayload>;

// ---------------------------------------------------------------------------
// Query keys
// ---------------------------------------------------------------------------

export const taskKeys = {
  all: ["tasks"] as const,
  list: (filters: Record<string, string>) => ["tasks", "list", filters] as const,
  lists: () => ["tasks"] as const,
  detail: (id: string) => ["tasks", id] as const,
  options: ["tasks", "options"] as const,
};

// ---------------------------------------------------------------------------
// Hooks
// ---------------------------------------------------------------------------

export function useTasks(filters: Record<string, string> = {}, options?: { enabled?: boolean }) {
  const params = new URLSearchParams(filters).toString();
  return useQuery<TasksResponse>({
    queryKey: taskKeys.list(filters),
    queryFn: () => api.get(`/tasks${params ? `?${params}` : ""}`),
    enabled: options?.enabled ?? true,
  });
}

export function useTask(id?: string | null, initialData?: TaskRecord) {
  return useQuery<{ task: TaskRecord }>({
    queryKey: taskKeys.detail(id || ""),
    queryFn: () => api.get(`/tasks/${id}`),
    enabled: Boolean(id),
    placeholderData: initialData ? { task: initialData } : undefined,
    staleTime: 0,
  });
}

export function updateTaskInQueryCache(qc: QueryClient, updatedTask: TaskRecord) {
  if (!updatedTask?._id) return;
  qc.setQueryData(taskKeys.detail(updatedTask._id), { task: updatedTask });
  qc.setQueriesData<TasksResponse>({ queryKey: taskKeys.all }, (old?: TasksResponse) => {
    if (!old || !Array.isArray(old.tasks)) return old;
    return {
      ...old,
      tasks: old.tasks.map((t: TaskRecord) => (t._id === updatedTask._id ? { ...t, ...updatedTask } : t)),
    };
  });
}

export function useTaskOptions() {
  return useQuery<TaskOptionsResponse>({
    queryKey: taskKeys.options,
    queryFn: () => api.get("/tasks/options"),
    staleTime: 5 * 60 * 1000,
  });
}

export function useCreateTask() {
  const qc = useQueryClient();
  return useMutation<{ task: TaskRecord }, Error, CreateTaskPayload>({
    mutationFn: (payload) => api.post("/tasks", payload),
    onSuccess: (res) => {
      if (res?.task) updateTaskInQueryCache(qc, res.task);
      qc.invalidateQueries({ queryKey: taskKeys.all });
      qc.invalidateQueries({ queryKey: reportKeys.all });
      qc.invalidateQueries({ queryKey: ["notifications"] });
    },
  });
}

export function useUpdateTask() {
  const qc = useQueryClient();
  return useMutation<{ task: TaskRecord }, Error, { id: string; data: Partial<CreateTaskPayload> }>({
    mutationFn: ({ id, data }) => api.patch(`/tasks/${id}`, data),
    onSuccess: (res, vars) => {
      if (res?.task) updateTaskInQueryCache(qc, res.task);
      qc.invalidateQueries({ queryKey: taskKeys.detail(vars.id) });
      qc.invalidateQueries({ queryKey: taskKeys.all });
      qc.invalidateQueries({ queryKey: reportKeys.all });
      qc.invalidateQueries({ queryKey: ["notifications"] });
    },
  });
}

export interface DeleteTaskResult {
  message: string;
  alreadyDeleted?: boolean;
}

export function removeTaskFromQueryCache(qc: QueryClient, taskId: string) {
  if (!taskId) return;
  qc.removeQueries({ queryKey: taskKeys.detail(taskId) });
  qc.removeQueries({ queryKey: ["task", taskId] });
  qc.setQueriesData<TasksResponse>({ queryKey: taskKeys.all }, (old?: TasksResponse) => {
    if (!old || !Array.isArray(old.tasks)) return old;
    return {
      ...old,
      tasks: old.tasks.filter((t: TaskRecord) => t._id !== taskId && (t as any).id !== taskId),
      total: Math.max(0, (old.total ?? old.tasks.length) - 1),
    };
  });
}

export function useDeleteTask() {
  const qc = useQueryClient();
  return useMutation<DeleteTaskResult, Error, string>({
    mutationFn: async (id: string) => {
      try {
        return await api.delete<DeleteTaskResult>(`/tasks/${id}`);
      } catch (err) {
        if (err instanceof ApiError && err.status === 404) {
          return {
            message: "Task was already deleted or is no longer available.",
            alreadyDeleted: true,
          };
        }
        throw err;
      }
    },
    onMutate: (taskId: string) => {
      removeTaskFromQueryCache(qc, taskId);
    },
    onSuccess: (_data, taskId) => {
      removeTaskFromQueryCache(qc, taskId);
      qc.invalidateQueries({ queryKey: taskKeys.all });
      qc.invalidateQueries({ queryKey: ["calendar"] });
      qc.invalidateQueries({ queryKey: reportKeys.all });
      qc.invalidateQueries({ queryKey: ["notifications"] });
    },
    onError: () => {
      qc.invalidateQueries({ queryKey: taskKeys.all });
    },
  });
}

export function useToggleChecklistItem() {
  const qc = useQueryClient();
  return useMutation<
    { task: TaskRecord },
    Error,
    { taskId: string; itemId: string; done?: boolean; text?: string; itemText?: string; subItems?: ChecklistSubItem[] }
  >({
    mutationFn: ({ taskId, itemId, ...body }) =>
      api.patch(`/tasks/${taskId}/checklist/${itemId}`, body),
    onSuccess: (res, vars) => {
      if (res?.task) updateTaskInQueryCache(qc, res.task);
      qc.invalidateQueries({ queryKey: taskKeys.detail(vars.taskId) });
      qc.invalidateQueries({ queryKey: taskKeys.all });
      qc.invalidateQueries({ queryKey: reportKeys.all });
    },
  });
}

export function useAddChecklistItem() {
  const qc = useQueryClient();
  return useMutation<{ task: TaskRecord }, Error, { taskId: string; text: string; subItems?: ChecklistSubItem[] }>({
    mutationFn: ({ taskId, text, subItems }) =>
      api.post(`/tasks/${taskId}/checklist`, { text, subItems }),
    onSuccess: (res, vars) => {
      if (res?.task) updateTaskInQueryCache(qc, res.task);
      qc.invalidateQueries({ queryKey: taskKeys.detail(vars.taskId) });
      qc.invalidateQueries({ queryKey: taskKeys.all });
      qc.invalidateQueries({ queryKey: reportKeys.all });
    },
  });
}

export function useDeleteChecklistItem() {
  const qc = useQueryClient();
  return useMutation<{ task: TaskRecord }, Error, { taskId: string; itemId: string; text?: string }>({
    mutationFn: ({ taskId, itemId, text }) =>
      api.delete(
        `/tasks/${taskId}/checklist/${encodeURIComponent(itemId)}${text ? `?text=${encodeURIComponent(text)}` : ""}`
      ),
    onSuccess: (res, vars) => {
      if (res?.task) updateTaskInQueryCache(qc, res.task);
      qc.invalidateQueries({ queryKey: taskKeys.detail(vars.taskId) });
      qc.invalidateQueries({ queryKey: taskKeys.all });
      qc.invalidateQueries({ queryKey: reportKeys.all });
    },
  });
}

export function useAddChecklistSubItem() {
  const qc = useQueryClient();
  return useMutation<{ task: TaskRecord }, Error, { taskId: string; itemId: string; text: string }>({
    mutationFn: ({ taskId, itemId, text }) =>
      api.post(`/tasks/${taskId}/checklist/${encodeURIComponent(itemId)}/subitems`, { text }),
    onSuccess: (res, vars) => {
      if (res?.task) updateTaskInQueryCache(qc, res.task);
      qc.invalidateQueries({ queryKey: taskKeys.detail(vars.taskId) });
      qc.invalidateQueries({ queryKey: taskKeys.all });
      qc.invalidateQueries({ queryKey: reportKeys.all });
    },
  });
}

export function useToggleChecklistSubItem() {
  const qc = useQueryClient();
  return useMutation<
    { task: TaskRecord },
    Error,
    {
      taskId: string;
      itemId: string;
      subId: string;
      done?: boolean;
      text?: string;
      subText?: string;
      itemText?: string;
      itemIndex?: number;
      subIndex?: number;
    }
  >({
    mutationFn: ({ taskId, itemId, subId, done, text, subText, itemText, itemIndex, subIndex }) =>
      api.patch(`/tasks/${taskId}/checklist/${encodeURIComponent(itemId)}`, {
        subItemId: subId,
        subDone: done,
        subText: text || subText,
        itemText,
        itemIndex,
        subIndex,
      }),
    onSuccess: (res, vars) => {
      if (res?.task) updateTaskInQueryCache(qc, res.task);
      qc.invalidateQueries({ queryKey: taskKeys.detail(vars.taskId) });
      qc.invalidateQueries({ queryKey: taskKeys.all });
      qc.invalidateQueries({ queryKey: reportKeys.all });
    },
  });
}

export function useDeleteChecklistSubItem() {
  const qc = useQueryClient();
  return useMutation<{ task: TaskRecord }, Error, { taskId: string; itemId: string; subId: string; subText?: string }>({
    mutationFn: ({ taskId, itemId, subId, subText }) =>
      api.delete(
        `/tasks/${taskId}/checklist/${encodeURIComponent(itemId)}/subitems/${encodeURIComponent(subId)}${subText ? `?subText=${encodeURIComponent(subText)}` : ""}`
      ),
    onSuccess: (res, vars) => {
      if (res?.task) updateTaskInQueryCache(qc, res.task);
      qc.invalidateQueries({ queryKey: taskKeys.detail(vars.taskId) });
      qc.invalidateQueries({ queryKey: taskKeys.all });
      qc.invalidateQueries({ queryKey: reportKeys.all });
    },
  });
}

export function useUpdateChecklistSubItem() {
  const qc = useQueryClient();
  return useMutation<
    { task: TaskRecord },
    Error,
    { taskId: string; itemId: string; subId: string; text?: string; done?: boolean; oldText?: string }
  >({
    mutationFn: ({ taskId, itemId, subId, text, done, oldText }) =>
      api.patch(`/tasks/${taskId}/checklist/${encodeURIComponent(itemId)}/subitems/${encodeURIComponent(subId)}`, { text, done, oldText }),
    onSuccess: (res, vars) => {
      if (res?.task) updateTaskInQueryCache(qc, res.task);
      qc.invalidateQueries({ queryKey: taskKeys.detail(vars.taskId) });
      qc.invalidateQueries({ queryKey: taskKeys.all });
      qc.invalidateQueries({ queryKey: reportKeys.all });
    },
  });
}

export const useAddSubItem = useAddChecklistSubItem;
export const useToggleSubItem = useToggleChecklistSubItem;
export const useDeleteSubItem = useDeleteChecklistSubItem;
export const useUpdateSubItem = useUpdateChecklistSubItem;

export function useApproveTask() {
  const qc = useQueryClient();
  return useMutation<{ task: TaskRecord }, Error, { taskId: string; remark?: string }>({
    mutationFn: ({ taskId, remark }) => api.post(`/tasks/${taskId}/approve`, remark ? { remark } : {}),
    onSuccess: (res, vars) => {
      if (res?.task) updateTaskInQueryCache(qc, res.task);
      qc.invalidateQueries({ queryKey: taskKeys.detail(vars.taskId) });
      qc.invalidateQueries({ queryKey: taskKeys.all });
      qc.invalidateQueries({ queryKey: reportKeys.all });
      qc.invalidateQueries({ queryKey: ["notifications"] });
    },
  });
}

export function useRejectTask() {
  const qc = useQueryClient();
  return useMutation<{ task: TaskRecord }, Error, { taskId: string; reason?: string }>({
    mutationFn: ({ taskId, reason }) => api.post(`/tasks/${taskId}/reject`, { reason }),
    onSuccess: (res, vars) => {
      if (res?.task) updateTaskInQueryCache(qc, res.task);
      qc.invalidateQueries({ queryKey: taskKeys.detail(vars.taskId) });
      qc.invalidateQueries({ queryKey: taskKeys.all });
      qc.invalidateQueries({ queryKey: reportKeys.all });
      qc.invalidateQueries({ queryKey: ["notifications"] });
    },
  });
}

export function useForwardTask() {
  const qc = useQueryClient();
  return useMutation<{ task: TaskRecord }, Error, { taskId: string; toUserId: string; note?: string }>({
    mutationFn: ({ taskId, toUserId, note }) =>
      api.post(`/tasks/${taskId}/forward`, { toUserId, note }),
    onSuccess: (res, vars) => {
      if (res?.task) updateTaskInQueryCache(qc, res.task);
      qc.invalidateQueries({ queryKey: taskKeys.detail(vars.taskId) });
      qc.invalidateQueries({ queryKey: taskKeys.all });
      qc.invalidateQueries({ queryKey: ["notifications"] });
    },
  });
}

export function useReassignTask() {
  const qc = useQueryClient();
  return useMutation<{ task: TaskRecord }, Error, { taskId: string; toUserId: string; note?: string }>({
    mutationFn: ({ taskId, toUserId, note }) =>
      api.post(`/tasks/${taskId}/reassign`, { toUserId, note }),
    onSuccess: (res, vars) => {
      if (res?.task) updateTaskInQueryCache(qc, res.task);
      qc.invalidateQueries({ queryKey: taskKeys.detail(vars.taskId) });
      qc.invalidateQueries({ queryKey: taskKeys.all });
      qc.invalidateQueries({ queryKey: ["notifications"] });
    },
  });
}

export function useRequestTaskAssignment() {
  const qc = useQueryClient();
  return useMutation<{ task: TaskRecord; message: string }, Error, { taskId: string; targetUserId: string; reason: string }>({
    mutationFn: ({ taskId, targetUserId, reason }) =>
      api.post(`/tasks/${taskId}/request-assignment`, { targetUserId, reason }),
    onSuccess: (res, vars) => {
      if (res?.task) updateTaskInQueryCache(qc, res.task);
      qc.invalidateQueries({ queryKey: taskKeys.detail(vars.taskId) });
      qc.invalidateQueries({ queryKey: taskKeys.all });
      qc.invalidateQueries({ queryKey: ["admin", "approvals"] });
      qc.invalidateQueries({ queryKey: ["notifications"] });
    },
  });
}

export function useRequestTaskDeletion() {
  const qc = useQueryClient();
  return useMutation<{ task: TaskRecord; message: string }, Error, { taskId: string; reason: string }>({
    mutationFn: ({ taskId, reason }) =>
      api.post(`/tasks/${taskId}/request-deletion`, { reason }),
    onSuccess: (res, vars) => {
      if (res?.task) updateTaskInQueryCache(qc, res.task);
      qc.invalidateQueries({ queryKey: taskKeys.detail(vars.taskId) });
      qc.invalidateQueries({ queryKey: taskKeys.all });
      qc.invalidateQueries({ queryKey: ["admin", "approvals"] });
      qc.invalidateQueries({ queryKey: ["notifications"] });
    },
  });
}

export function useAddTaskRemark() {
  const qc = useQueryClient();
  return useMutation<{ task: TaskRecord; remark: any }, Error, { taskId: string; text: string }>({
    mutationFn: ({ taskId, text }) =>
      api.post(`/tasks/${taskId}/remarks`, { text }),
    onSuccess: (res, vars) => {
      if (res?.task) updateTaskInQueryCache(qc, res.task);
      qc.invalidateQueries({ queryKey: taskKeys.detail(vars.taskId) });
      qc.invalidateQueries({ queryKey: taskKeys.all });
    },
  });
}

export interface TaskAuditLog {
  _id: string;
  userId: string;
  userName: string;
  action: string;
  resource: string;
  resourceId?: string;
  resourceName?: string;
  details?: string;
  metadata?: {
    diffs?: string[];
    [key: string]: any;
  };
  createdAt: string;
}

export function useTaskAuditLogs(taskId?: string | null) {
  return useQuery<{ logs: TaskAuditLog[] }>({
    queryKey: ["task-audit-logs", taskId],
    queryFn: () => api.get<{ logs: TaskAuditLog[] }>(`/tasks/${taskId}/audit-logs`),
    enabled: Boolean(taskId),
    staleTime: 5 * 1000,
  });
}

export interface PostponeTaskReminderPayload {
  postponeUntil?: string;
  preset?: "later_today" | "tomorrow" | "next_week";
  reason?: string;
}

export function usePostponeTaskReminder() {
  const qc = useQueryClient();
  return useMutation<
    { success: boolean; message: string; postponedUntil: string; reason?: string | null },
    Error,
    { taskId: string; data: PostponeTaskReminderPayload }
  >({
    mutationFn: ({ taskId, data }) => api.post(`/tasks/${taskId}/reminders/postpone`, data),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: taskKeys.all });
      qc.invalidateQueries({ queryKey: ["tasks", "pending-reminders"] });
    },
  });
}

export interface BulkPostponeTasksPayload {
  taskIds: string[];
  postponeUntil?: string;
  preset?: "later_today" | "tomorrow" | "next_week";
  reason?: string;
}

export interface BulkPostponeResult {
  success: boolean;
  message: string;
  updatedCount: number;
  failedCount: number;
  failedIds: Array<{ taskId: string; reason: string }>;
  postponedUntil: string;
}

export function useBulkPostponeTaskReminders() {
  const qc = useQueryClient();
  return useMutation<BulkPostponeResult, Error, BulkPostponeTasksPayload>({
    mutationFn: (data) => api.post("/tasks/reminders/postpone-bulk", data),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: taskKeys.all });
      qc.invalidateQueries({ queryKey: ["tasks", "pending-reminders"] });
    },
  });
}

export function useUpdateTaskDeadline() {
  const qc = useQueryClient();
  return useMutation<
    { success: boolean; message: string; task: TaskRecord },
    Error,
    { taskId: string; deadline: string | null }
  >({
    mutationFn: ({ taskId, deadline }) => api.patch(`/tasks/${taskId}/deadline`, { deadline }),
    onSuccess: (res, vars) => {
      if (res?.task) updateTaskInQueryCache(qc, res.task);
      qc.invalidateQueries({ queryKey: taskKeys.detail(vars.taskId) });
      qc.invalidateQueries({ queryKey: taskKeys.all });
      qc.invalidateQueries({ queryKey: ["calendar"] });
    },
  });
}




