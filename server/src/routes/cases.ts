import { Router, type Request, type Response } from "express";
import mongoose from "mongoose";
import { randomUUID } from "node:crypto";
import { Case } from "../models/Case.js";
import { Client } from "../models/Client.js";
import { Task } from "../models/Task.js";
import { DocumentModel } from "../models/Document.js";
import { CalendarEvent } from "../models/CalendarEvent.js";
import { HearingRecord, type HearingStatus } from "../models/HearingRecord.js";
import { initSequence } from "../models/Counter.js";
import { AuditLog } from "../models/AuditLog.js";
import { User } from "../models/User.js";
import { ApprovalRequest } from "../models/ApprovalRequest.js";
import { NotificationService } from "../services/notifications.js";
import { requireAuth } from "../middleware/auth.js";
import { canAccessCase, requireResourceAccess, getAccessibleCaseIds } from "../middleware/authorization.js";
import { normaliseAssignees, buildInitialAssignmentHistory } from "../utils/assigneeNormalization.js";
import { recordCaseAuditAndAdminNotification } from "../utils/auditNotificationHelper.js";
import { withTransactionOrFallback } from "../utils/dbTransaction.js";

function sanitizeInputText(str: unknown, maxLen: number): string {
  if (typeof str !== "string") return "";
  return str.slice(0, maxLen);
}

/**
 * Robust flexible date parser supporting:
 * - Date instances & numeric timestamps
 * - DD-MM-YYYY, DD/MM/YYYY, DD.MM.YYYY
 * - YYYY-MM-DD, YYYY/MM/DD
 * - ISO-8601 strings
 * Defaults court hearings to 10:00 AM local time if date-only is provided.
 */
function parseFlexibleDate(val: unknown): Date | null {
  if (!val) return null;
  if (val instanceof Date) return isNaN(val.getTime()) ? null : val;
  if (typeof val === "number") {
    const d = new Date(val);
    return isNaN(d.getTime()) ? null : d;
  }
  if (typeof val !== "string") return null;
  const s = val.trim();
  if (!s) return null;

  // DD-MM-YYYY or DD/MM/YYYY or DD.MM.YYYY
  const dmyMatch = s.match(
    /^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})(?:[T\s](\d{1,2}):(\d{1,2})(?::(\d{1,2}))?)?$/
  );
  if (dmyMatch) {
    const day = parseInt(dmyMatch[1], 10);
    const month = parseInt(dmyMatch[2], 10) - 1;
    const year = parseInt(dmyMatch[3], 10);
    const hours = dmyMatch[4] !== undefined ? parseInt(dmyMatch[4], 10) : 10;
    const minutes = dmyMatch[5] !== undefined ? parseInt(dmyMatch[5], 10) : 0;
    const seconds = dmyMatch[6] !== undefined ? parseInt(dmyMatch[6], 10) : 0;
    const d = new Date(year, month, day, hours, minutes, seconds);
    return isNaN(d.getTime()) ? null : d;
  }

  // YYYY-MM-DD or YYYY/MM/DD
  const ymdMatch = s.match(
    /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})(?:[T\s](\d{1,2}):(\d{1,2})(?::(\d{1,2}))?)?$/
  );
  if (ymdMatch) {
    const year = parseInt(ymdMatch[1], 10);
    const month = parseInt(ymdMatch[2], 10) - 1;
    const day = parseInt(ymdMatch[3], 10);
    const hours = ymdMatch[4] !== undefined ? parseInt(ymdMatch[4], 10) : 10;
    const minutes = ymdMatch[5] !== undefined ? parseInt(ymdMatch[5], 10) : 0;
    const seconds = ymdMatch[6] !== undefined ? parseInt(ymdMatch[6], 10) : 0;
    const d = new Date(year, month, day, hours, minutes, seconds);
    return isNaN(d.getTime()) ? null : d;
  }

  const standard = new Date(s);
  return isNaN(standard.getTime()) ? null : standard;
}

/**
 * Automatically synchronizes a case's nextHearing date with CalendarEvent and HearingRecord.
 * Ensures backward compatibility, historical hearing preservation, and bidirectional sync.
 *
 * Rules:
 * 1. Never silently deletes a hearing date or hearing-history entry.
 * 2. When a next hearing date changes, preserves the previous date in the calendar and history.
 * 3. Marks only the canonical upcoming hearing event with `isNextHearing: true`.
 * 4. Rescheduled hearings preserve the old date with status "rescheduled" without falsely marking it as held.
 */
async function syncCaseNextHearingToCalendar({
  caseRecord,
  nextHearingDate,
  userId,
  io,
  remarks,
  status,
  session: parentSession,
}: {
  caseRecord: any;
  nextHearingDate: Date | string | null | undefined;
  userId: string;
  io?: any;
  remarks?: string;
  status?: HearingStatus;
  session?: mongoose.ClientSession;
}) {
  if (!caseRecord?._id) return;
  const caseId = caseRecord._id;

  let eventToEmit: { type: "created" | "updated"; event: any } | null = null;
  let oldEventToEmit: any = null;
  let hearingDate: Date | null = null;

  const executeSync = async (session: mongoose.ClientSession | null) => {
    // Only delete the explicitly marked canonical next-hearing event. For legacy
    // records without that marker, delete an unmarked upcoming event only when
    // exactly one candidate exists; multiple hearings are ambiguous and must be
    // preserved rather than deleting a historical hearing by accident.
    if (!nextHearingDate) {
      let upcomingHearing = await CalendarEvent.findOne({
        caseId,
        type: "hearing",
        isNextHearing: true,
      }).session(session);

      if (!upcomingHearing) {
        const candidates = await CalendarEvent.find({
          caseId,
          type: "hearing",
          isNextHearing: { $ne: true },
          start: { $gte: new Date(Date.now() - 24 * 60 * 60 * 1000) },
        })
          .sort({ start: 1 })
          .limit(2)
          .session(session);
        if (candidates.length === 1) upcomingHearing = candidates[0];
      }

      if (upcomingHearing) {
        upcomingHearing.isNextHearing = false;
        if (upcomingHearing.hearingStatus === "scheduled") {
          upcomingHearing.hearingStatus = "cancelled";
        }
        if (remarks) {
          upcomingHearing.remarks = remarks;
        }
        await upcomingHearing.save({ session: session || undefined });

        // Record in HearingRecord history if not already recorded, or update existing
        let existingHistory = await HearingRecord.findOne({
          caseId,
          hearingDate: upcomingHearing.start,
        }).session(session);

        if (existingHistory) {
          if (status) existingHistory.status = status;
          if (remarks) existingHistory.remarks = remarks;
          await existingHistory.save({ session: session || undefined });
        } else {
          const newRecord = (
            await HearingRecord.create(
              [
                {
                  caseId,
                  hearingDate: upcomingHearing.start,
                  status: status || "cancelled",
                  remarks: remarks || "Next hearing cleared",
                  recordedBy: new mongoose.Types.ObjectId(userId),
                  calendarEventId: upcomingHearing._id,
                },
              ],
              { session: session || undefined },
            )
          )[0];
          upcomingHearing.hearingRecordId = newRecord._id as mongoose.Types.ObjectId;
          await upcomingHearing.save({ session: session || undefined });
        }

        if (io) {
          io.emit("calendar:event:updated", {
            eventId: upcomingHearing._id.toString(),
            caseId: caseId.toString(),
            isNextHearing: false,
          });
        }
      }
      return;
    }

    const parsed = parseFlexibleDate(nextHearingDate);
    if (!parsed) throw new Error("Invalid next hearing date; calendar event was not synchronized.");
    hearingDate = parsed;
    const targetHearingDate = parsed;

  const assignedUserIds = new Set<string>();
  if (Array.isArray(caseRecord.assignedUsers)) {
    for (const user of caseRecord.assignedUsers) {
      const id = String(user?._id ?? user);
      if (mongoose.Types.ObjectId.isValid(id)) assignedUserIds.add(id);
    }
  }
  if (caseRecord.assignedTo) {
    const id = String((caseRecord.assignedTo as any)._id ?? caseRecord.assignedTo);
    if (mongoose.Types.ObjectId.isValid(id)) assignedUserIds.add(id);
  }
  if (userId && mongoose.Types.ObjectId.isValid(userId)) assignedUserIds.add(userId);
  const assignedUsers = Array.from(assignedUserIds).map((id) => new mongoose.Types.ObjectId(id));

  const primaryClientParty = (caseRecord.parties || []).find(
    (party: any) => (party.type === "client" || party.type === "sub_client") && party.clientId,
  );
  const rawClientId = primaryClientParty
    ? ((primaryClientParty.clientId as any)?._id ?? primaryClientParty.clientId)
    : null;
  const clientId = rawClientId ? new mongoose.Types.ObjectId(String(rawClientId)) : null;

  const eventTitle = `Hearing: ${caseRecord.number || "Case"} — ${caseRecord.title}`;
  const courtPart = caseRecord.court && caseRecord.court.trim() ? ` Court: ${caseRecord.court.trim()}.` : "";
  const judgePart = caseRecord.judge && caseRecord.judge.trim() ? ` Judge: ${caseRecord.judge.trim()}.` : "";
  const eventDesc = `Court hearing for matter ${caseRecord.number || ""}.${courtPart}${judgePart}`;

  // Look for canonical upcoming hearing event, or latest hearing event linked to this case
  let existingCanonical = await CalendarEvent.findOne({
      caseId,
      type: "hearing",
      isNextHearing: true,
    }).session(session);

    if (!existingCanonical) {
      const unmarked = await CalendarEvent.find({
        caseId,
        type: "hearing",
        isNextHearing: { $ne: true },
      })
        .sort({ start: -1 })
        .session(session);

      if (unmarked.length > 0) {
        const exactMatch = unmarked.find(
          (ev) => Math.abs(new Date(ev.start).getTime() - targetHearingDate.getTime()) <= 60000,
        );
        existingCanonical = exactMatch || unmarked[0];
      }
    }

    if (existingCanonical) {
      const timeDiff = Math.abs(new Date(existingCanonical.start).getTime() - targetHearingDate.getTime());
      if (timeDiff <= 60000) {
        // Same date: update details and ensure canonical flag is set
        existingCanonical.title = eventTitle;
        existingCanonical.description = eventDesc;
        existingCanonical.isNextHearing = true;
        existingCanonical.assignedTo = assignedUsers;
        if (remarks) existingCanonical.remarks = remarks;
        if (status) existingCanonical.hearingStatus = status;
        if (clientId) existingCanonical.clientId = clientId;
        await existingCanonical.save({ session: session || undefined });
        eventToEmit = { type: "updated", event: existingCanonical };
        return;
      } else {
        // Date changed! Preserve the previous event as historical
        const prevDate = existingCanonical.start;
        existingCanonical.isNextHearing = false;
        const histStatus = status || (existingCanonical.hearingStatus === "held" ? "held" : "rescheduled");
        existingCanonical.hearingStatus = histStatus;
        if (remarks) {
          existingCanonical.remarks = remarks;
        }
        await existingCanonical.save({ session: session || undefined });

        // Persist the historical hearing record for the previous date (update if existing or create)
        let existingHistory = await HearingRecord.findOne({
          caseId,
          hearingDate: prevDate,
        }).session(session);

        if (existingHistory) {
          if (histStatus) existingHistory.status = histStatus;
          if (remarks) existingHistory.remarks = remarks;
          existingHistory.nextHearingDate = targetHearingDate;
          existingHistory.recordedBy = new mongoose.Types.ObjectId(userId);
          existingHistory.calendarEventId = existingCanonical._id as mongoose.Types.ObjectId;
          await existingHistory.save({ session: session || undefined });
        } else {
          const historyRecord = (
            await HearingRecord.create(
              [
                {
                  caseId,
                  hearingDate: prevDate,
                  status: histStatus,
                  remarks: remarks || "",
                  nextHearingDate: targetHearingDate,
                  recordedBy: new mongoose.Types.ObjectId(userId),
                  calendarEventId: existingCanonical._id,
                },
              ],
              { session: session || undefined },
            )
          )[0];
          existingCanonical.hearingRecordId = historyRecord._id as mongoose.Types.ObjectId;
          await existingCanonical.save({ session: session || undefined });
        }
        oldEventToEmit = existingCanonical;
      }
    }

    // Demote any stray canonical hearing for this case to maintain invariant
    await CalendarEvent.updateMany(
      { caseId, type: "hearing", isNextHearing: true },
      { $set: { isNextHearing: false } },
      { session: session || undefined },
    );

    // Check if an event for this exact date already exists (e.g. on retry / repeated submission)
    const existingNext = await CalendarEvent.findOne({
      caseId,
      type: "hearing",
      start: targetHearingDate,
    }).session(session);

    let newEvent;
    if (existingNext) {
      existingNext.title = eventTitle;
      existingNext.description = eventDesc;
      existingNext.isNextHearing = true;
      existingNext.hearingStatus = "scheduled";
      existingNext.assignedTo = assignedUsers;
      if (clientId) existingNext.clientId = clientId;
      await existingNext.save({ session: session || undefined });
      newEvent = existingNext;
    } else {
      try {
        newEvent = (
          await CalendarEvent.create(
            [
              {
                title: eventTitle,
                description: eventDesc,
                type: "hearing",
                start: targetHearingDate,
                end: targetHearingDate,
                allDay: false,
                caseId,
                clientId: clientId || null,
                createdBy: new mongoose.Types.ObjectId(userId),
                assignedTo: assignedUsers,
                color: "#7C3AED",
                isNextHearing: true,
                hearingStatus: "scheduled",
              },
            ],
            { session: session || undefined },
          )
        )[0];
      } catch (createErr: any) {
        if (createErr.code === 11000) {
          // Concurrency / Duplicate-key recovery:
          // Find the concurrently created or existing canonical event
          const concurrentlyCreated = await CalendarEvent.findOne({
            caseId,
            type: "hearing",
            isNextHearing: true,
          }).session(session);

          if (concurrentlyCreated) {
            if (Math.abs(new Date(concurrentlyCreated.start).getTime() - targetHearingDate.getTime()) <= 60000) {
              concurrentlyCreated.title = eventTitle;
              concurrentlyCreated.description = eventDesc;
              concurrentlyCreated.clientId = clientId || null;
              concurrentlyCreated.assignedTo = assignedUsers;
              await concurrentlyCreated.save({ session: session || undefined });
              newEvent = concurrentlyCreated;
            } else {
              // Concurrently created event is for a different date: preserve it as historical and point to this date
              concurrentlyCreated.isNextHearing = false;
              await concurrentlyCreated.save({ session: session || undefined });
              newEvent = (
                await CalendarEvent.create(
                  [
                    {
                      title: eventTitle,
                      description: eventDesc,
                      type: "hearing",
                      start: targetHearingDate,
                      end: targetHearingDate,
                      allDay: false,
                      caseId,
                      clientId: clientId || null,
                      createdBy: new mongoose.Types.ObjectId(userId),
                      assignedTo: assignedUsers,
                      color: "#7C3AED",
                      isNextHearing: true,
                      hearingStatus: "scheduled",
                    },
                  ],
                  { session: session || undefined },
                )
              )[0];
            }
          } else {
            throw createErr;
          }
        } else {
          throw createErr;
        }
      }
    }
    eventToEmit = { type: "created", event: newEvent };
  };

  if (parentSession) {
    await executeSync(parentSession);
  } else {
    await withTransactionOrFallback(executeSync);
  }

  if (io) {
    if (oldEventToEmit) {
      io.emit("calendar:event:updated", {
        eventId: oldEventToEmit._id.toString(),
        caseId: caseId.toString(),
        isNextHearing: false,
      });
    }
    if (eventToEmit) {
      const { type, event } = eventToEmit as { type: string; event: any };
      io.emit(type === "created" ? "calendar:event:created" : "calendar:event:updated", {
        eventId: event._id.toString(),
        caseId: caseId.toString(),
        start: (hearingDate as any)?.toISOString(),
        isNextHearing: true,
      });
    }
  }
}

