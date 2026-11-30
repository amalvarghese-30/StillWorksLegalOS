/**
 * Helper utilities for task client and assignee resolution
 */

export function resolveTaskClientName(task: any): string {
  if (!task) return "General Client";
  if (task.clientId && typeof task.clientId === "object" && task.clientId.name) {
    return task.clientId.name;
  }
  if (typeof task.clientName === "string" && task.clientName.trim()) {
    return task.clientName.trim();
  }
  if (task.callReminder?.clientName) {
    return task.callReminder.clientName;
  }
  if (task.caseId && typeof task.caseId === "object") {
    if (task.caseId.clientId && typeof task.caseId.clientId === "object" && task.caseId.clientId.name) {
      return task.caseId.clientId.name;
    }
    if (Array.isArray(task.caseId.parties) && task.caseId.parties.length > 0) {
      const primary = task.caseId.parties.find((p: any) => p.role === "Primary Client" || p.type === "client") || task.caseId.parties[0];
      if (primary?.name || primary?.partyName) {
        return primary.name || primary.partyName;
      }
    }
    if (task.caseId.title) {
      return task.caseId.title;
    }
  }
  return "General Client";
}

export function resolveTaskAssigneeName(task: any): string {
  if (!task) return "Unassigned";
  if (task.assignedTo && typeof task.assignedTo === "object" && task.assignedTo.name) {
    return task.assignedTo.name;
  }
  return "Unassigned";
}
