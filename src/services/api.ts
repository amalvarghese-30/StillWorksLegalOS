// ---------------------------------------------------------------------------
// Base API client for StillWorks LegalOS
// ---------------------------------------------------------------------------
// The access token is held in memory only (never persisted) so it cannot be
// exfiltrated via a localStorage XSS. On a fresh page load it is restored by
// calling /auth/refresh, which reads the refresh token from the httpOnly cookie
// (web) or from the OS-level safeStorage vault (Electron desktop).
// ---------------------------------------------------------------------------

import { isElectron } from "@/platform";
export { isElectron };

function sanitizeApiUrl(url: string): string {
  return url.replace("api.legalos.stillworks.in", "api-legalos.stillworks.in");
}

export function getApiBase(): string {
  // 1. Explicit environment variable takes precedence (development or production)
  const envUrl = import.meta.env["VITE_API_URL"];
  if (envUrl && typeof envUrl === "string" && envUrl.trim()) {
    const sanitized = sanitizeApiUrl(envUrl.trim().replace(/\/+$/, ""));
    return sanitized.endsWith("/api") ? sanitized : `${sanitized}/api`;
  }

  // 2. Web browser: if accessed via production domain legalos.stillworks.in or any stillworks.in subdomain
  if (typeof window !== "undefined" && window.location) {
    const hostname = window.location.hostname;
    if (hostname === "legalos.stillworks.in" || hostname.endsWith(".stillworks.in")) {
      return "https://api-legalos.stillworks.in/api";
    }

    // Localhost or custom LAN dev: use current origin + /api (Vite dev server proxies /api to backend)
    if (window.location.origin && window.location.origin.startsWith("http")) {
      return `${window.location.origin}/api`;
    }
  }

  // 3. Electron desktop application: default to production cloud API
  if (isElectron()) {
    return "https://api-legalos.stillworks.in/api";
  }

  // 4. Fallback for local desktop development (default to localhost:3001)
  const defaultPort = import.meta.env["VITE_BACKEND_PORT"] || "3001";
  return `http://localhost:${defaultPort}/api`;
}

export const API_URL = sanitizeApiUrl(import.meta.env["VITE_API_URL"] || getApiBase());
export const API_BASE = getApiBase();

function electronApi() {
  return typeof window !== "undefined" ? (window.electronAPI ?? null) : null;
}

export function clientTypeHeaders(): Record<string, string> {
  return isElectron() ? { "x-client-type": "electron" } : {};
}

// ---------------------------------------------------------------------------
// Token management
// ---------------------------------------------------------------------------

// Access token is in-memory only.
let accessToken: string | null = null;
let sessionRefreshToken: string | null = null; // In-memory runtime refresh token for Electron when rememberMe=false

export function getAccessToken(): string | null {
  return accessToken;
}

export function setAccessToken(token: string | null): void {
  accessToken = token;
}

export const REMEMBER_ME_KEY = "stillworks.remember_me";