const router = Router();

router.use(requireAuth);

// ---------------------------------------------------------------------------
// GET /api/cases — list with search, status filter, pagination
// Filters to user's accessible cases
// ---------------------------------------------------------------------------

router.get("/", async (req: Request, res: Response) => {
  try {
    const {
      search,
      status,
      priority,
      practice,
      practiceArea,
      assignedTo,
      court,
      judge,
      hearingFrom,
      hearingTo,
      createdFrom,
      createdTo,
      updatedFrom,
      updatedTo,
      tag,
      includeArchived,
      clientLinkage,
      clientId,
      client,
      subCategory,
      page = "1",
      limit = "24",
    } = req.query as Record<string, string>;

    const filter: Record<string, unknown> = {
      isDeleted: { $ne: true },
    };

    const shouldIncludeArchived =
      includeArchived === "true" || includeArchived === "1" || status === "Archived";

    // Exclude archived cases by default (only show if explicitly requested or status is Archived)
    if (!shouldIncludeArchived) {
      filter["status"] = { $ne: "Archived" };
    }

    // Base accessibility filter for non-admins (only admins or staff with cases permission see the entire cases)
    const baseAccessibleFilter: Record<string, unknown> = {
      isDeleted: { $ne: true },
      ...(!shouldIncludeArchived ? { status: { $ne: "Archived" } } : {}),
    };

    const userRoleStr = String(req.user?.role || "");
    const userHasCasesPermission =
      userRoleStr === "admin" ||
      req.user?.permissions?.cases === true ||
      (req.user?.permissions?.cases !== false && userRoleStr !== "client");

    if (!userHasCasesPermission) {
      const accessibleCaseIds = await getAccessibleCaseIds(req.userId!, req.user!.role);
      if (accessibleCaseIds.length === 0) {
        res.json({
          cases: [],
          total: 0,
          page: 1,
          totalPages: 1,
          stats: { total: 0, active: 0, urgent: 0, onHold: 0, closed: 0, archived: 0 },
        });
        return;
      }
      const objectIdList = accessibleCaseIds
        .filter((id) => mongoose.Types.ObjectId.isValid(id))
        .map((id) => new mongoose.Types.ObjectId(id));
      filter["_id"] = { $in: objectIdList };
      baseAccessibleFilter["_id"] = { $in: objectIdList };
    }

    // Status filter: single or comma-separated
    // Guard: ignore "undefined" or "null" strings that arrive when the frontend
    // accidentally serialises JS undefined via URLSearchParams.
    const KNOWN_CASE_STATUSES = new Set(["Active", "Urgent", "On Hold", "Closed", "Archived"]);
    const statusIsValid = status && status !== "All" && status !== "undefined" && status !== "null";
    if (statusIsValid) {
      if (status.includes(",")) {
        const statuses = status.split(",").map((s) => s.trim()).filter((s) => KNOWN_CASE_STATUSES.has(s));
        if (statuses.length > 0) {
          filter["status"] = { $in: statuses };
        }
      } else if (KNOWN_CASE_STATUSES.has(status)) {
        filter["status"] = status;
      }
    }

    // Priority filter: single or comma-separated
    const KNOWN_PRIORITIES = new Set(["High", "Medium", "Low"]);
    const priorityIsValid = priority && priority !== "All" && priority !== "undefined" && priority !== "null";
    if (priorityIsValid) {
      if (priority.includes(",")) {
        const priorities = priority.split(",").map((p) => p.trim()).filter((p) => KNOWN_PRIORITIES.has(p));
        if (priorities.length > 0) {
          filter["priority"] = { $in: priorities };
        }
      } else if (KNOWN_PRIORITIES.has(priority)) {
        filter["priority"] = priority;
      }
    }

    const andConditions: any[] = [];

    // Category / Practice area filter
    const categoryFilterVal = (req.query.category as string) || practice || practiceArea;
    if (categoryFilterVal && categoryFilterVal !== "All") {
      const escapedCategory = categoryFilterVal.trim().replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      const catRegex = new RegExp(`^${escapedCategory}$`, "i");
      andConditions.push({
        $or: [
          { category: catRegex },
          { practice: catRegex },
          { mainCategory: catRegex },
          { subCategory: catRegex },
        ],
      });
    }

    // Assigned staff: single or comma-separated
    if (assignedTo && assignedTo !== "All") {
      if (assignedTo.includes(",")) {
        const ids = assignedTo.split(",").map((id) => id.trim()).filter((id) => mongoose.Types.ObjectId.isValid(id));
        if (ids.length > 0) {
          const objIds = ids.map((id) => new mongoose.Types.ObjectId(id));
          andConditions.push({
            $or: [
              { assignedTo: { $in: objIds } },
              { assignedUsers: { $in: objIds } },
            ],
          });
        }
      } else if (mongoose.Types.ObjectId.isValid(assignedTo)) {
        const idObj = new mongoose.Types.ObjectId(assignedTo);
        andConditions.push({
          $or: [
            { assignedTo: idObj },
            { assignedUsers: idObj },
          ],
        });
      }
    }

    // Court match
    if (court && court.trim()) {
      filter["court"] = new RegExp(court.trim().replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i");
    }

    // Judge match
    if (judge && judge.trim()) {
      filter["judge"] = new RegExp(judge.trim().replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i");
    }

    // Tag match
    if (tag && tag.trim()) {
      filter["tags"] = tag.trim();
    }

    // Client linkage filter: 'linked' or 'unlinked'
    if (clientLinkage === "linked") {
      andConditions.push({
        $or: [
          { "parties.clientId": { $exists: true, $ne: null } },
          { "parties.type": "client" },
        ],
      });
    } else if (clientLinkage === "unlinked") {
      andConditions.push({
        $and: [
          { "parties.clientId": { $not: { $exists: true, $ne: null } } },
          { "parties.type": { $ne: "client" } },
        ],
      });
    }

    // Specific client filter: by clientId or client name
    if (clientId && mongoose.Types.ObjectId.isValid(clientId)) {
      const clientObjId = new mongoose.Types.ObjectId(clientId);
      andConditions.push({
        $or: [
          { "parties.clientId": clientObjId },
        ],
      });
    } else if (client && client.trim() && client !== "All") {
      const clientRegex = new RegExp(client.trim().replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i");
      andConditions.push({
        $or: [
          { "parties.name": clientRegex },
        ],
      });
    }

    // Specific subcategory filter
    if (subCategory && subCategory.trim() && subCategory !== "All") {
      const subCatRegex = new RegExp(subCategory.trim().replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i");
      andConditions.push({ subCategory: subCatRegex });
    }

    // Next hearing date range
    if (hearingFrom || hearingTo) {
      const hearingCond: Record<string, unknown> = {};
      if (hearingFrom) hearingCond["$gte"] = new Date(hearingFrom);
      if (hearingTo) hearingCond["$lte"] = new Date(hearingTo);
      filter["nextHearing"] = hearingCond;
    }

    // Created date range
    if (createdFrom || createdTo) {
      const createdCond: Record<string, unknown> = {};
      if (createdFrom) createdCond["$gte"] = new Date(createdFrom);
      if (createdTo) createdCond["$lte"] = new Date(createdTo);
      filter["createdAt"] = createdCond;
    }

    // Updated date range
    if (updatedFrom || updatedTo) {
      const updatedCond: Record<string, unknown> = {};
      if (updatedFrom) updatedCond["$gte"] = new Date(updatedFrom);
      if (updatedTo) updatedCond["$lte"] = new Date(updatedTo);
      filter["updatedAt"] = updatedCond;
    }

    // Search query: matches across title, number, court, category, parties, tags
    if (search && search.trim()) {
      const escaped = search.trim().replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      const regex = new RegExp(escaped, "i");
      andConditions.push({
        $or: [
          { number: regex },
          { title: regex },
          { category: regex },
          { mainCategory: regex },
          { subCategory: regex },
          { practice: regex },
          { court: regex },
          { judge: regex },
          { "parties.name": regex },
          { courtCaseId: regex },
          { countCaseNumber: regex },
          { tags: regex },
        ],
      });
    }

    if (andConditions.length > 0) {
      filter["$and"] = andConditions;
    }

    const pageNum = Math.max(1, parseInt(page, 10) || 1);
    const limitNum = Math.min(100, Math.max(1, parseInt(limit, 10) || 24));
    const skip = (pageNum - 1) * limitNum;

    const [cases, total, statusCounts] = await Promise.all([
      Case.find(filter)
        .populate("assignedTo", "name email title role avatar avatarUrl")
        .populate("assignedUsers", "name email title role avatar avatarUrl")
        .populate("assignedBy", "name email")
        .populate("createdBy", "name")
        .populate("parties.clientId", "name email phone tag type")
        .sort({ updatedAt: -1 })
        .skip(skip)
        .limit(limitNum)
        .lean(),
      Case.countDocuments(filter),
      Case.aggregate([
        { $match: baseAccessibleFilter },
        { $group: { _id: "$status", count: { $sum: 1 } } },
      ]),
    ]);

    const mappedCases = cases.map((c: any) => {
      const assignedUsers = Array.isArray(c.assignedUsers) && c.assignedUsers.length > 0
        ? c.assignedUsers
        : (c.assignedTo ? [c.assignedTo] : []);
      return {
        ...c,
        assignedUsers,
        assignedTo: c.assignedTo || (assignedUsers.length > 0 ? assignedUsers[0] : null),
      };
    });

    const stats = {
      total: 0,
      active: 0,
      urgent: 0,
      onHold: 0,
      closed: 0,
      archived: 0,
    };
    for (const sc of statusCounts) {
      stats.total += sc.count;
      if (sc._id === "Active") stats.active = sc.count;
      if (sc._id === "Urgent") stats.urgent = sc.count;
      if (sc._id === "On Hold") stats.onHold = sc.count;
      if (sc._id === "Closed") stats.closed = sc.count;
      if (sc._id === "Archived") stats.archived = sc.count;
    }

    res.json({
      cases: mappedCases,
      total,
      page: pageNum,
      totalPages: Math.ceil(total / limitNum) || 1,
      stats,
    });
  } catch (err) {
    console.error("[cases] List error:", err);
    res.status(500).json({ message: "Internal server error" });
  }
});

// ---------------------------------------------------------------------------
// GET /api/cases/requestable — list cases available for access requests
// ---------------------------------------------------------------------------

router.get("/requestable", async (req: Request, res: Response) => {
  try {
    const cases = await Case.find({ status: { $ne: "Archived" } })
      .select("_id number title court practice status accessRequests assignedTo createdBy")
      .populate("assignedTo", "name")
      .sort({ updatedAt: -1 })
      .lean();

    const mapped = cases.map((c: any) => {
      const myRequest = (c.accessRequests || []).find(
        (ar: any) => ar.userId?.toString() === req.userId,
      );
      return {
        _id: c._id,
        number: c.number,
        title: c.title,
        court: c.court,
        practice: c.practice,
        status: c.status,
        assignedToName: c.assignedTo?.name || "Unassigned",
        myRequestStatus: myRequest ? myRequest.status : null,
        myRequestReason: myRequest ? myRequest.reason : null,
      };
    });

    res.json({ cases: mapped });
  } catch (err) {
    console.error("[cases] Requestable list error:", err);
    res.status(500).json({ message: "Internal server error" });
  }
});

// ---------------------------------------------------------------------------
// GET /api/cases/:id — detailed record (with authorization)
// ---------------------------------------------------------------------------

router.get("/:id", requireResourceAccess("case"), async (req: Request, res: Response) => {
  try {
    const record = await Case.findById(req.params["id"])
      .populate("assignedTo", "name email title role avatar avatarUrl")
      .populate("assignedUsers", "name email title role avatar avatarUrl")
      .populate("assignedBy", "name email title")
      .populate("createdBy", "name email title")
      .populate("parties.clientId", "name email phone")
      .populate("notes.authorId", "name")
      .populate("assignmentHistory.fromUser", "name email")
      .populate("assignmentHistory.toUser", "name email")
      .populate("assignmentHistory.assignedBy", "name email")
      .lean();

    if (!record) {
      res.status(404).json({ message: "Case not found" });
      return;
    }

    const assignedUsers = Array.isArray((record as any).assignedUsers) && (record as any).assignedUsers.length > 0
      ? (record as any).assignedUsers
      : (record.assignedTo ? [record.assignedTo] : []);
    (record as any).assignedUsers = assignedUsers;
    if (!record.assignedTo && assignedUsers.length > 0) {
      (record as any).assignedTo = assignedUsers[0];
    }

    // Include persistent hearing history
    const hearingHistory = await HearingRecord.find({ caseId: req.params["id"] })
      .sort({ hearingDate: -1, createdAt: -1 })
      .populate("recordedBy", "name email title")
      .lean();
    (record as any).hearingHistory = hearingHistory;

    res.json({ case: record });
  } catch (err) {
    console.error("[cases] Get error:", err);
    res.status(500).json({ message: "Internal server error" });
  }
});

// ---------------------------------------------------------------------------
// GET /api/cases/:id/hearings — persistent hearing history for case
// ---------------------------------------------------------------------------

router.get("/:id/hearings", requireResourceAccess("case"), async (req: Request, res: Response) => {
  try {
    const hearings = await HearingRecord.find({ caseId: req.params["id"] })
      .sort({ hearingDate: -1, createdAt: -1 })
      .populate("recordedBy", "name email title")
      .lean();

    res.json({ hearings });
  } catch (err) {
    console.error("[cases] Get hearings error:", err);
    res.status(500).json({ message: "Internal server error" });
  }
});

// ---------------------------------------------------------------------------
// POST /api/cases — create (all fields optional for quick draft saving)
// ---------------------------------------------------------------------------

router.post("/", async (req: Request, res: Response) => {
  const corrId = (req.headers["x-correlation-id"] as string) || randomUUID();
  const userId = req.userId!;
  const userRole = req.user?.role ?? "employee";

  try {
    const {
      title,
      description,
      category,
      practice,
      court,
      judge,
      status,
      priority,
      nextHearing,
      parties,
      assignedTo,
      localPath,
      tags,
      tasks,
    } = req.body;

    console.log(`[cases:create] [corrId: ${corrId}] [stage: start] [userId: ${userId}] [title: ${typeof title === "string" ? title.slice(0, 50) : "empty"}]`);

    // 1. Validation Stage
    if (!title || !String(title).trim()) {
      console.warn(`[cases:create] [corrId: ${corrId}] [stage: validation_failed] Missing case title`);
      res.status(400).json({ message: "Case title is required" });
      return;
    }

    const cleanTitle = String(title).trim();

    // 2. Idempotency & Deduplication Stage
    const idempotencyKey =
      (req.headers["idempotency-key"] as string) ||
      (req.headers["x-idempotency-key"] as string) ||
      (req.body?.idempotencyKey ? String(req.body.idempotencyKey).trim() : undefined);

    if (idempotencyKey) {
      const existing = await Case.findOne({
        idempotencyKey,
        createdBy: userId,
      }).populate(["assignedTo", "createdBy"]);
      if (existing) {
        console.log(`[cases:create] [corrId: ${corrId}] [stage: idempotent_hit] Returning existing case ${existing._id}`);
        res.status(200).json({ case: existing, idempotent: true });
        return;
      }
    } else {
      // Automatic double-click suppressor: return existing case if identical submission created within 3 seconds
      const recent = await Case.findOne({
        createdBy: userId,
        title: cleanTitle,
        createdAt: { $gte: new Date(Date.now() - 3000) },
      }).populate(["assignedTo", "createdBy"]);
      if (recent) {
        console.log(`[cases:create] [corrId: ${corrId}] [stage: double_click_suppressed] Returning existing case ${recent._id}`);
        res.status(200).json({ case: recent, idempotent: true });
        return;
      }
    }

    // Non-admins can only assign to themselves. Admins can explicitly leave unassigned ([] / null).
    const explicitEmptyAssignees =
      (Array.isArray(assignedTo) && assignedTo.length === 0) ||
      (Array.isArray(req.body.assignedUsers) && req.body.assignedUsers.length === 0) ||
      assignedTo === null;
    let finalAssignedUsers: mongoose.Types.ObjectId[] = [];
    if (userRole === "admin") {
      const rawAssignees = Array.isArray(req.body.assignedUsers)
        ? req.body.assignedUsers
        : (Array.isArray(assignedTo) ? assignedTo : (typeof assignedTo === "string" && assignedTo.includes(",") ? assignedTo.split(",") : (assignedTo ? [assignedTo] : [])));
      
      finalAssignedUsers = rawAssignees
        .map((id: any) => String(id?._id || id).trim())
        .filter((id: string) => mongoose.Types.ObjectId.isValid(id))
        .map((id: string) => new mongoose.Types.ObjectId(id));
    }
    if (finalAssignedUsers.length === 0 && (!explicitEmptyAssignees || userRole !== "admin")) {
      finalAssignedUsers = [new mongoose.Types.ObjectId(userId)];
    }
    const finalAssignedTo = finalAssignedUsers[0] ?? null;

    let parsedNextHearing: Date | null = null;
    if (nextHearing) {
      parsedNextHearing = parseFlexibleDate(nextHearing);
      if (!parsedNextHearing) {
        res.status(400).json({ message: "Invalid hearing date format" });
        return;
      }
    }

    // 3. Parties Resolution & Client Relationship Integrity (Phase 6)
    const sanitizedParties: Array<{
      clientId?: mongoose.Types.ObjectId;
      name: string;
      role: string;
      type: "client" | "sub_client" | "opposing_party" | "counsel" | "other";
    }> = [];

    if (Array.isArray(parties)) {
      for (const p of parties) {
        if (!p || typeof p !== "object" || !p.name || !String(p.name).trim()) continue;
        const partyName = String(p.name).trim();
        const partyRole = String(p.role || "Party").trim();
        let partyType: "client" | "sub_client" | "opposing_party" | "counsel" | "other" =
          ["client", "sub_client", "opposing_party", "counsel", "other"].includes(p.type)
            ? p.type
            : "client";
        let linkedClientId: mongoose.Types.ObjectId | undefined;

        if (p.clientId) {
          if (!mongoose.Types.ObjectId.isValid(p.clientId)) {
            res.status(400).json({ message: `Invalid client ID format: ${p.clientId}` });
            return;
          }
          const realClient = await Client.findById(p.clientId).select("_id name").lean();
          if (!realClient) {
            res.status(400).json({ message: `Client not found with ID: ${p.clientId}` });
            return;
          }
          linkedClientId = realClient._id as mongoose.Types.ObjectId;
        } else if (partyType === "client" || partyType === "sub_client") {
          // Attempt to find existing client by exact name
          const matchingClient = await Client.findOne({
            name: new RegExp(`^${partyName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`, "i"),
          })
            .select("_id")
            .lean();
          if (matchingClient) {
            linkedClientId = matchingClient._id as mongoose.Types.ObjectId;
          } else if (partyType === "client") {
            // Cannot masquerade as a relational client without a real client record
            partyType = "other";
          }
        }

        sanitizedParties.push({
          name: partyName,
          role: partyRole,
          type: partyType,
          ...(linkedClientId ? { clientId: linkedClientId } : {}),
        });
      }
    }

    // Support optional top-level clientId
    if (req.body.clientId) {
      if (!mongoose.Types.ObjectId.isValid(req.body.clientId)) {
        res.status(400).json({ message: `Invalid client ID format: ${req.body.clientId}` });
        return;
      }
      const topClient = await Client.findById(req.body.clientId).select("_id name").lean();
      if (!topClient) {
        res.status(400).json({ message: `Client not found with ID: ${req.body.clientId}` });
        return;
      }
      const hasParty = sanitizedParties.some((p) => p.clientId?.toString() === topClient._id.toString());
      if (!hasParty) {
        sanitizedParties.unshift({
          name: topClient.name,
          role: "Primary Client",
          type: "client",
          clientId: topClient._id as mongoose.Types.ObjectId,
        });
      }
    }

    const timelineEntry = {
      event: "Case created",
      by: req.user?.name ?? "Unknown",
      when: new Date(),
    };

    console.log(`[cases:create] [corrId: ${corrId}] [stage: db_create]`);

    const resolvedCategory =
      typeof category === "string" && category.trim()
        ? category.trim()
        : typeof practice === "string" && practice.trim()
        ? practice.trim()
        : "Other Work";

    const caseData: Record<string, unknown> = {
      title: cleanTitle,
      description: typeof description === "string" ? description.trim() : "",
      category: resolvedCategory,
      practice: resolvedCategory,
      mainCategory: typeof req.body.mainCategory === "string" ? req.body.mainCategory.trim() : undefined,
      subCategory: typeof req.body.subCategory === "string" ? req.body.subCategory.trim() : undefined,
      categoryPath: Array.isArray(req.body.categoryPath) ? req.body.categoryPath.map((p: any) => String(p).trim()).filter(Boolean) : [],
      countCaseNumber: typeof req.body.countCaseNumber === "string" ? req.body.countCaseNumber.trim() : undefined,
      courtCaseId: typeof req.body.courtCaseId === "string" ? req.body.courtCaseId.trim() : (typeof req.body.countCaseNumber === "string" ? req.body.countCaseNumber.trim() : undefined),
      court: typeof court === "string" ? court.trim() : "",
      judge: typeof judge === "string" ? judge.trim() : "",
      status: status || "Active",
      priority: priority || "Medium",
      nextHearing: parsedNextHearing,
      parties: sanitizedParties,
      assignedTo: finalAssignedTo,
      assignedUsers: finalAssignedUsers,
      assignedBy: finalAssignedTo ? userId : null,
      assignedAt: finalAssignedTo ? new Date() : null,
      localPath: typeof localPath === "string" ? localPath.trim() : "",
      createdBy: userId,
      updatedBy: new mongoose.Types.ObjectId(userId),
      tags: Array.isArray(tags) ? tags.map((t) => String(t).trim()).filter(Boolean) : [],
      timeline: [timelineEntry],
      ...(idempotencyKey ? { idempotencyKey } : {}),
    };

    let record;
    try {
      record = await Case.create(caseData);
    } catch (createErr: any) {
      // 4. Counter Collision Recovery: If E11000 duplicate key error on case number,
      // resync counter to maximum database sequence and retry once atomically.
      if (createErr.code === 11000 && createErr.message?.includes("number_1")) {
        console.warn(`[cases:create] [corrId: ${corrId}] [stage: counter_collision] Resyncing case sequence counter...`);
        const year = new Date().getFullYear();
        const counterKey = `case-number-${year}`;
        const prefix = `SW-${year}-`;
        const existingCases = await Case.find(
          { number: { $regex: `^${prefix}` } },
          { number: 1 }
        ).lean();
        let maxCaseSeq = 0;
        for (const c of existingCases) {
          if (c.number && c.number.startsWith(prefix)) {
            const numPart = parseInt(c.number.slice(prefix.length), 10);
            if (!isNaN(numPart) && numPart > maxCaseSeq) maxCaseSeq = numPart;
          }
        }
        await initSequence(counterKey, maxCaseSeq);
        record = await Case.create(caseData);
      } else {
        throw createErr;
      }
    }

    console.log(`[cases:create] [corrId: ${corrId}] [stage: created] [caseId: ${record._id}] [number: ${record.number}]`);

    await record.populate(["assignedTo", "assignedUsers", "createdBy"]);

    // 5. Non-Fatal Audit Logging
    try {
      if (userId) {
        await AuditLog.logWithActivity(
          {
            userId: new mongoose.Types.ObjectId(userId),
            userName: req.user?.name ?? "Unknown",
            action: "create",
            resource: "case",
            resourceId: record._id.toString(),
            resourceName: record.title,
            ip: req.ip,
            userAgent: req.headers["user-agent"],
          },
          req.app.get("io")
        );
      }
    } catch (auditErr: any) {
      console.warn(`[cases:create] [corrId: ${corrId}] Non-fatal audit log error:`, auditErr?.message);
    }

    const io = req.app.get("io");
    if (io) {
      io.emit("case:created", { caseId: record._id.toString() });
    }

    // 5b. Synchronize nextHearing with Calendar
    if (parsedNextHearing) {
      try {
        await syncCaseNextHearingToCalendar({
          caseRecord: record,
          nextHearingDate: parsedNextHearing,
          userId,
          io,
        });
      } catch (calSyncErr: any) {
        console.warn(`[cases:create] [corrId: ${corrId}] Non-fatal calendar sync error:`, calSyncErr?.message);
      }
    }

    // 6. Optional Initial Tasks Creation
    if (Array.isArray(tasks) && tasks.length > 0) {
      console.log(`[cases:create] [corrId: ${corrId}] [stage: initial_tasks] Creating ${tasks.length} initial tasks`);
      const primaryClientParty = sanitizedParties.find((p) => p.clientId);
      const resolvedClientId = primaryClientParty?.clientId || (req.body.clientId ? new mongoose.Types.ObjectId(req.body.clientId) : undefined);

      for (const t of tasks) {
        if (!t || !t.title || !String(t.title).trim()) continue;
        const taskTitle = String(t.title).trim();
        const taskDesc = typeof t.description === "string" ? t.description.trim() : "";
        const taskCategory = typeof t.category === "string" && t.category.trim() ? t.category.trim() : "Court Case";
        const taskPriority = ["High", "Medium", "Low"].includes(t.priority) ? t.priority : "Medium";

        let parsedDeadline: Date | null = null;
        if (t.deadline) {
          const d = new Date(t.deadline);
          if (!isNaN(d.getTime())) parsedDeadline = d;
        }

        // ── P0 FIX ──────────────────────────────────────────────────────────
        // BEFORE (broken):
        //   const taskAssignee =
        //     userRole === "admin" && t.assignedTo &&
        //     mongoose.Types.ObjectId.isValid(t.assignedTo)   // ← always false for arrays
        //       ? t.assignedTo
        //       : userId;   // ← silently substituted creator
        //
        // isValid() returns false when t.assignedTo is an array (the format
        // sent by AssigneeMultiSelect via the frontend), so the intended
        // employee was always replaced by the creator / admin.
        //
        // AFTER (correct): use normaliseAssignees() which handles arrays,
        // single IDs, comma-separated legacy strings, and null/undefined.
        // Each task keeps its own independent assignee list.
        // ────────────────────────────────────────────────────────────────────
        let taskAssignedUsers: mongoose.Types.ObjectId[];
        let taskAssignedTo: mongoose.Types.ObjectId | null;

        if (userRole === "admin") {
          // Prefer the explicit assignedUsers field; fall back to assignedTo.
          const rawTaskAssignees = t.assignedUsers !== undefined ? t.assignedUsers : t.assignedTo;
          const normResult = await normaliseAssignees(rawTaskAssignees, {
            // Fall back to the creator only when the field is genuinely absent.
            fallbackUserId: userId,
          });

          if (!normResult.ok) {
            // Malformed ID – log the warning but don't abort case creation.
            console.warn(
              `[cases:create] [corrId: ${corrId}] Task "${taskTitle}" assignee error: ${normResult.message}. Falling back to creator.`
            );
            taskAssignedUsers = [new mongoose.Types.ObjectId(userId)];
            taskAssignedTo = new mongoose.Types.ObjectId(userId);
          } else {
            taskAssignedUsers = normResult.data.assignedUsers;
            taskAssignedTo = normResult.data.assignedTo;
          }
        } else {
          // Non-admins can only assign to themselves (existing policy preserved).
          taskAssignedUsers = [new mongoose.Types.ObjectId(userId)];
          taskAssignedTo = new mongoose.Types.ObjectId(userId);
        }

        const checklistItems = Array.isArray(t.checklist)
          ? t.checklist
              .map((item: any) => {
                const text = typeof item === "string" ? item.trim() : String(item?.text || "").trim();
                if (!text) return null;
                const subItems = Array.isArray(item?.subItems)
                  ? item.subItems
                      .map((sub: any) => {
                        const subText = typeof sub === "string" ? sub.trim() : String(sub?.text || "").trim();
                        return subText ? { text: subText, done: Boolean(sub?.done) } : null;
                      })
                      .filter(Boolean)
                  : [];
                return {
                  text,
                  done: Boolean(item?.done),
                  subItems,
                };
              })
              .filter(Boolean)
          : [];

        // Build assignment history – one entry per assignee.
        const taskAssignmentHistory = buildInitialAssignmentHistory(
          taskAssignedUsers,
          userId,
          req.user?.name ?? "Admin"
        );

        try {
          const taskMainCategory = typeof t.mainCategory === "string" && t.mainCategory.trim()
            ? t.mainCategory.trim()
            : (typeof req.body.mainCategory === "string" ? req.body.mainCategory.trim() : "");
          const taskSubCategory = typeof t.subCategory === "string" ? t.subCategory.trim() : "";
          const taskCategoryPath = Array.isArray(t.categoryPath)
            ? t.categoryPath.map((part: unknown) => String(part).trim()).filter(Boolean)
            : [taskMainCategory, taskSubCategory].filter(Boolean);

          const createdTask = await Task.create({
            title: taskTitle,
            description: taskDesc,
            notes: typeof t.notes === "string" ? sanitizeInputText(t.notes.trim(), 5000) : "",
            category: taskCategory,
            mainCategory: taskMainCategory,
            subCategory: taskSubCategory,
            categoryPath: taskCategoryPath,
            customCategory: typeof t.customCategory === "string" ? sanitizeInputText(t.customCategory.trim(), 200) : "",
            priority: taskPriority,
            status: "pending",
            deadline: parsedDeadline,
            assignedTo: taskAssignedTo,
            assignedUsers: taskAssignedUsers,
            assignedBy: taskAssignedTo ? new mongoose.Types.ObjectId(userId) : null,
            assignedAt: taskAssignedTo ? new Date() : null,
            assignmentHistory: taskAssignmentHistory,
            caseId: record._id,
            clientId: resolvedClientId,
            checklist: checklistItems,
            localPath: typeof t.localPath === "string" ? sanitizeInputText(t.localPath.trim(), 1000) : "",
            agent: typeof t.agent === "string" ? t.agent.trim().slice(0, 100) : "",
            createdBy: userId,
            updatedBy: new mongoose.Types.ObjectId(userId),
          });

          if (io) {
            io.emit("task:created", {
              taskId: createdTask._id.toString(),
              caseId: record._id.toString(),
            });
          }

          // Notify every intended assignee exactly once.
          // Do NOT notify the creator unless they were explicitly selected.
          for (const assigneeId of taskAssignedUsers) {
            if (assigneeId.toString() !== userId.toString()) {
              try {
                const isUrgent = createdTask.priority === "High";
                await NotificationService.createNotification({
                  userId: assigneeId,
                  type: "TASK_ASSIGNED",
                  title: isUrgent ? "🚨 Urgent Task Assigned" : "New Task Assigned",
                  message: `${req.user?.name ?? "Admin"} assigned you ${isUrgent ? "an urgent" : "a"} task: "${createdTask.title}" on case "${record.title}"`,
                  relatedId: createdTask._id as any,
                  relatedModel: "Task",
                  actorId: new mongoose.Types.ObjectId(userId),
                  metadata: {
                    taskTitle: createdTask.title,
                    taskId: createdTask._id.toString(),
                    caseId: record._id.toString(),
                    priority: createdTask.priority,
                  },
                }, io);
              } catch (notifErr) {
                console.warn(`[cases:create] Task assignment notification error:`, notifErr);
              }
            }
          }
        } catch (taskErr: any) {
          console.warn(`[cases:create] Error creating initial task "${taskTitle}":`, taskErr?.message);
        }
      }
    }


    // Notify all assigned staff members for the new case
    for (const assignee of finalAssignedUsers) {
      if (assignee.toString() !== userId.toString()) {
        try {
          await NotificationService.createNotification({
            userId: assignee,
            type: "CASE_ASSIGNED",
            title: "New Case Assigned",
            message: `${req.user?.name ?? "Admin"} assigned you to case: "${record.title}" (${record.number})`,
            relatedId: record._id as any,
            relatedModel: "Case",
            actorId: new mongoose.Types.ObjectId(userId),
            metadata: {
              caseTitle: record.title,
              caseNumber: record.number,
              caseId: record._id.toString(),
            },
          }, io);
        } catch (notifErr) {
          console.warn("[cases:create] Case assignment notification error:", notifErr);
        }
      }
    }

    const recordObj: any = record.toObject ? record.toObject() : record;
    const assignedUsers = Array.isArray(recordObj.assignedUsers) && recordObj.assignedUsers.length > 0
      ? recordObj.assignedUsers
      : (recordObj.assignedTo ? [recordObj.assignedTo] : []);
    recordObj.assignedUsers = assignedUsers;
    if (!recordObj.assignedTo && assignedUsers.length > 0) {
      recordObj.assignedTo = assignedUsers[0];
    }

    res.status(201).json({ case: recordObj });
  } catch (err: any) {
    console.error(`[cases:create] [corrId: ${corrId}] [stage: failed] Error:`, err);
    if (err.name === "ValidationError") {
      const messages = Object.values(err.errors || {}).map((e: any) => e.message);
      res.status(400).json({ message: messages.length > 0 ? messages.join(", ") : err.message });
      return;
    }
    if (err.code === 11000) {
      res.status(409).json({ message: "A case with this number or idempotency key already exists" });
      return;
    }
    if (err.name === "CastError") {
      res.status(400).json({ message: `Invalid ID format for ${err.path}` });
      return;
    }
    res.status(500).json({ message: err?.message || "Internal server error" });
  }
});

// ---------------------------------------------------------------------------
// PATCH /api/cases/:id — partial update (with authorization)
// ---------------------------------------------------------------------------

router.patch("/:id", requireResourceAccess("case"), async (req: Request, res: Response) => {
  try {
    // ---------------------------------------------------------------------------
    // Explicit field whitelist — never spread req.body directly into DB updates.
    // Internal fields: _id, number, createdBy, createdAt, updatedAt
    // are server-controlled and must not be modifiable via this endpoint.
    // ---------------------------------------------------------------------------
    const ALLOWED_FIELDS = [
      "title", "description", "category", "practice", "mainCategory", "subCategory",
      "categoryPath", "countCaseNumber", "court", "judge", "courtCaseId",
      "status", "priority", "nextHearing", "parties", "tags", "progress", "localPath",
    ] as const;

    const updates: Record<string, unknown> = {
      updatedBy: new mongoose.Types.ObjectId(req.userId!),
    };
    for (const key of ALLOWED_FIELDS) {
      if (req.body[key] !== undefined) updates[key] = req.body[key];
    }

    if (updates["category"] !== undefined) {
      updates["practice"] = updates["category"];
    } else if (updates["practice"] !== undefined) {
      updates["category"] = updates["practice"];
    }

    const existing = await Case.findById(req.params["id"]);
    if (!existing) {
      res.status(404).json({ message: "Case not found" });
      return;
    }

    // assignedTo / assignedUsers: only admins may reassign to other users.
    if (req.body["assignedTo"] !== undefined || req.body["assignedUsers"] !== undefined) {
      const rawAssignVal = req.body["assignedUsers"] !== undefined ? req.body["assignedUsers"] : req.body["assignedTo"];
      let newAssignees: mongoose.Types.ObjectId[] = [];
      if (Array.isArray(rawAssignVal)) {
        newAssignees = rawAssignVal
          .map((id: any) => String(id?._id || id).trim())
          .filter((id: string) => mongoose.Types.ObjectId.isValid(id))
          .map((id: string) => new mongoose.Types.ObjectId(id));
      } else if (typeof rawAssignVal === "string" && rawAssignVal.includes(",")) {
        newAssignees = rawAssignVal
          .split(",")
          .map((id: string) => id.trim())
          .filter((id: string) => mongoose.Types.ObjectId.isValid(id))
          .map((id: string) => new mongoose.Types.ObjectId(id));
      } else if (rawAssignVal && mongoose.Types.ObjectId.isValid(String(rawAssignVal))) {
        newAssignees = [new mongoose.Types.ObjectId(String(rawAssignVal))];
      } else if (rawAssignVal === null || rawAssignVal === "" || rawAssignVal === "none") {
        newAssignees = [];
      }

      const isSelf = newAssignees.length === 1 && newAssignees[0].toString() === String(req.userId);
      if (req.user?.role === "admin" || isSelf || newAssignees.length === 0) {
        const primaryAssignee = newAssignees.length > 0 ? newAssignees[0] : null;
        updates["assignedUsers"] = newAssignees;
        updates["assignedTo"] = primaryAssignee;
        updates["assignedBy"] = req.userId;
        updates["assignedAt"] = primaryAssignee ? new Date() : null;

        if (primaryAssignee) {
          const histEntry = {
            fromUser: existing.assignedTo || null,
            toUser: primaryAssignee,
            assignedBy: req.userId,
            action: "assigned",
            note: "Case assignment updated",
            timestamp: new Date(),
          };
          if (!updates["$push"]) updates["$push"] = {};
          (updates["$push"] as any)["assignmentHistory"] = histEntry;
        }
      } else {
        res.status(403).json({ message: "Cannot assign case to another user" });
        return;
      }
    }

    // Convert nextHearing string to Date if provided, or null if cleared
    if (updates["nextHearing"] !== undefined) {
      if (!updates["nextHearing"]) {
        updates["nextHearing"] = null;
      } else {
        const parsed = parseFlexibleDate(updates["nextHearing"]);
        if (!parsed) {
          res.status(400).json({ message: "Invalid hearing date format" });
          return;
        }
        updates["nextHearing"] = parsed;
      }
    }

    // Add timeline entry if status is changing
    if (updates["status"] && existing.status !== updates["status"]) {
      const timelineEntry = {
        event: `Status changed to ${updates["status"]}`,
        by: req.user?.name ?? "Unknown",
        when: new Date(),
      };
      if (!updates["$push"]) updates["$push"] = {};
      (updates["$push"] as any)["timeline"] = timelineEntry;
    }

    // Parties validation stage for PATCH
    if (updates["parties"] !== undefined && Array.isArray(updates["parties"])) {
      const sanitizedParties: Array<{
        clientId?: mongoose.Types.ObjectId;
        name: string;
        role: string;
        type: "client" | "sub_client" | "opposing_party" | "counsel" | "other";
      }> = [];

      for (const p of updates["parties"] as any[]) {
        if (!p || typeof p !== "object" || !p.name || !String(p.name).trim()) continue;
        const partyName = String(p.name).trim();
        const partyRole = String(p.role || "Party").trim();
        let partyType: "client" | "sub_client" | "opposing_party" | "counsel" | "other" =
          ["client", "sub_client", "opposing_party", "counsel", "other"].includes(p.type)
            ? p.type
            : "client";
        let linkedClientId: mongoose.Types.ObjectId | undefined;

        if (p.clientId) {
          if (!mongoose.Types.ObjectId.isValid(p.clientId)) {
            res.status(400).json({ message: `Invalid client ID format: ${p.clientId}` });
            return;
          }
          const realClient = await Client.findById(p.clientId).select("_id name").lean();
          if (!realClient) {
            res.status(400).json({ message: `Client not found with ID: ${p.clientId}` });
            return;
          }
          linkedClientId = realClient._id as mongoose.Types.ObjectId;
        } else if (partyType === "client" || partyType === "sub_client") {
          const matchingClient = await Client.findOne({
            name: new RegExp(`^${partyName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`, "i"),
          })
            .select("_id")
            .lean();
          if (matchingClient) {
            linkedClientId = matchingClient._id as mongoose.Types.ObjectId;
          } else if (partyType === "client") {
            partyType = "other";
          }
        }

        sanitizedParties.push({
          name: partyName,
          role: partyRole,
          type: partyType,
          ...(linkedClientId ? { clientId: linkedClientId } : {}),
        });
      }
      updates["parties"] = sanitizedParties;
    }

    // Top-level clientId support in PATCH to quickly link or unlink client
    if (req.body.clientId !== undefined) {
      if (req.body.clientId === null || req.body.clientId === "") {
        const currentParties = (updates["parties"] as any[]) || existing.parties || [];
        updates["parties"] = currentParties.filter((p: any) => p.type !== "client" && !p.clientId);
      } else {
        if (!mongoose.Types.ObjectId.isValid(req.body.clientId)) {
          res.status(400).json({ message: `Invalid client ID format: ${req.body.clientId}` });
          return;
        }
        const clientDoc = await Client.findById(req.body.clientId).select("_id name").lean();
        if (!clientDoc) {
          res.status(400).json({ message: `Client not found with ID: ${req.body.clientId}` });
          return;
        }
        const currentParties = ((updates["parties"] as any[]) || existing.parties || []).slice();
        const otherParties = currentParties.filter(
          (p: any) => p.type !== "client" && p.clientId?.toString() !== clientDoc._id.toString()
        );
        const role = typeof req.body.clientRole === "string" && req.body.clientRole.trim()
          ? req.body.clientRole.trim()
          : "Primary Client";
        updates["parties"] = [
          {
            name: clientDoc.name,
            role,
            type: "client",
            clientId: clientDoc._id as mongoose.Types.ObjectId,
          },
          ...otherParties,
        ];
      }
    }

    const existingCase = await Case.findById(req.params["id"]);
    if (!existingCase) {
      res.status(404).json({ message: "Case not found" });
      return;
    }

    const previousNextHearing = existingCase.nextHearing;
    let record: any;

    await withTransactionOrFallback(async (session) => {
      record = await Case.findByIdAndUpdate(req.params["id"], updates, {
        new: true,
        runValidators: true,
        session: session || undefined,
      })
        .populate("assignedTo", "name email title role avatar avatarUrl")
        .populate("assignedUsers", "name email title role avatar avatarUrl")
        .populate("assignedBy", "name email title")
        .populate("createdBy", "name email")
        .populate("parties.clientId", "name email phone")
        .populate("assignmentHistory.fromUser", "name email")
        .populate("assignmentHistory.toUser", "name email")
        .populate("assignmentHistory.assignedBy", "name email");

      if (updates["parties"] !== undefined) {
        const primaryClientParty = (record.parties || []).find((p: any) => (p.type === "client" || p.type === "sub_client") && p.clientId);
        const primaryClientIdValue = primaryClientParty
          ? ((primaryClientParty.clientId as any)?._id ?? primaryClientParty.clientId)
          : null;
        const newClientId = primaryClientIdValue
          ? new mongoose.Types.ObjectId(String(primaryClientIdValue))
          : null;

        // Keep the client relationship consistent across the case's linked tasks
        // and task attachments. Case-level documents are updated separately so
        // task-specific document relationships are never overwritten blindly.
        const linkedTasks = await Task.find({ caseId: record._id, isDeleted: { $ne: true } })
          .select("_id")
          .session(session)
          .lean();
        const linkedTaskIds = linkedTasks.map((t) => t._id);

        await Task.updateMany(
          { _id: { $in: linkedTaskIds } },
          { $set: { clientId: newClientId } },
          { session: session || undefined },
        );

        await DocumentModel.updateMany(
          {
            caseId: record._id,
            $or: [{ taskId: null }, { taskId: { $exists: false } }],
          },
          { $set: { clientId: newClientId } },
          { session: session || undefined },
        );

        if (linkedTaskIds.length > 0) {
          await DocumentModel.updateMany(
            { caseId: record._id, taskId: { $in: linkedTaskIds } },
            { $set: { clientId: newClientId } },
            { session: session || undefined },
          );
        }
      }

      // Synchronize nextHearing with Calendar
      if (updates["nextHearing"] !== undefined) {
        const hearingRemarks =
          typeof req.body.remarks === "string"
            ? req.body.remarks
            : typeof req.body.hearingRemarks === "string"
              ? req.body.hearingRemarks
              : undefined;
        try {
          await syncCaseNextHearingToCalendar({
            caseRecord: record,
            nextHearingDate: updates["nextHearing"] as Date | null,
            userId: req.userId!,
            io: null, // Defer socket emission until after transaction/session commits
            remarks: hearingRemarks,
            status: req.body.hearingStatus,
            session: session || undefined,
          });
        } catch (calSyncErr: any) {
          // In standalone MongoDB topology without transactions, execute compensatory rollback
          if (!session) {
            await Case.findByIdAndUpdate(req.params["id"], {
              nextHearing: previousNextHearing,
            });
          }
          throw new Error(`Calendar synchronization failed: ${calSyncErr?.message || "Unknown error"}. Case hearing date was rolled back.`);
        }

        const nextHearingVal = updates["nextHearing"] as Date | null;
        const formattedHearing = nextHearingVal
          ? nextHearingVal.toLocaleString("en-IN", {
              timeZone: "Asia/Kolkata",
              day: "2-digit",
              month: "short",
              year: "numeric",
              hour: "2-digit",
              minute: "2-digit",
              hour12: true,
            })
          : null;
        const timelineEntry = {
          event: formattedHearing
            ? `Next hearing scheduled: ${formattedHearing}${hearingRemarks ? ` — ${hearingRemarks.trim()}` : ""}`
            : "Next hearing date cleared",
          by: req.user?.name ?? "Staff",
          when: new Date(),
        };
        record = await Case.findByIdAndUpdate(
          req.params["id"],
          { $push: { timeline: timelineEntry } },
          { new: true, session: session || undefined },
        )
          .populate("assignedTo", "name email title role avatar avatarUrl")
          .populate("assignedUsers", "name email title role avatar avatarUrl")
          .populate("assignedBy", "name email title")
          .populate("createdBy", "name email")
          .populate("parties.clientId", "name email phone")
          .populate("assignmentHistory.fromUser", "name email")
          .populate("assignmentHistory.toUser", "name email")
          .populate("assignmentHistory.assignedBy", "name email");
      }
    });

    const updatedFields = Object.keys(updates).filter((k) => k !== "updatedBy");
    const updateDetails = updatedFields.length > 0 ? `Updated ${updatedFields.join(", ")}` : "Case updated";
    const humanMessage = `${req.user?.name || "An employee"} updated case "${record.number} — ${record.title}": ${updateDetails}`;

    await recordCaseAuditAndAdminNotification(req, {
      caseRecord: record,
      action: "update",
      mutationType: "details_update",
      details: updateDetails,
      humanMessage,
      diffs: updatedFields,
      io: req.app.get("io"),
    });

    const io = req.app.get("io");
    if (io) {
      io.emit("case:updated", { caseId: record._id.toString() });
      if (updates["nextHearing"] !== undefined) {
        io.emit("calendar:event:updated", { caseId: record._id.toString() });
      }
    }

    const recordObj: any = record.toObject ? record.toObject() : record;
    const assignedUsers = Array.isArray(recordObj.assignedUsers) && recordObj.assignedUsers.length > 0
      ? recordObj.assignedUsers
      : (recordObj.assignedTo ? [recordObj.assignedTo] : []);
    recordObj.assignedUsers = assignedUsers;
    if (!recordObj.assignedTo && assignedUsers.length > 0) {
      recordObj.assignedTo = assignedUsers[0];
    }

    res.json({ case: recordObj });
  } catch (err: any) {
    console.error("[cases] Update error:", err);
    if (err.name === "ValidationError") {
      const messages = Object.values(err.errors || {}).map((e: any) => e.message);
      res.status(400).json({ message: messages.length > 0 ? messages.join(", ") : err.message });
      return;
    }
    if (err.code === 11000) {
      res.status(409).json({ message: "Duplicate record exists" });
      return;
    }
    if (err.name === "CastError") {
      res.status(400).json({ message: `Invalid ID format for ${err.path}` });
      return;
    }
    res.status(500).json({ message: err?.message || "Internal server error" });
  }
});

// ---------------------------------------------------------------------------
// PATCH /api/cases/:id/follow-up — update case follow-up / next hearing date
// ---------------------------------------------------------------------------

router.patch("/:id/follow-up", requireResourceAccess("case"), async (req: Request, res: Response) => {
  try {
    const caseId = req.params["id"];
    const caseRecord = await Case.findById(caseId);
    if (!caseRecord) {
      res.status(404).json({ message: "Case not found" });
      return;
    }

    const { nextHearing, hearingRemarks, hearingStatus } = req.body;
    let parsedNextHearing: Date | null = null;
    if (nextHearing) {
      parsedNextHearing = parseFlexibleDate(nextHearing);
      if (!parsedNextHearing) {
        res.status(400).json({ message: "Invalid follow-up or hearing date format" });
        return;
      }
    }

    const oldHearingStr = caseRecord.nextHearing ? new Date(caseRecord.nextHearing).toISOString() : "None";
    caseRecord.nextHearing = parsedNextHearing;
    caseRecord.updatedBy = new mongoose.Types.ObjectId(req.userId!);
    const formattedHearing = parsedNextHearing
      ? parsedNextHearing.toLocaleString("en-IN", {
          timeZone: "Asia/Kolkata",
          day: "2-digit",
          month: "short",
          year: "numeric",
          hour: "2-digit",
          minute: "2-digit",
          hour12: true,
        })
      : null;
    caseRecord.timeline.push({
      event: formattedHearing
        ? `Next hearing scheduled: ${formattedHearing}${hearingRemarks ? ` — ${String(hearingRemarks).trim()}` : ""}`
        : "Next hearing date cleared",
      by: req.user?.name ?? "Staff",
      when: new Date(),
    });
    await caseRecord.save();

    if (parsedNextHearing) {
      try {
        await syncCaseNextHearingToCalendar({
          caseRecord,
          nextHearingDate: parsedNextHearing,
          remarks: typeof hearingRemarks === "string" ? hearingRemarks : undefined,
          status: hearingStatus,
          userId: req.userId!,
        });
      } catch (calErr: any) {
        console.warn("[cases] Calendar sync error for follow-up update:", calErr);
      }
    }

    try {
      await AuditLog.create({
        userId: req.userId,
        userName: req.user?.name ?? "Unknown",
        action: "update",
        resource: "case",
        resourceId: caseRecord._id.toString(),
        resourceName: caseRecord.title,
        details: `Updated case follow-up / hearing date from ${oldHearingStr} to ${parsedNextHearing ? parsedNextHearing.toISOString() : "None"}${hearingRemarks ? ` (Remarks: ${hearingRemarks})` : ""}`,
        ip: req.ip,
        userAgent: req.headers["user-agent"],
        metadata: {
          subAction: "update_case_follow_up",
          oldHearing: oldHearingStr,
          newHearing: parsedNextHearing ? parsedNextHearing.toISOString() : null,
          remarks: hearingRemarks || null,
        },
      });
    } catch (auditErr) {
      console.error("[cases] Audit log error on follow-up update:", auditErr);
    }

    const io = req.app.get("io");
    if (io) {
      io.emit("case:updated", { caseId: caseRecord._id, nextHearing: parsedNextHearing });
    }

    res.json({
      success: true,
      message: "Case follow-up date updated successfully",
      case: caseRecord,
    });
  } catch (err: any) {
    console.error("[cases] Follow-up update error:", err);
    res.status(500).json({ message: err?.message || "Internal server error" });
  }
});

// ---------------------------------------------------------------------------
// POST /api/cases/:id/link-client — dedicated client linkage endpoint
// ---------------------------------------------------------------------------

router.post("/:id/link-client", requireResourceAccess("case"), async (req: Request, res: Response) => {
  try {
    const { clientId, clientRole = "Primary Client" } = req.body;
    if (!clientId || !mongoose.Types.ObjectId.isValid(clientId)) {
      res.status(400).json({ message: "Valid clientId is required" });
      return;
    }
    const [caseDoc, clientDoc] = await Promise.all([
      Case.findById(req.params["id"]),
      Client.findById(clientId).select("_id name email phone").lean(),
    ]);
    if (!caseDoc) {
      res.status(404).json({ message: "Case not found" });
      return;
    }
    if (!clientDoc) {
      res.status(404).json({ message: "Client not found" });
      return;
    }

    const otherParties = (caseDoc.parties || []).filter(
      (p: any) => p.type !== "client" && p.clientId?.toString() !== clientDoc._id.toString()
    );
    const newParties = [
      {
        name: clientDoc.name,
        role: String(clientRole || "Primary Client").trim(),
        type: "client" as const,
        clientId: clientDoc._id as mongoose.Types.ObjectId,
      },
      ...otherParties,
    ];
    caseDoc.parties = newParties as any;
    caseDoc.updatedBy = new mongoose.Types.ObjectId(req.userId!) as any;
    caseDoc.timeline.push({
      event: `Linked client ${clientDoc.name}`,
      by: req.user?.name ?? "Staff",
      when: new Date(),
    });
    await caseDoc.save();

    const populated = await Case.findById(caseDoc._id)
      .populate("assignedTo", "name email title role avatar avatarUrl")
      .populate("assignedUsers", "name email title role avatar avatarUrl")
      .populate("parties.clientId", "name email phone tag type")
      .lean();

    const io = req.app.get("io");
    if (io) {
      io.emit("case:updated", { caseId: caseDoc._id.toString() });
      io.emit("client:updated", { clientId: clientDoc._id.toString() });
    }

    res.json({ case: populated, message: "Client linked successfully" });
  } catch (err: any) {
    console.error("[cases] Link client error:", err);
    res.status(500).json({ message: err?.message || "Internal server error" });
  }
});

// ---------------------------------------------------------------------------
// POST /api/cases/import-excel — batch update cases from validated Excel import
// ---------------------------------------------------------------------------

router.post("/import-excel", async (req: Request, res: Response) => {
  try {
    if (req.user!.role !== "admin" && !req.user?.permissions?.cases) {
      res.status(403).json({ message: "You do not have permission to import cases" });
      return;
    }

    const { rows } = req.body as { rows?: Array<{ id: string; updates: Record<string, any> }> };
    if (!Array.isArray(rows) || rows.length === 0) {
      res.status(400).json({ message: "No rows provided for import" });
      return;
    }

    const ALLOWED_IMPORT_FIELDS = [
      "title", "description", "category", "practice", "mainCategory",
      "subCategory", "court", "courtCaseId", "priority", "status", "nextHearing",
    ];

    let updatedCount = 0;
    let unchangedCount = 0;
    const errors: Array<{ id: string; message: string }> = [];

    for (let i = 0; i < rows.length; i++) {
      const row = rows[i];
      if (!row || !row.id || !mongoose.Types.ObjectId.isValid(row.id)) {
        errors.push({ id: row?.id || `Row ${i + 1}`, message: "Invalid case record ID" });
        continue;
      }

      const caseDoc = await Case.findById(row.id);
      if (!caseDoc) {
        errors.push({ id: row.id, message: `Case with ID ${row.id} not found` });
        continue;
      }

      const safeUpdates: Record<string, any> = {};
      let hasChanges = false;

      for (const field of ALLOWED_IMPORT_FIELDS) {
        if (row.updates && row.updates[field] !== undefined) {
          const newVal = row.updates[field];
          const currVal = (caseDoc as any)[field];
          if (String(newVal ?? "").trim() !== String(currVal ?? "").trim()) {
            safeUpdates[field] = newVal;
            hasChanges = true;
          }
        }
      }

      if (!hasChanges) {
        unchangedCount++;
        continue;
      }

      if (safeUpdates["title"] !== undefined && !String(safeUpdates["title"]).trim()) {
        errors.push({ id: row.id, message: "Case title cannot be blank" });
        continue;
      }

      if (safeUpdates["priority"] && !["High", "Medium", "Low"].includes(safeUpdates["priority"])) {
        errors.push({ id: row.id, message: `Invalid priority "${safeUpdates["priority"]}" (must be High, Medium, or Low)` });
        continue;
      }

      if (safeUpdates["category"] && !safeUpdates["practice"]) {
        safeUpdates["practice"] = safeUpdates["category"];
      } else if (safeUpdates["practice"] && !safeUpdates["category"]) {
        safeUpdates["category"] = safeUpdates["practice"];
      }

      safeUpdates["updatedBy"] = new mongoose.Types.ObjectId(req.userId!);
      Object.assign(caseDoc, safeUpdates);
      await caseDoc.save();
      updatedCount++;

      await AuditLog.create({
        userId: req.userId,
        userName: req.user?.name ?? "Unknown",
        action: "update",
        resource: "case",
        resourceId: caseDoc._id.toString(),
        resourceName: caseDoc.title,
        details: "Updated via Excel Import",
        ip: req.ip,
        userAgent: req.headers["user-agent"],
      });
    }

    const io = req.app.get("io");
    if (io && updatedCount > 0) {
      io.emit("case:updated", { count: updatedCount });
    }

    res.json({
      success: true,
      updatedCount,
      unchangedCount,
      errors,
    });
  } catch (err) {
    console.error("[cases] Excel import error:", err);
    res.status(500).json({ message: "Failed to process case Excel import" });
  }
});

// ---------------------------------------------------------------------------
// POST /api/cases/:id/request-deletion — request deletion approval
// ---------------------------------------------------------------------------

router.post("/:id/request-deletion", requireResourceAccess("case"), async (req: Request, res: Response) => {
  try {
    const { reason } = req.body;
    const cleanReason = typeof reason === "string" ? reason.trim() : "";
    if (!cleanReason) {
      res.status(400).json({ message: "Reason for deletion request is required", field: "reason" });
      return;
    }

    const caseRecord = await Case.findById(req.params["id"]);
    if (!caseRecord) {
      res.status(404).json({ message: "Case not found" });
      return;
    }

    const approvalRequest = await ApprovalRequest.create({
      type: "case_delete",
      entityType: "Case",
      entityId: caseRecord._id,
      requesterId: new mongoose.Types.ObjectId(req.userId!),
      reason: cleanReason,
      status: "pending",
    });

    caseRecord.pendingDeletion = true;
    caseRecord.deletionReason = cleanReason;
    caseRecord.updatedBy = new mongoose.Types.ObjectId(req.userId!);
    await caseRecord.save();

    // Notify admins
    const admins = await User.find({ role: "admin" }).select("_id");
    const io = req.app.get("io");
    for (const admin of admins) {
      await NotificationService.createNotification(
        {
          userId: admin._id,
          type: "APPROVAL_REQUESTED",
          title: "Case Deletion Request",
          message: `${req.user?.name ?? "An employee"} requested deletion of case "${caseRecord.title}": ${cleanReason}`,
          relatedId: approvalRequest._id as any,
          relatedModel: "ApprovalRequest",
          actorId: new mongoose.Types.ObjectId(req.userId!),
          metadata: {
            caseId: caseRecord._id.toString(),
            approvalRequestId: approvalRequest._id.toString(),
          },
        },
        io
      );
    }

    if (io) {
      io.emit("case:updated", { caseId: caseRecord._id.toString() });
    }

    res.status(201).json({
      message: "Case deletion request submitted for administrator approval",
      approvalRequest,
      case: caseRecord,
    });
  } catch (err: any) {
    console.error("[cases] Request deletion error:", err);
    res.status(500).json({ message: err?.message || "Internal server error" });
  }
});

// ---------------------------------------------------------------------------
// DELETE /api/cases/:id — soft-delete / archive case (admin only)
// Legal records must not be destroyed; use archive semantics instead.
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// POST /api/cases/:id/complete — mark case completed (or request approval if employee)
// ---------------------------------------------------------------------------
router.post("/:id/complete", requireResourceAccess("case"), async (req: Request, res: Response) => {
  try {
    const caseId = req.params["id"];
    const caseRecord = await Case.findById(caseId);
    if (!caseRecord || caseRecord.isDeleted) {
      res.status(404).json({ message: "Case not found" });
      return;
    }

    const io = req.app.get("io");
    const now = new Date();
    const isAdmin = req.user?.role === "admin";
    const note = typeof req.body.note === "string" ? req.body.note.trim() : "";

    if (!isAdmin) {
      // Employee flow: Requires admin approval
      let approvalRequest = await ApprovalRequest.findOne({
        entityId: caseRecord._id,
        type: "case_completion",
        status: "pending",
      });

      if (!approvalRequest) {
        approvalRequest = await ApprovalRequest.create({
          type: "case_completion",
          entityType: "Case",
          entityId: caseRecord._id,
          requesterId: new mongoose.Types.ObjectId(req.userId!),
          reason: note || "Case completion requested by employee",
          status: "pending",
        });
      }

      caseRecord.submittedForApprovalAt = now;
      caseRecord.updatedBy = new mongoose.Types.ObjectId(req.userId!);
      caseRecord.timeline.push({
        event: `Case completion submitted for approval by ${req.user?.name ?? "Employee"}`,
        by: req.user?.name ?? "Employee",
        when: now,
      });
      await caseRecord.save();

      // Notify all admins
      const admins = await User.find({ role: "admin" }).select("_id");
      for (const admin of admins) {
        await NotificationService.createNotification(
          {
            userId: admin._id,
            type: "APPROVAL_REQUESTED",
            title: "Case Completion Requested",
            message: `${req.user?.name ?? "An employee"} has marked case "${caseRecord.number} - ${caseRecord.title}" as completed (Pending approval).`,
            relatedId: approvalRequest._id as any,
            relatedModel: "ApprovalRequest",
            actorId: new mongoose.Types.ObjectId(req.userId!),
            metadata: {
              caseId: caseRecord._id.toString(),
              approvalRequestId: approvalRequest._id.toString(),
            },
          },
          io
        );
      }

      if (io) {
        io.emit("case:updated", { caseId: caseRecord._id.toString() });
      }

      res.json({
        message: "Case completion submitted for administrator approval",
        pendingApproval: true,
        approvalId: approvalRequest._id,
        case: caseRecord,
      });
      return;
    }

    // Admin flow: Directly completes case and marks all tasks under it completed
    caseRecord.status = "Closed";
    caseRecord.completedAt = now;
    caseRecord.approvedAt = now;
    caseRecord.submittedForApprovalAt = null;
    caseRecord.rejectedAt = null;
    caseRecord.updatedBy = new mongoose.Types.ObjectId(req.userId!);
    caseRecord.timeline.push({
      event: `Case marked completed by ${req.user?.name ?? "Administrator"}`,
      by: req.user?.name ?? "Administrator",
      when: now,
    });
    await caseRecord.save();

    // Mark all tasks under this case as completed
    await Task.updateMany(
      { caseId: caseRecord._id, isDeleted: { $ne: true }, status: { $ne: "completed" } },
      {
        $set: {
          status: "completed",
          completedAt: now,
          approvedAt: now,
          approvedBy: new mongoose.Types.ObjectId(req.userId!),
        },
      }
    );

    // If there was any pending approval request for this case, mark it approved
    await ApprovalRequest.updateMany(
      { entityId: caseRecord._id, type: "case_completion", status: "pending" },
      {
        $set: {
          status: "approved",
          reviewedBy: new mongoose.Types.ObjectId(req.userId!),
          reviewedAt: now,
          decisionRemark: note || "Directly approved by administrator",
        },
      }
    );

    if (io) {
      io.emit("case:updated", { caseId: caseRecord._id.toString() });
      io.emit("task:updated", { caseId: caseRecord._id.toString() });
    }

    res.json({
      message: "Case and all associated tasks marked as completed",
      pendingApproval: false,
      case: caseRecord,
    });
  } catch (err: any) {
    console.error("[cases] Complete case error:", err);
    res.status(500).json({ message: err?.message || "Internal server error" });
  }
});

// ---------------------------------------------------------------------------
// POST /api/cases/:id/reopen — reopen a completed case
// ---------------------------------------------------------------------------
router.post("/:id/reopen", requireResourceAccess("case"), async (req: Request, res: Response) => {
  try {
    const caseId = req.params["id"];
    const caseRecord = await Case.findById(caseId);
    if (!caseRecord || caseRecord.isDeleted) {
      res.status(404).json({ message: "Case not found" });
      return;
    }

    const io = req.app.get("io");
    const now = new Date();
    const userName = req.user?.name ?? "User";

    caseRecord.status = "Active";
    caseRecord.completedAt = null;
    caseRecord.submittedForApprovalAt = null;
    caseRecord.rejectedAt = null;
    caseRecord.updatedBy = new mongoose.Types.ObjectId(req.userId!);
    caseRecord.timeline.push({
      event: `Case reopened by ${userName}`,
      by: userName,
      when: now,
    });
    await caseRecord.save();

    // Cancel any pending completion approval requests
    await ApprovalRequest.updateMany(
      { entityId: caseRecord._id, type: "case_completion", status: "pending" },
      {
        $set: {
          status: "cancelled",
          decisionRemark: `Case reopened by ${userName}`,
        },
      }
    );

    // Notify all admins that user reopened the case
    const admins = await User.find({ role: "admin" }).select("_id");
    for (const admin of admins) {
      if (admin._id.toString() === req.userId) continue;
      await NotificationService.createNotification(
        {
          userId: admin._id,
          type: "CUSTOM",
          title: "Case Reopened",
          message: `${userName} has reopened case "${caseRecord.number} - ${caseRecord.title}".`,
          relatedId: caseRecord._id as any,
          relatedModel: "Case",
          actorId: new mongoose.Types.ObjectId(req.userId!),
          metadata: {
            caseId: caseRecord._id.toString(),
            caseNumber: caseRecord.number,
            action: "reopen",
          },
        },
        io
      );
    }

    if (io) {
      io.emit("case:updated", { caseId: caseRecord._id.toString() });
    }

    res.json({
      message: "Case reopened successfully",
      case: caseRecord,
    });
  } catch (err: any) {
    console.error("[cases] Reopen case error:", err);
    res.status(500).json({ message: err?.message || "Internal server error" });
  }
});

router.delete("/:id", requireResourceAccess("case"), async (req: Request, res: Response) => {
  try {
    if (req.user?.role !== "admin") {
      res.status(403).json({
        message: "Non-admin users cannot delete cases directly. Please submit a deletion request for administrator approval.",
        code: "DELETION_APPROVAL_REQUIRED",
      });
      return;
    }

    const permanent = req.query["permanent"] === "true" || req.query["permanent"] === "1";

    if (permanent) {
      const existing = await Case.findById(req.params["id"]);
      if (!existing) {
        res.status(404).json({ message: "Case not found" });
        return;
      }

      const [deletedTasks, deletedEvents, deletedHearings] = await Promise.all([
        Task.deleteMany({ caseId: existing._id }),
        CalendarEvent.deleteMany({ caseId: existing._id }),
        HearingRecord.deleteMany({ caseId: existing._id }),
        DocumentModel.deleteMany({ caseId: existing._id }),
        ApprovalRequest.deleteMany({ entityType: "Case", entityId: existing._id }),
        Case.findByIdAndDelete(existing._id),
      ]);

      await AuditLog.logWithActivity(
        {
          userId: new mongoose.Types.ObjectId(req.userId!),
          userName: req.user?.name ?? "Unknown",
          action: "delete",
          resource: "case",
          resourceId: existing._id.toString(),
          resourceName: existing.title,
          details: `Case permanently deleted (${deletedTasks.deletedCount} tasks, ${deletedEvents.deletedCount} calendar events, ${deletedHearings.deletedCount} hearings removed)`,
          ip: req.ip,
          userAgent: req.headers["user-agent"],
        },
        req.app.get("io"),
      );

      const io = req.app.get("io");
      if (io) {
        io.emit("case:deleted", { caseId: existing._id.toString() });
        io.emit("task:updated", { caseId: existing._id.toString() });
      }

      res.json({
        message: "Case and associated records permanently deleted",
        case: existing,
      });
      return;
    }

    const record = await Case.findByIdAndUpdate(
      req.params["id"],
      {
        $set: {
          status: "Archived",
          isDeleted: true,
          deletedAt: new Date(),
          deletedBy: new mongoose.Types.ObjectId(req.userId!),
          archivedAt: new Date(),
          archivedBy: new mongoose.Types.ObjectId(req.userId!),
          pendingDeletion: false,
          updatedBy: new mongoose.Types.ObjectId(req.userId!),
        },
        $push: {
          timeline: {
            event: "Case deleted / archived",
            by: req.user?.name ?? "Unknown",
            when: new Date(),
          },
        },
      },
      { new: true }
    );

    if (!record) {
      res.status(404).json({ message: "Case not found" });
      return;
    }

    await Promise.all([
      Task.updateMany(
        { caseId: record._id, isDeleted: { $ne: true } },
        {
          $set: {
            isDeleted: true,
            deletedAt: new Date(),
            deletedBy: new mongoose.Types.ObjectId(req.userId!),
          },
        },
      ),
      CalendarEvent.deleteMany({ caseId: record._id }),
      HearingRecord.deleteMany({ caseId: record._id }),
    ]);

    await AuditLog.logWithActivity(
      {
        userId: new mongoose.Types.ObjectId(req.userId!),
        userName: req.user?.name ?? "Unknown",
        action: "delete",
        resource: "case",
        resourceId: record._id.toString(),
        resourceName: record.title,
        details: "Case archived and soft-deleted",
        ip: req.ip,
        userAgent: req.headers["user-agent"],
      },
      req.app.get("io")
    );

    const io = req.app.get("io");
    if (io) {
      io.emit("case:deleted", {
        caseId: record._id.toString(),
      });
    }

    res.json({ message: "Case archived", case: record });
  } catch (err) {
    console.error("[cases] Archive error:", err);
    res.status(500).json({ message: "Internal server error" });
  }
});

// ---------------------------------------------------------------------------
// POST /api/cases/:id/forward — forward case to another user
// ---------------------------------------------------------------------------
router.post("/:id/forward", requireResourceAccess("case"), async (req: Request, res: Response) => {
  try {
    const { toUserId, note } = req.body;
    if (!toUserId || !mongoose.Types.ObjectId.isValid(toUserId)) {
      res.status(400).json({ message: "Valid target user ID (toUserId) is required" });
      return;
    }

    const targetUser = await User.findById(toUserId).select("name email").lean();
    if (!targetUser) {
      res.status(404).json({ message: "Target user not found" });
      return;
    }

    const record = await Case.findById(req.params["id"]);
    if (!record) {
      res.status(404).json({ message: "Case not found" });
      return;
    }

    const previousAssignee = record.assignedTo;
    const fromUser = previousAssignee || record.createdBy;
    const now = new Date();

    record.assignedTo = new mongoose.Types.ObjectId(toUserId);
    record.assignedBy = new mongoose.Types.ObjectId(req.userId!);
    record.assignedAt = now;

    record.assignmentHistory.push({
      fromUser: fromUser ? new mongoose.Types.ObjectId(fromUser) : null,
      toUser: new mongoose.Types.ObjectId(toUserId),
      assignedBy: new mongoose.Types.ObjectId(req.userId!),
      action: "forwarded",
      note: typeof note === "string" ? note.trim() : "Case forwarded",
      timestamp: now,
    });

    record.timeline.push({
      event: `Case forwarded to ${targetUser.name}${note ? `: "${note}"` : ""}`,
      by: req.user?.name ?? "Unknown",
      when: now,
    });

    await record.save();

    const populatedRecord = await Case.findById(record._id)
      .populate("assignedTo", "name email title")
      .populate("assignedBy", "name email title")
      .populate("createdBy", "name email")
      .populate("parties.clientId", "name email phone")
      .populate("assignmentHistory.fromUser", "name email")
      .populate("assignmentHistory.toUser", "name email")
      .populate("assignmentHistory.assignedBy", "name email")
      .lean();

    const io = req.app.get("io");
    if (io) {
      io.emit("case:updated", { caseId: record._id.toString() });
    }

    // Notify the forwarded user
    if (String(toUserId) !== String(req.userId)) {
      await NotificationService.createNotification(
        {
          userId: new mongoose.Types.ObjectId(toUserId),
          type: "CASE_FORWARDED",
          title: "Case Forwarded to You",
          message: `${req.user?.name ?? "A colleague"} forwarded case "${record.title}" to you${note ? `: ${note}` : ""}`,
          relatedId: record._id,
          relatedModel: "Case",
          actorId: new mongoose.Types.ObjectId(req.userId!),
          metadata: {
            caseId: record._id.toString(),
            caseTitle: record.title,
            note: note || "",
          },
        },
        io
      );
    }

    await recordCaseAuditAndAdminNotification(req, {
      caseRecord: record,
      action: "update",
      mutationType: "forwarded",
      details: `Case forwarded to ${targetUser.name}`,
      humanMessage: `${req.user?.name || "An employee"} forwarded case "${record.number} — ${record.title}" to ${targetUser.name}${note ? ` (Note: ${note})` : ""}`,
      newValues: { assignedTo: toUserId },
      io,
    });

    res.json({ message: "Case forwarded successfully", case: populatedRecord });
  } catch (err: any) {
    console.error("[cases] Forward error:", err);
    res.status(500).json({ message: err?.message || "Internal server error" });
  }
});

// ---------------------------------------------------------------------------
// POST /api/cases/:id/reassign — reassign case (admin or authorized)
// ---------------------------------------------------------------------------
router.post("/:id/reassign", requireResourceAccess("case"), async (req: Request, res: Response) => {
  try {
    if (req.user?.role !== "admin" && !req.user?.permissions?.cases) {
      res.status(403).json({ message: "Only administrators can reassign cases" });
      return;
    }

    const { toUserId, note } = req.body;
    if (!toUserId || !mongoose.Types.ObjectId.isValid(toUserId)) {
      res.status(400).json({ message: "Valid target user ID (toUserId) is required" });
      return;
    }

    const targetUser = await User.findById(toUserId).select("name email").lean();
    if (!targetUser) {
      res.status(404).json({ message: "Target user not found" });
      return;
    }

    const record = await Case.findById(req.params["id"]);
    if (!record) {
      res.status(404).json({ message: "Case not found" });
      return;
    }

    const fromUser = record.assignedTo;
    const now = new Date();

    record.assignedTo = new mongoose.Types.ObjectId(toUserId);
    record.assignedBy = new mongoose.Types.ObjectId(req.userId!);
    record.assignedAt = now;

    record.assignmentHistory.push({
      fromUser: fromUser ? new mongoose.Types.ObjectId(fromUser) : null,
      toUser: new mongoose.Types.ObjectId(toUserId),
      assignedBy: new mongoose.Types.ObjectId(req.userId!),
      action: "reassigned",
      note: typeof note === "string" ? note.trim() : "Case reassigned",
      timestamp: now,
    });

    record.timeline.push({
      event: `Case reassigned to ${targetUser.name}${note ? `: "${note}"` : ""}`,
      by: req.user?.name ?? "Unknown",
      when: now,
    });

    await record.save();

    const populatedRecord = await Case.findById(record._id)
      .populate("assignedTo", "name email title")
      .populate("assignedBy", "name email title")
      .populate("createdBy", "name email")
      .populate("parties.clientId", "name email phone")
      .populate("assignmentHistory.fromUser", "name email")
      .populate("assignmentHistory.toUser", "name email")
      .populate("assignmentHistory.assignedBy", "name email")
      .lean();

    const io = req.app.get("io");
    if (io) {
      io.emit("case:updated", { caseId: record._id.toString() });
    }

    // Notify the reassigned user
    if (String(toUserId) !== String(req.userId)) {
      await NotificationService.createNotification(
        {
          userId: new mongoose.Types.ObjectId(toUserId),
          type: "CASE_REASSIGNED",
          title: "Case Reassigned to You",
          message: `${req.user?.name ?? "Administrator"} reassigned case "${record.title}" to you${note ? `: ${note}` : ""}`,
          relatedId: record._id,
          relatedModel: "Case",
          actorId: new mongoose.Types.ObjectId(req.userId!),
          metadata: {
            caseId: record._id.toString(),
            caseTitle: record.title,
            note: note || "",
          },
        },
        io
      );
    }

    await recordCaseAuditAndAdminNotification(req, {
      caseRecord: record,
      action: "update",
      mutationType: "reassigned",
      details: `Case reassigned to ${targetUser.name}`,
      humanMessage: `${req.user?.name || "An employee"} reassigned case "${record.number} — ${record.title}" to ${targetUser.name}${note ? ` (Note: ${note})` : ""}`,
      newValues: { assignedTo: toUserId },
      io,
    });

    res.json({ message: "Case reassigned successfully", case: populatedRecord });
  } catch (err: any) {
    console.error("[cases] Reassign error:", err);
    res.status(500).json({ message: err?.message || "Internal server error" });
  }
});

// ---------------------------------------------------------------------------
// POST /api/cases/:id/parties — add a party (with authorization)
// ---------------------------------------------------------------------------

router.post("/:id/parties", requireResourceAccess("case"), async (req: Request, res: Response) => {
  try {
    const { name, role, type, clientId } = req.body;

    if (!name || !String(name).trim() || !role || !String(role).trim()) {
      res.status(400).json({ message: "Party name and role are required" });
      return;
    }

    let linkedClientId: mongoose.Types.ObjectId | undefined;
    if (clientId) {
      if (!mongoose.Types.ObjectId.isValid(clientId)) {
        res.status(400).json({ message: `Invalid client ID format: ${clientId}` });
        return;
      }
      const realClient = await Client.findById(clientId).select("_id name").lean();
      if (!realClient) {
        res.status(400).json({ message: `Client not found with ID: ${clientId}` });
        return;
      }
      linkedClientId = realClient._id as mongoose.Types.ObjectId;
    }

    const record = await Case.findById(req.params["id"]);
    if (!record) {
      res.status(404).json({ message: "Case not found" });
      return;
    }

    const partyType = ["client", "sub_client", "opposing_party", "counsel", "other"].includes(type) ? type : "client";
    const cleanName = String(name).trim();
    const cleanRole = String(role).trim();

    record.parties.push({
      name: cleanName,
      role: cleanRole,
      type: partyType,
      ...(linkedClientId ? { clientId: linkedClientId } : {}),
    });
    record.timeline.push({
      event: `Added party: ${cleanName} (${cleanRole})`,
      by: req.user?.name ?? "Unknown",
      when: new Date(),
    });

    await record.save();

    // Reconcile document client linkage if a client party was added
    if (linkedClientId && (partyType === "client" || partyType === "sub_client")) {
      await DocumentModel.updateMany(
        { caseId: record._id, $or: [{ clientId: { $exists: false } }, { clientId: null }] },
        { clientId: linkedClientId }
      );
    }

    await AuditLog.logWithActivity(
      {
        userId: new mongoose.Types.ObjectId(req.userId!),
        userName: req.user?.name ?? "Unknown",
        action: "update",
        resource: "case",
        resourceId: record._id.toString(),
        resourceName: record.title,
        details: `Added party: ${cleanName} (${cleanRole})`,
        ip: req.ip,
        userAgent: req.headers["user-agent"],
      },
      req.app.get("io")
    );

    res.json({ case: record });
  } catch (err) {
    console.error("[cases] Add party error:", err);
    res.status(500).json({ message: "Internal server error" });
  }
});

// ---------------------------------------------------------------------------
// DELETE /api/cases/:id/parties/:partyId — remove a party from case
// ---------------------------------------------------------------------------

router.delete("/:id/parties/:partyId", requireResourceAccess("case"), async (req: Request, res: Response) => {
  try {
    const { id, partyId } = req.params;
    const record = await Case.findById(id);
    if (!record) {
      res.status(404).json({ message: "Case not found" });
      return;
    }

    const partyIndex = record.parties.findIndex((p: any) =>
      p._id?.toString() === partyId || String(p.id) === partyId
    );

    if (partyIndex === -1) {
      res.status(404).json({ message: "Party not found in case" });
      return;
    }

    const removedParty = record.parties[partyIndex];
    record.parties.splice(partyIndex, 1);

    record.timeline.push({
      event: `Removed party: ${removedParty.name} (${removedParty.role})`,
      by: req.user?.name ?? "Unknown",
      when: new Date(),
    });

    await record.save();

    // If removed party was a client, resync document clientId to the new primary client if any
    if (removedParty.clientId) {
      const remainingClientParty = record.parties.find(
        (p: any) => (p.type === "client" || p.type === "sub_client") && p.clientId
      );
      const newClientId = remainingClientParty ? remainingClientParty.clientId : null;
      await DocumentModel.updateMany({ caseId: record._id }, { clientId: newClientId });
    }

    await AuditLog.logWithActivity(
      {
        userId: new mongoose.Types.ObjectId(req.userId!),
        userName: req.user?.name ?? "Unknown",
        action: "update",
        resource: "case",
        resourceId: record._id.toString(),
        resourceName: record.title,
        details: `Removed party: ${removedParty.name} (${removedParty.role})`,
        ip: req.ip,
        userAgent: req.headers["user-agent"],
      },
      req.app.get("io")
    );

    res.json({ case: record, message: "Party removed successfully" });
  } catch (err) {
    console.error("[cases] Remove party error:", err);
    res.status(500).json({ message: "Internal server error" });
  }
});

// ---------------------------------------------------------------------------
// POST /api/cases/:id/notes — add a note (with authorization)
// ---------------------------------------------------------------------------

router.post("/:id/notes", requireResourceAccess("case"), async (req: Request, res: Response) => {
  try {
    const { text } = req.body;
    if (!text || !text.trim()) {
      res.status(400).json({ message: "Note text is required" });
      return;
    }

    const record = await Case.findById(req.params["id"]);
    if (!record) {
      res.status(404).json({ message: "Case not found" });
      return;
    }

    record.notes.push({
      text: text.trim(),
      author: req.user?.name ?? "Unknown",
      authorId: req.userId as any,
      createdAt: new Date(),
    });

    await record.save();

    await AuditLog.logWithActivity(
      {
        userId: new mongoose.Types.ObjectId(req.userId!),
        userName: req.user?.name ?? "Unknown",
        action: "update",
        resource: "case",
        resourceId: record._id.toString(),
        resourceName: record.title,
        details: "Added note",
        ip: req.ip,
        userAgent: req.headers["user-agent"],
      },
      req.app.get("io")
    );

    res.json({ case: record });
  } catch (err) {
    console.error("[cases] Add note error:", err);
    res.status(500).json({ message: "Internal server error" });
  }
});

// ---------------------------------------------------------------------------
// POST /api/cases/:id/request-access — request access to a case
// ---------------------------------------------------------------------------

router.post("/:id/request-access", async (req: Request, res: Response) => {
  try {
    const { reason } = req.body;
    const caseRecord = await Case.findById(req.params["id"]);
    if (!caseRecord) {
      res.status(404).json({ message: "Case not found" });
      return;
    }

    if (!caseRecord.accessRequests) {
      caseRecord.accessRequests = [];
    }

    const existingReq = caseRecord.accessRequests.find(
      (ar) => ar.userId?.toString() === req.userId && ar.status === "pending"
    );
    if (existingReq) {
      res.json({
        message: "Access request is already pending review",
        case: {
          _id: caseRecord._id,
          number: caseRecord.number,
          title: caseRecord.title,
          status: caseRecord.status,
          accessRequests: [{ status: existingReq.status, reason: existingReq.reason, createdAt: existingReq.createdAt }],
        },
      });
      return;
    }

    caseRecord.accessRequests.push({
      userId: new mongoose.Types.ObjectId(req.userId!) as any,
      userName: req.user?.name ?? "Unknown",
      reason: reason ?? "",
      status: "pending",
      createdAt: new Date(),
    });

    await caseRecord.save();

    // Notify assigned counsel if not requester
    if (caseRecord.assignedTo && !caseRecord.assignedTo.equals(req.userId)) {
      await NotificationService.createNotification(
        {
          userId: caseRecord.assignedTo,
          type: "DOCUMENT_SHARED",
          title: "Case Access Request",
          message: `User "${req.user?.name ?? "Unknown"}" has requested access to case "${caseRecord.title}".`,
          relatedId: caseRecord._id,
          relatedModel: "Case",
          actorId: new mongoose.Types.ObjectId(req.userId!),
          metadata: {
            caseTitle: caseRecord.title,
            caseId: caseRecord._id.toString(),
            requesterId: req.userId,
            requesterName: req.user?.name ?? "Unknown",
            reason: reason ?? "",
          },
        },
        req.app.get("io")
      );
    }

    await AuditLog.logWithActivity(
      {
        userId: new mongoose.Types.ObjectId(req.userId!),
        userName: req.user?.name ?? "Unknown",
        action: "access_request",
        resource: "case",
        resourceId: caseRecord._id.toString(),
        resourceName: caseRecord.title,
        details: reason ? `Access request: ${reason}` : "Access requested",
        ip: req.ip,
        userAgent: req.headers["user-agent"],
      },
      req.app.get("io")
    );

    const requesterAccessRequest = caseRecord.accessRequests.find(
      (ar) => ar.userId?.toString() === req.userId && ar.status === "pending",
    );
    res.json({
      message: "Access requested successfully",
      case: {
        _id: caseRecord._id,
        number: caseRecord.number,
        title: caseRecord.title,
        status: caseRecord.status,
        accessRequests: requesterAccessRequest
          ? [{ status: requesterAccessRequest.status, reason: requesterAccessRequest.reason, createdAt: requesterAccessRequest.createdAt }]
          : [],
      },
    });
  } catch (err) {
    console.error("[cases] Access request error:", err);
    res.status(500).json({ message: "Internal server error" });
  }
});

// ---------------------------------------------------------------------------
// PATCH /api/cases/:id/access-requests/:requestId — review access request (admin only)
// ---------------------------------------------------------------------------

router.patch("/:id/access-requests/:requestId", async (req: Request, res: Response) => {
  try {
    if (req.user!.role !== "admin") {
      res.status(403).json({ message: "Only admins can review access requests" });
      return;
    }

    const { status } = req.body;
    if (status !== "approved" && status !== "rejected") {
      res.status(400).json({ message: "status must be 'approved' or 'rejected'" });
      return;
    }

    const caseRecord = await Case.findById(req.params["id"]);
    if (!caseRecord) {
      res.status(404).json({ message: "Case not found" });
      return;
    }

    const requestId = req.params["requestId"];
    const request = (caseRecord.accessRequests || []).find(
      (ar) => ar.createdAt.getTime().toString() === requestId
    );
    if (!request) {
      res.status(404).json({ message: "Access request not found" });
      return;
    }

    if (request.status !== "pending") {
      res.json({ message: `Access request already ${request.status}`, case: caseRecord, code: "ALREADY_PROCESSED" });
      return;
    }

    request.status = status;
    await caseRecord.save();

    // Notify requester
    if (request.userId && !request.userId.equals(req.userId)) {
      const notificationTitle = status === "approved" ? "Case Access Granted" : "Case Access Request Rejected";
      const notificationMessage = status === "approved"
        ? `Your request to access case "${caseRecord.title}" has been approved.`
        : `Your request to access case "${caseRecord.title}" has been rejected.`;

      await NotificationService.createNotification(
        {
          userId: request.userId,
          type: "DOCUMENT_SHARED",
          title: notificationTitle,
          message: notificationMessage,
          relatedId: caseRecord._id,
          relatedModel: "Case",
          actorId: new mongoose.Types.ObjectId(req.userId!),
          metadata: {
            caseTitle: caseRecord.title,
            caseId: caseRecord._id.toString(),
            decision: status,
          },
        },
        req.app.get("io")
      );
    }

    await AuditLog.logWithActivity(
      {
        userId: new mongoose.Types.ObjectId(req.userId!),
        userName: req.user?.name ?? "Unknown",
        action: status === "approved" ? "approve" : "reject",
        resource: "case",
        resourceId: caseRecord._id.toString(),
        resourceName: caseRecord.title,
        details: `Case access request ${status}`,
        ip: req.ip,
        userAgent: req.headers["user-agent"],
      },
      req.app.get("io")
    );

    res.json({ message: `Access request ${status}`, case: caseRecord });
  } catch (err) {
    console.error("[cases] Review access request error:", err);
    res.status(500).json({ message: "Internal server error" });
  }
});

export default router;