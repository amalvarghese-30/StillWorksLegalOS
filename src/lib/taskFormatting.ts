/**
 * Formats a checklist or subtask label as "Subtask Name - Client Name"
 * so the actionable step name is always visible first without truncation.
 */
export function formatChecklistWithClientName(label: string, clientName?: string | null): string {
  const cleanLabel = (label || "").trim();
  const cleanClient = (clientName || "").trim();
  if (!cleanLabel || !cleanClient) return cleanLabel;

  const prefix = `${cleanClient.toLowerCase()} - `;
  if (cleanLabel.toLowerCase().startsWith(prefix)) {
    const rest = cleanLabel.slice(prefix.length).trim();
    return rest ? `${rest} - ${cleanClient}` : cleanLabel;
  }

  if (cleanLabel.toLowerCase().includes(cleanClient.toLowerCase())) {
    return cleanLabel;
  }

  return `${cleanLabel} - ${cleanClient}`;
}

/**
 * Normalizes legacy "Client Name - Subtask Name" checklist/subtask strings
 * to "Subtask Name - Client Name" when rendering in Edit Task.
 */
export function normalizeChecklistDisplayText(text: string, clientName?: string | null): string {
  const cleanText = (text || "").trim();
  const cleanClient = (clientName || "").trim();
  if (!cleanText || !cleanClient) return cleanText;

  const prefix = `${cleanClient.toLowerCase()} - `;
  if (cleanText.toLowerCase().startsWith(prefix)) {
    const rest = cleanText.slice(prefix.length).trim();
    return rest ? `${rest} - ${cleanClient}` : cleanText;
  }

  return cleanText;
}