// Persist tokens after login/refresh.
// - access token: in-memory only.
// - refresh token:
//     * Electron desktop: persisted in OS safeStorage vault via IPC.
//     * Modern Web: handled exclusively via HttpOnly Secure SameSite cookie; never exposed to JS.
export async function persistTokens(
  newAccessToken: string,
  newRefreshToken?: string,
  rememberMe?: boolean
): Promise<void> {
  accessToken = newAccessToken;

  if (isElectron()) {
    if (newRefreshToken) {
      sessionRefreshToken = newRefreshToken;
    }

    if (rememberMe !== undefined) {
      if (rememberMe) {
        window.localStorage.setItem(REMEMBER_ME_KEY, "true");
      } else {
        window.localStorage.removeItem(REMEMBER_ME_KEY);
      }
    }

    const shouldPersist = rememberMe ?? (window.localStorage.getItem(REMEMBER_ME_KEY) === "true");

    if (newRefreshToken) {
      if (shouldPersist) {
        await electronApi()?.saveRefreshToken(newRefreshToken);
      } else {
        // Must not survive app restart — clear from safeStorage
        await electronApi()?.clearRefreshToken();
      }
    }
  } else if (typeof window !== "undefined") {
    // Web: update rememberMe preference hint (tokens are NEVER saved in localStorage/sessionStorage)
    if (rememberMe !== undefined) {
      if (rememberMe) {
        window.localStorage.setItem(REMEMBER_ME_KEY, "true");
      } else {
        window.localStorage.removeItem(REMEMBER_ME_KEY);
      }
    }
  }

  // Cross-tab synchronization via BroadcastChannel (NEVER transmits refresh credentials)
  try {
    authBroadcastChannel?.postMessage({
      type: "TOKEN_REFRESHED",
      accessToken: newAccessToken,
    });
  } catch {
    /* ignore channel errors */
  }

  if (typeof window !== "undefined") {
    window.dispatchEvent(
      new CustomEvent("stillworks:token-refreshed", {
        detail: { token: newAccessToken },
      })
    );
  }
}

// Multi-tab session coordination channel (safe: access token synchronization and logout only)
const authBroadcastChannel =
  typeof window !== "undefined" && typeof BroadcastChannel !== "undefined"
    ? new BroadcastChannel("stillworks_auth_sync")
    : null;

if (authBroadcastChannel) {
  authBroadcastChannel.onmessage = (event) => {
    if (event.data?.type === "TOKEN_REFRESHED" && event.data.accessToken) {
      accessToken = event.data.accessToken;
      if (typeof window !== "undefined") {
        window.dispatchEvent(
          new CustomEvent("stillworks:token-refreshed", {
            detail: { token: accessToken },
          })
        );
      }
    } else if (event.data?.type === "LOGOUT") {
      accessToken = null;
      sessionRefreshToken = null;
      if (typeof window !== "undefined") {
        window.dispatchEvent(new CustomEvent("stillworks:logged-out"));
      }
    }
  };
}

export async function clearTokens(): Promise<void> {
  accessToken = null;
  sessionRefreshToken = null;
  if (isElectron()) {
    await electronApi()?.clearRefreshToken();
  }
  if (typeof window !== "undefined") {
    try {
      window.localStorage.removeItem(REMEMBER_ME_KEY);
      window.localStorage.removeItem("stillworks.session");
      window.sessionStorage.removeItem("stillworks.session");
      // Clean up any historical keys from older releases
      window.localStorage.removeItem("stillworks.refresh_token");
      window.sessionStorage.removeItem("stillworks.refresh_token");
      window.localStorage.removeItem("stillworks_session");
      window.sessionStorage.removeItem("stillworks_session");
    } catch {
      /* ignore */
    }
  }

  try {
    authBroadcastChannel?.postMessage({ type: "LOGOUT" });
  } catch {
    /* ignore */
  }
}

/**
 * Direct authenticated server logout with network timeout.
 * Does not use apiFetch to avoid triggering refresh token recursion.
 */
export async function performServerLogout(tokenToRevoke?: string | null): Promise<void> {
  const token = tokenToRevoke || accessToken;
  if (!token) return;

  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), 4000);

  try {
    const headers: Record<string, string> = {
      "Content-Type": "application/json",
      Authorization: `Bearer ${token}`,
      ...clientTypeHeaders(),
    };
    await fetch(`${API_BASE}/auth/logout`, {
      method: "POST",
      headers,
      credentials: isElectron() ? "omit" : "include",
      signal: controller.signal,
    });
  } catch {
    /* Ignore network/timeout errors — local cleanup is authoritative */
  } finally {
    clearTimeout(timeoutId);
  }
}

let refreshPromise: Promise<string | null> | null = null;

// ---------------------------------------------------------------------------
// Refresh access token
// ---------------------------------------------------------------------------

