import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { api } from "./api";

// ---------------------------------------------------------------------------
// Types (mirrors server models)
// ---------------------------------------------------------------------------

export interface SubClient {
  _id?: string;
  name: string;
  relationship: string;
  phone?: string;
  email?: string;
  aadhar?: string;
  pan?: string;
  notes?: string;
}

export interface AssignedUser {
  _id: string;
  name: string;
  email: string;
  title?: string;
  initials?: string;
}

export interface ExtraContact {
  name: string;
  phone: string;
}

export interface ClientRecord {
  _id: string;
  type: "Individual" | "Corporate";
  tag: "Active" | "VIP" | "Corporate" | "Individual" | "Archived";
  name: string;
  phone: string;
  extraContacts?: ExtraContact[];
  email: string;
  address: string;
  aadhar: string;
  pan: string;
  kyc: "Verified" | "Pending" | "Rejected";
  notes?: string;
  assignedTo?: (string | AssignedUser)[];
  promisedCompletionDate?: string | null;
  propertyDetails?: {
    address: string;
    surveyNo: string;
    chsName: string;
    sector: string;
    plot: string;
    area: string;
  };
  subClients: SubClient[];
  createdBy: string;
  createdAt: string;
  updatedAt: string;
}

export interface ClientsResponse {
  clients: ClientRecord[];
  total: number;
  page: number;
  totalPages: number;
}

export interface ClientResponse {
  client: ClientRecord;
}

export interface CreateClientPayload {
  type?: string;
  tag?: string;
  name: string;
  phone?: string;
  extraContacts?: ExtraContact[];
  email?: string;
  address?: string;
  aadhar?: string;
  pan?: string;
  notes?: string;
  assignedTo?: string[];
  promisedCompletionDate?: string | null;
  kyc?: "Verified" | "Pending" | "Rejected";
  propertyDetails?: ClientRecord["propertyDetails"];
  subClients?: SubClient[];
}

export interface ClientCase {
  _id: string;
  number: string;
  courtCaseId?: string;
  title: string;
  practice?: string;
  status: string;
  assignedTo?: {
    _id: string;
    name: string;
    email: string;
  } | null;
  nextHearing?: string | null;
  parties?: {
    name: string;
    role: string;
    type: string;
    clientId?: string;
  }[];
  createdAt: string;
}

export interface ClientCasesResponse {
  cases: ClientCase[];
  total: number;
}

export interface ClientDocument {
  _id: string;
  name: string;
  kind?: string;
  mimeType?: string;
  size: number;
  sizeFormatted?: string;
  caseId?: {
    _id: string;
    number: string;
    title: string;
  } | string | null;
  clientId?: string | null;
  version?: number;
  tags?: string[];
  state?: string;
  uploadedBy?: {
    _id: string;
    name: string;
  } | string;
  createdAt: string;
  updatedAt?: string;
}

export interface ClientDocumentsResponse {
  documents: ClientDocument[];
  total: number;
}

// ---------------------------------------------------------------------------
// Query keys
// ---------------------------------------------------------------------------

export const clientKeys = {
  all: ["clients"] as const,
  list: (filters: Record<string, string>) => ["clients", "list", filters] as const,
  detail: (id: string) => ["clients", id] as const,
  cases: (clientId: string) => ["clients", clientId, "cases"] as const,
  documents: (clientId: string) => ["clients", clientId, "documents"] as const,
};

// ---------------------------------------------------------------------------
// Hooks
// ---------------------------------------------------------------------------

export function useClients(filters: Record<string, string> = {}) {
  const params = new URLSearchParams(filters).toString();
  return useQuery<ClientsResponse>({
    queryKey: clientKeys.list(filters),
    queryFn: () => api.get(`/clients${params ? `?${params}` : ""}`),
  });
}

export function useClient(id: string | undefined) {
  return useQuery<ClientResponse>({
    queryKey: clientKeys.detail(id!),
    queryFn: () => api.get(`/clients/${id}`),
    enabled: !!id,
  });
}

