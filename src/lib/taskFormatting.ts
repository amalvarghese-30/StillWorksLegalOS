/**
 * Returns the clean checklist / subtask label without appending the client name.
 */
export function formatChecklistWithClientName(label: string, _clientName?: string | null): string {
  return (label || "").trim();
}

/**
 * Returns the checklist / subtask text cleanly for display.
 */
export function normalizeChecklistDisplayText(text: string, _clientName?: string | null): string {
  return (text || "").trim();
}