export async function refreshAccessToken(): Promise<string | null> {
  // Prevent multiple simultaneous refresh attempts by sharing the in-flight promise
  if (refreshPromise) {
    return refreshPromise;
  }

  refreshPromise = (async () => {
    try {
      if (isElectron()) {
        let refreshToken = sessionRefreshToken;
        if (!refreshToken) {
          const result = await electronApi()?.getRefreshToken();
          refreshToken = result?.token ?? null;
        }
        if (!refreshToken) return null;

        const res = await fetch(`${API_BASE}/auth/refresh`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "x-client-type": "electron",
          },
          body: JSON.stringify({ refreshToken }),
        });

        if (!res.ok) {
          if (res.status === 401 || res.status === 403) {
            await clearTokens();
          } else {
            accessToken = null;
          }
          return null;
        }

        const data = await res.json();
        await persistTokens(data.accessToken, data.refreshToken);
        return data.accessToken;
      }

      // Web browser: authenticate strictly via HttpOnly cookie; no refresh credentials sent in body.
      // Attempt refresh with credentials: "include" even if localStorage session hint is missing,
      // because the authoritative credential is the HttpOnly cookie.
      const res = await fetch(`${API_BASE}/auth/refresh`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
      });

      if (!res.ok) {
        if (res.status === 401 || res.status === 403) {
          // Explicit authentication failure: refresh token missing, expired, revoked, or invalid
          await clearTokens();
        } else {
          // Transient 5xx or server gateway error: clear in-memory token but do not wipe session hints
          accessToken = null;
        }
        return null;
      }

      const data = await res.json();
      await persistTokens(data.accessToken);
      return data.accessToken;
    } catch {
      // Network/offline error: do not wipe persistent session hints on temporary network loss
      accessToken = null;
      return null;
    } finally {
      refreshPromise = null;
    }
  })();

  return refreshPromise;
}

// ---------------------------------------------------------------------------
// Typed fetch wrapper with automatic token refresh
// ---------------------------------------------------------------------------

function parseRetryAfter(header: string | null): number | undefined {
  if (!header) return undefined;
  const seconds = parseInt(header, 10);
  if (!isNaN(seconds) && seconds >= 0) return seconds;
  const date = Date.parse(header);
  if (!isNaN(date)) {
    const diff = Math.max(0, Math.ceil((date - Date.now()) / 1000));
    return diff;
  }
  return undefined;
}

/**
 * Safely consumes a Response body stream exactly once.
 * Avoids stream-locked double read errors and extracts clean error messages.
 */
export async function readResponseBodySafe(res: Response): Promise<unknown> {
  let text = "";
  try {
    text = await res.text();
  } catch {
    return undefined;
  }

  if (!text || !text.trim()) {
    return undefined;
  }

  try {
    return JSON.parse(text);
  } catch {
    const trimmed = text.trim();
    if (trimmed.startsWith("<") && (trimmed.includes("<html") || trimmed.includes("<!DOCTYPE"))) {
      const titleMatch = /<title>(.*?)<\/title>/i.exec(trimmed);
      if (titleMatch && titleMatch[1]) {
        return { message: titleMatch[1].trim() };
      }
      return { message: "Server returned an HTML error page." };
    }
    return trimmed;
  }
}

export interface ApiErrorOptions {
  retryAfterSeconds?: number;
  isAborted?: boolean;
  isTimeout?: boolean;
}

export class ApiError extends Error {
  status: number;
  body: unknown;
  retryAfterSeconds?: number;
  isAborted?: boolean;
  isTimeout?: boolean;