export function useClientCases(clientId: string | undefined) {
  return useQuery<ClientCasesResponse>({
    queryKey: clientKeys.cases(clientId!),
    queryFn: () => api.get(`/clients/${clientId}/cases`),
    enabled: !!clientId,
  });
}

export function useClientDocuments(clientId: string | undefined) {
  return useQuery<ClientDocumentsResponse>({
    queryKey: clientKeys.documents(clientId!),
    queryFn: () => api.get(`/clients/${clientId}/documents`),
    enabled: !!clientId,
  });
}

export function useCreateClient() {
  const qc = useQueryClient();
  return useMutation<ClientResponse, Error, CreateClientPayload>({
    mutationFn: (payload) => api.post("/clients", payload),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: clientKeys.all });
    },
  });
}

export function useUpdateClient() {
  const qc = useQueryClient();
  return useMutation<ClientResponse, Error, { id: string; data: Partial<CreateClientPayload> }>({
    mutationFn: ({ id, data }) => api.patch(`/clients/${id}`, data),
    onSuccess: (_data, vars) => {
      qc.invalidateQueries({ queryKey: clientKeys.detail(vars.id) });
      qc.invalidateQueries({ queryKey: clientKeys.all });
    },
  });
}

export function useDeleteClient() {
  const qc = useQueryClient();
  return useMutation<{ message: string }, Error, { id: string; permanent?: boolean } | string>({
    mutationFn: (param) => {
      const id = typeof param === "string" ? param : param.id;
      const permanent = typeof param === "object" ? param.permanent : false;
      return api.delete(`/clients/${id}${permanent ? "?permanent=true" : ""}`);
    },
    onSuccess: async (_data, param) => {
      const deletedId = typeof param === "string" ? param : param.id;
      const isPermanent = typeof param === "object" ? Boolean(param.permanent) : false;
      qc.setQueriesData<ClientsResponse>({ queryKey: clientKeys.lists() }, (old) => {
        if (!old || !Array.isArray(old.clients)) return old;
        // Remove immediately from active/non-archived cached lists (or all lists if permanent)
        const nextClients = old.clients.filter((c) => {
          if (c._id !== deletedId) return true;
          return !isPermanent && c.tag === "Archived";
        });
        return {
          ...old,
          clients: nextClients,
          total: Math.max(0, (old.total ?? old.clients.length) - (old.clients.length - nextClients.length)),
        };
      });
      await qc.invalidateQueries({ queryKey: clientKeys.all });
      qc.invalidateQueries({ queryKey: ["cases"] });
      qc.invalidateQueries({ queryKey: ["tasks"] });
      qc.invalidateQueries({ queryKey: ["reports"] });
    },
  });
}

export function useClientDeletionPreview(clientId: string | undefined, enabled = false) {
  return useQuery<{
    client: { _id: string; name: string; tag: string; type: string };
    caseCount: number;
    taskCount: number;
    documentCount: number;
  }>({
    queryKey: ["clients", clientId, "deletionPreview"],
    queryFn: () => api.get(`/clients/${clientId}/deletion-preview`),
    enabled: !!clientId && enabled,
  });
}

export function useRecordClientVisit() {
  const qc = useQueryClient();
  return useMutation<
    { message: string; visits: any[] },
    Error,
    { clientId: string; purpose: string; notes?: string; caseId?: string; handledBy?: string }
  >({
    mutationFn: ({ clientId, ...data }) => api.post(`/clients/${clientId}/visits`, data),
    onSuccess: (_data, vars) => {
      qc.invalidateQueries({ queryKey: clientKeys.detail(vars.clientId) });
      qc.invalidateQueries({ queryKey: ["reports", "clientDetail", vars.clientId] });
      qc.invalidateQueries({ queryKey: ["reports", "clientReports"] });
    },
  });
}