  constructor(status: number, body: unknown, options?: ApiErrorOptions) {
    let msg = "";
    if (body && typeof body === "object") {
      const b = body as Record<string, unknown>;
      if ("message" in b && b["message"]) {
        msg = String(b["message"]);
      } else if ("error" in b && b["error"]) {
        msg = typeof b["error"] === "string" ? b["error"] : String((b["error"] as Record<string, unknown>)?.["message"] || "");
      }
    } else if (typeof body === "string" && body.trim()) {
      msg = body.trim();
    }
    if (!msg) {
      if (options?.isTimeout) msg = "The request timed out. Please try again.";
      else if (options?.isAborted) msg = "The request was cancelled.";
      else if (status === 0) msg = "Unable to connect to the server. Please check your network.";
      else if (status === 400) msg = "Invalid request. Please check your inputs.";
      else if (status === 401) msg = "Your session has expired. Please sign in again.";
      else if (status === 403) msg = "You don't have permission to perform this action.";
      else if (status === 404) msg = "The requested record was not found.";
      else if (status === 409) msg = "This record was updated by someone else. Please refresh.";
      else if (status === 422) msg = "Validation failed. Please verify your data.";
      else if (status === 429) {
        msg = options?.retryAfterSeconds
          ? `Too many requests. Please wait ${options.retryAfterSeconds} seconds.`
          : "Too many requests. Please wait a moment.";
      } else if (status >= 500) msg = "A server error occurred. Please try again shortly.";
      else msg = `Request failed (${status})`;
    }
    super(msg);
    this.name = "ApiError";
    this.status = status;
    this.body = body;
    this.retryAfterSeconds = options?.retryAfterSeconds;
    this.isAborted = options?.isAborted ?? false;
    this.isTimeout = options?.isTimeout ?? false;
  }

  get isUnauthorized(): boolean {
    return this.status === 401;
  }

  get isForbidden(): boolean {
    return this.status === 403;
  }

  get isNotFound(): boolean {
    return this.status === 404;
  }

  get isConflict(): boolean {
    return this.status === 409;
  }

  get isValidationError(): boolean {
    return this.status === 400 || this.status === 422;
  }

  get isRateLimited(): boolean {
    return this.status === 429;
  }

  get isServerError(): boolean {
    return this.status >= 500 && this.status < 600;
  }

  get isNetworkError(): boolean {
    return this.status === 0;
  }

  get userFriendlyMessage(): string {
    if (this.isTimeout) return "Request timed out. Please check your connection and try again.";
    if (this.isAborted) return "Request was cancelled.";
    if (this.isNetworkError) return "Could not reach the server. Please check your internet connection.";
    if (this.isUnauthorized) return "Your session has expired. Please sign in again.";
    if (this.isForbidden) return "You don't have permission to perform this action.";
    if (this.isNotFound) return "The requested record was not found.";
    if (this.isConflict) return "This record was updated by someone else. Please refresh.";
    if (this.isRateLimited) {
      return this.retryAfterSeconds
        ? `Too many requests. Please wait ${this.retryAfterSeconds} seconds before retrying.`
        : "Too many requests. Please wait a moment before retrying.";
    }
    if (this.isServerError) return "A server error occurred. Please try again shortly.";
    if (this.body && typeof this.body === "object" && "message" in (this.body as Record<string, unknown>)) {
      return String((this.body as Record<string, unknown>)["message"]);
    }
    return this.message || "An unexpected error occurred. Please try again.";
  }
}

export async function apiFetch<T = unknown>(
  path: string,
  options: RequestInit = {},
  retryCount = 0
): Promise<T> {
  let token = getAccessToken();

  // If a refresh is currently in-flight and this is a protected request without a token,
  // coordinate with the in-flight refresh to avoid an unnecessary 401 roundtrip.
  if (!token && refreshPromise && !path.startsWith("/auth/")) {
    token = await refreshPromise;
  }

  const isFormData = typeof FormData !== "undefined" && options.body instanceof FormData;
  const headers: Record<string, string> = {
    ...(isFormData ? {} : { "Content-Type": "application/json" }),
    ...((options.headers as Record<string, string>) ?? {}),
  };

  if (token) {
    headers["Authorization"] = `Bearer ${token}`;
  }

  const init: RequestInit = {
    ...options,
    headers,
  };
  // Web clients need cookies (httpOnly refresh token); Electron uses body
  // tokens + Bearer header, so it omits credentials to avoid opaque-origin CORS.
  if (!isElectron()) {
    init.credentials = "include";
  }

  let res: Response;
  try {
    res = await fetch(`${API_BASE}${path}`, init);
  } catch (err: unknown) {
    const errorObj = err as { name?: string };
    if (errorObj?.name === "AbortError") {
      throw new ApiError(0, { message: "Request cancelled" }, { isAborted: true });
    }
    throw new ApiError(0, { message: "Network connection failed" });
  }

  // If 401 Unauthorized on a protected resource, try to refresh token once
  if (res.status === 401 && retryCount === 0 && !path.startsWith("/auth/")) {
    const newToken = await refreshAccessToken();
    if (newToken) {
      // Retry with new token
      headers["Authorization"] = `Bearer ${newToken}`;
      let retryRes: Response;
      try {
        retryRes = await fetch(`${API_BASE}${path}`, {
          ...init,
          headers,
        });
      } catch (retryErr: unknown) {
        const retryErrObj = retryErr as { name?: string };
        if (retryErrObj?.name === "AbortError") {
          throw new ApiError(0, { message: "Request cancelled" }, { isAborted: true });
        }
        throw new ApiError(0, { message: "Network connection failed on retry" });
      }

      if (retryRes.ok) {
        if (retryRes.status === 204) return undefined as T;
        const retryData = await readResponseBodySafe(retryRes);
        return retryData as T;
      }

      // The retry request failed — PARSE AND THROW THE RETRY ERROR (NOT the original 401!)
      const retryBody = await readResponseBodySafe(retryRes);
      const retryAfter = parseRetryAfter(retryRes.headers.get("Retry-After"));
      throw new ApiError(retryRes.status, retryBody, { retryAfterSeconds: retryAfter });
    }
    // Refresh failed completely (token expired/revoked) — notify auth provider to sign out cleanly
    if (typeof window !== "undefined") {
      window.dispatchEvent(new CustomEvent("auth:session-expired"));
    }
  }

  if (!res.ok) {
    const body = await readResponseBodySafe(res);
    const retryAfter = parseRetryAfter(res.headers.get("Retry-After"));
    throw new ApiError(res.status, body, { retryAfterSeconds: retryAfter });
  }

  // Handle 204 No Content
  if (res.status === 204) return undefined as T;

  const data = await readResponseBodySafe(res);
  return data as T;
}

// ---------------------------------------------------------------------------
// Convenience methods
// ---------------------------------------------------------------------------

export const api = {
  get: <T = unknown>(path: string) => apiFetch<T>(path),

  post: <T = unknown>(path: string, body?: unknown) =>
    apiFetch<T>(path, body ? {
      method: "POST",
      body: JSON.stringify(body),
    } : { method: "POST" }),

  patch: <T = unknown>(path: string, body?: unknown) =>
    apiFetch<T>(path, body ? {
      method: "PATCH",
      body: JSON.stringify(body),
    } : { method: "PATCH" }),

  put: <T = unknown>(path: string, body?: unknown) =>
    apiFetch<T>(path, body ? {
      method: "PUT",
      body: JSON.stringify(body),
    } : { method: "PUT" }),

  delete: <T = unknown>(path: string) =>
    apiFetch<T>(path, { method: "DELETE" }),
};

// ---------------------------------------------------------------------------
// Streaming upload / download (multipart + binary — never JSON)
// ---------------------------------------------------------------------------

export interface UploadStreamOptions {
  path: string;
  formData: FormData;
  onProgress?: (percent: number) => void;
  timeoutMs?: number;
}

/**
 * Multipart upload via XHR so byte-level progress can be reported.
 * Supports one-time automatic token refresh retry on 401 and reports retried errors accurately.
 */
export function uploadStream<T = unknown>({
  path,
  formData,
  onProgress,
  timeoutMs = 120_000,
}: UploadStreamOptions): Promise<T> {
  const executeUpload = (authToken: string | null): Promise<T> => {
    return new Promise<T>((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      xhr.open("POST", `${API_BASE}${path}`);
      xhr.timeout = timeoutMs;

      if (authToken) xhr.setRequestHeader("Authorization", `Bearer ${authToken}`);
      if (!isElectron()) xhr.withCredentials = true;

      xhr.upload.addEventListener("progress", (event) => {
        if (event.lengthComputable && onProgress) {
          onProgress(Math.round((event.loaded / event.total) * 100));
        }
      });

      xhr.addEventListener("load", () => {
        let body: unknown;
        try {
          body = xhr.responseText ? JSON.parse(xhr.responseText) : undefined;
        } catch {
          const text = xhr.responseText || "";
          if (text.startsWith("<") && (text.includes("<html") || text.includes("<!DOCTYPE"))) {
            body = { message: "Server returned an HTML error page." };
          } else {
            body = text;
          }
        }

        if (xhr.status >= 200 && xhr.status < 300) {
          resolve(body as T);
        } else {
          reject(new ApiError(xhr.status, body));
        }
      });

      xhr.addEventListener("error", () =>
        reject(new ApiError(0, { message: "Network error during upload" }))
      );
      xhr.addEventListener("abort", () =>
        reject(new ApiError(0, { message: "Upload cancelled" }, { isAborted: true }))
      );
      xhr.addEventListener("timeout", () =>
        reject(new ApiError(0, { message: "Upload timed out" }, { isTimeout: true }))
      );

      xhr.send(formData);
    });
  };

  return executeUpload(getAccessToken()).catch(async (error: unknown) => {
    if (error instanceof ApiError && error.status === 401 && !path.startsWith("/auth/")) {
      const newToken = await refreshAccessToken();
      if (newToken) {
        return executeUpload(newToken);
      }
    }
    throw error;
  });
}

export interface DownloadBlobResult {
  blob: Blob;
  fileName: string;
}

/**
 * Downloads a binary resource as a Blob, extracting the filename from the
 * Content-Disposition header.
 * Supports one-time automatic token refresh retry on 401 and reads response bodies safely.
 */
export async function downloadBlob(path: string): Promise<DownloadBlobResult> {
  const executeDownload = async (authToken: string | null): Promise<Response> => {
    const headers: Record<string, string> = {};
    if (authToken) headers["Authorization"] = `Bearer ${authToken}`;

    const init: RequestInit = { headers };
    if (!isElectron()) init.credentials = "include";

    return fetch(`${API_BASE}${path}`, init);
  };

  const token = getAccessToken();
  let res: Response;
  try {
    res = await executeDownload(token);
  } catch (err: unknown) {
    const errObj = err as { name?: string };
    if (errObj?.name === "AbortError") {
      throw new ApiError(0, { message: "Download cancelled" }, { isAborted: true });
    }
    throw new ApiError(0, { message: "Network connection failed" });
  }

  // If 401 on protected download, attempt one-time token refresh
  if (res.status === 401 && !path.startsWith("/auth/")) {
    const newToken = await refreshAccessToken();
    if (newToken) {
      try {
        res = await executeDownload(newToken);
      } catch (retryErr: unknown) {
        const retryErrObj = retryErr as { name?: string };
        if (retryErrObj?.name === "AbortError") {
          throw new ApiError(0, { message: "Download cancelled" }, { isAborted: true });
        }
        throw new ApiError(0, { message: "Network connection failed on retry" });
      }
    }
  }

  if (!res.ok) {
    const body = await readResponseBodySafe(res);
    throw new ApiError(res.status, body);
  }

  const blob = await res.blob();
  const disposition = res.headers.get("Content-Disposition") ?? "";
  const utf8 = /filename\*=UTF-8''([^;]+)/.exec(disposition);
  const plain = /filename="([^"]+)"/.exec(disposition);
  const fileName = utf8
    ? decodeURIComponent(utf8[1] ?? "download")
    : plain?.[1] ?? "download";

  return { blob, fileName };
}
