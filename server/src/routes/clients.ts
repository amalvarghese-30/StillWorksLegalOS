import { Router, type Request, type Response } from "express";
import { Types } from "mongoose";
import { Client } from "../models/Client.js";
import { Case } from "../models/Case.js";
import { Task } from "../models/Task.js";
import { Reminder } from "../models/Reminder.js";
import { CalendarEvent } from "../models/CalendarEvent.js";
import { HearingRecord } from "../models/HearingRecord.js";
import { DocumentModel } from "../models/Document.js";
import { AuditLog } from "../models/AuditLog.js";
import { StorageService } from "../services/storage.js";
import { requireAuth } from "../middleware/auth.js";
import {
  canAccessClient,
  canAccessCase,
  canAccessDocument,
  requireResourceAccess,
  getAccessibleClientIds,
} from "../middleware/authorization.js";

function sanitizeInputText(str: unknown, maxLen: number): string {
  if (typeof str !== "string") return "";
  return str.slice(0, maxLen);
}

const router = Router();

// All routes require authentication
router.use(requireAuth);

// ---------------------------------------------------------------------------
// GET /api/clients — list with search, filter, pagination
// Filters to user's accessible clients
// ---------------------------------------------------------------------------

router.get("/", async (req: Request, res: Response) => {
  try {
    const {
      search,
      tag,
      type,
      kyc,
      page = "1",
      limit = "24",
    } = req.query as Record<string, string>;

    const filter: Record<string, unknown> = {};

    // Non-admins without clients permission only see their clients
    if (req.user!.role !== "admin" && !req.user?.permissions?.clients) {
      const accessibleClientIds = await getAccessibleClientIds(req.userId!, req.user!.role);
      if (accessibleClientIds.length === 0) {
        res.json({
          clients: [],
          total: 0,
          page: 1,
          totalPages: 1,
        });
        return;
      }
      filter["_id"] = { $in: accessibleClientIds };
    }

    if (tag && tag !== "All") {
      filter["tag"] = tag;
    } else if (req.query["includeArchived"] !== "true") {
      filter["tag"] = { $ne: "Archived" };
    }
    if (type && type !== "All") filter["type"] = type;
    if (kyc && kyc !== "All") filter["kyc"] = kyc;

    // Universal search: normalized phone matching + text/regex search respecting active/archived filter
    if (search && search.trim()) {
      const trimmed = search.trim();
      const digitsOnly = trimmed.replace(/\D/g, "");
      const isPhoneLike = /^[\d\s+\-()]{4,}$/.test(trimmed) && digitsOnly.length >= 4;

      if (isPhoneLike) {
        let localDigits = digitsOnly;
        if (localDigits.length > 10 && localDigits.startsWith("91")) {
          localDigits = localDigits.slice(2);
        } else if (localDigits.length === 11 && localDigits.startsWith("0")) {
          localDigits = localDigits.slice(1);
        }
        const flexPhoneRegex = new RegExp(localDigits.split("").join("[\\s\\-]*"), "i");
        filter["$or"] = [
          { phone: flexPhoneRegex },
          { "extraContacts.phone": flexPhoneRegex },
        ];
      } else {
        // Try text search first (preserving tag/archived filters)
        const textResults = await Client.find(
          { ...filter, $text: { $search: trimmed } },
          { score: { $meta: "textScore" } },
        )
          .sort({ score: { $meta: "textScore" } })
          .limit(50)
          .lean();

        if (textResults.length > 0) {
          if (req.user!.role !== "admin" && !req.user?.permissions?.clients) {
            const accessibleIds = await getAccessibleClientIds(req.userId!, req.user!.role);
            const filtered = textResults.filter((c) => accessibleIds.includes(c._id.toString()));
            res.json({
              clients: filtered,
              total: filtered.length,
              page: 1,
              totalPages: 1,
            });
          } else {
            res.json({
              clients: textResults,
              total: textResults.length,
              page: 1,
              totalPages: 1,
            });
          }
          return;
        }

        // Fallback to regex on indexed fields
        const collapsed = trimmed.replace(/\s+/g, " ");
        const regex = new RegExp(collapsed.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/\s+/g, "\\s+"), "i");
        filter["$or"] = [
          { name: regex },
          { phone: regex },
          { "extraContacts.phone": regex },
          { pan: regex },
          { aadhar: regex },
          { email: regex },
        ];
      }
    }

    const pageNum = Math.max(1, parseInt(page, 10) || 1);
    const limitNum = Math.min(100, Math.max(1, parseInt(limit, 10) || 24));
    const skip = (pageNum - 1) * limitNum;

    const [clients, total] = await Promise.all([
      Client.find(filter)
        .populate("assignedTo", "name email title initials")
        .sort({ updatedAt: -1 })
        .skip(skip)
        .limit(limitNum)
        .lean(),
      Client.countDocuments(filter),
    ]);

    res.json({
      clients,
      total,
      page: pageNum,
      totalPages: Math.ceil(total / limitNum),
    });
  } catch (err) {
    console.error("[clients] List error:", err);
    res.status(500).json({ message: "Internal server error" });
  }
});

// ---------------------------------------------------------------------------
// GET /api/clients/:id (with authorization)
// ---------------------------------------------------------------------------

router.get("/:id", requireResourceAccess("client"), async (req: Request, res: Response) => {
  try {
    const client = await Client.findById(req.params["id"]).populate("assignedTo", "name email title initials");
    if (!client) {
      res.status(404).json({ message: "Client not found" });
      return;
    }
    res.json({ client });
  } catch (err) {
    console.error("[clients] Get error:", err);
    res.status(500).json({ message: "Internal server error" });
  }
});

// ---------------------------------------------------------------------------
// GET /api/clients/:clientId/cases — list authorized cases for a client
// ---------------------------------------------------------------------------

router.get("/:clientId/cases", requireResourceAccess("client", "clientId"), async (req: Request, res: Response) => {
  try {
    const clientId = req.params["clientId"];
    if (!clientId || typeof clientId !== "string" || !Types.ObjectId.isValid(clientId)) {
      res.status(400).json({ message: "Invalid client ID format" });
      return;
    }

    const clientObjId = new Types.ObjectId(clientId);
    const client = await Client.findById(clientObjId).select("_id name").lean();
    if (!client) {
      res.status(404).json({ message: "Client not found" });
      return;
    }

    // Match cases where client is listed in parties by clientId or exact name
    const partyQueries: Record<string, unknown>[] = [
      { "parties.clientId": clientObjId },
    ];
    if (client.name) {
      partyQueries.push({ "parties.name": client.name, "parties.type": "client" });
    }

    const { includeArchived, status } = req.query as Record<string, string>;
    const caseFilter: Record<string, unknown> = {
      $or: partyQueries,
      isDeleted: { $ne: true },
    };
    if (includeArchived !== "true" && includeArchived !== "1" && status !== "Archived") {
      caseFilter["status"] = { $ne: "Archived" };
    }
    if (status && status !== "All") {
      caseFilter["status"] = status;
    }

    const cases = await Case.find(caseFilter)
      .populate("assignedTo", "name email title")
      .populate("parties.clientId", "name email phone")
      .sort({ updatedAt: -1 })
      .lean();

    // Enforce case-level authorization (non-admins only see cases they have permission to access)
    const authorizedCases: any[] = [];
    for (const c of cases) {
      const allowed = await canAccessCase(req.userId!, req.user!.role, c._id.toString(), req.user?.permissions);
      if (allowed) {
        authorizedCases.push({
          _id: c._id.toString(),
          id: c._id.toString(),
          number: c.number,
          courtCaseId: c.courtCaseId ?? "",
          title: c.title,
          practice: c.practice,
          court: c.court ?? "",
          status: c.status,
          priority: c.priority,
          assignedTo: c.assignedTo ? {
            _id: (c.assignedTo as any)._id?.toString(),
            name: (c.assignedTo as any).name,
            email: (c.assignedTo as any).email,
          } : null,
          nextHearing: c.nextHearing ?? null,
          parties: (c.parties || []).map((p: any) => ({
            name: p.name,
            role: p.role,
            type: p.type,
            clientId: p.clientId ? (p.clientId._id?.toString() || p.clientId.toString()) : undefined,
          })),
          createdAt: c.createdAt,
          updatedAt: c.updatedAt,
        });
      }
    }

    res.json({ cases: authorizedCases });
  } catch (err) {
    console.error("[clients] Get client cases error:", err);
    res.status(500).json({ message: "Internal server error" });
  }
});

// ---------------------------------------------------------------------------
// GET /api/clients/:clientId/documents — list authorized documents for a client
// ---------------------------------------------------------------------------

router.get("/:clientId/documents", requireResourceAccess("client", "clientId"), async (req: Request, res: Response) => {
  try {
    const clientId = req.params["clientId"];
    if (!clientId || typeof clientId !== "string" || !Types.ObjectId.isValid(clientId)) {
      res.status(400).json({ message: "Invalid client ID format" });
      return;
    }

    const clientObjId = new Types.ObjectId(clientId);
    const client = await Client.findById(clientObjId).select("_id name").lean();
    if (!client) {
      res.status(404).json({ message: "Client not found" });
      return;
    }

    // Find all active cases associated with this client
    const linkedCases = await Case.find({
      $or: [
        { "parties.clientId": clientObjId },
        ...(client.name ? [{ "parties.name": client.name, "parties.type": "client" }] : []),
      ],
      status: { $ne: "Archived" },
    })
      .select("_id")
      .lean();

    const caseIds = linkedCases.map((c) => c._id);

    // Find candidate documents linked directly to this client OR to client's cases OR to tasks under this client/cases
    const linkedTasks = await Task.find({
      $or: [
        { clientId: clientObjId },
        ...(caseIds.length > 0 ? [{ caseId: { $in: caseIds } }] : []),
      ],
    }).select("_id").lean();
    const taskIds = linkedTasks.map((t) => t._id);

    const candidateDocs = await DocumentModel.find({
      $or: [
        { clientId: clientObjId },
        ...(caseIds.length > 0 ? [{ caseId: { $in: caseIds } }] : []),
        ...(taskIds.length > 0 ? [{ taskId: { $in: taskIds } }] : []),
      ],
    })
      .populate("caseId", "title number")
      .populate("taskId", "title")
      .populate("uploadedBy", "name")
      .sort({ createdAt: -1 })
      .lean();

    // Enforce strict BOLA authorization via canAccessDocument:
    // Only documents the user is authorized to access (uploader, case member, or approved grant)
    // are returned. Storage paths (nasPath, physical disk paths) are strictly omitted.
    const authorizedDocs: any[] = [];
    for (const d of candidateDocs) {
      const allowed = await canAccessDocument(req.userId!, req.user!.role, d._id.toString(), req.user?.permissions);
      if (allowed) {
        authorizedDocs.push({
          _id: d._id.toString(),
          id: d._id.toString(),
          name: d.name,
          originalName: d.originalName,
          kind: d.kind,
          mimeType: d.mimeType,
          size: d.size,
          sizeFormatted: d.sizeFormatted,
          version: d.version,
          state: d.state,
          caseId: d.caseId ? {
            _id: (d.caseId as any)._id?.toString(),
            number: (d.caseId as any).number,
            title: (d.caseId as any).title,
          } : null,
          taskId: d.taskId ? {
            _id: (d.taskId as any)._id?.toString() || d.taskId.toString(),
            title: (d.taskId as any).title,
          } : null,
          uploadedBy: d.uploadedBy ? {
            _id: (d.uploadedBy as any)._id?.toString(),
            name: (d.uploadedBy as any).name,
          } : null,
          createdAt: d.createdAt,
          updatedAt: d.updatedAt,
        });
      }
    }

    res.json({ documents: authorizedDocs });
  } catch (err) {
    console.error("[clients] Get client documents error:", err);
    res.status(500).json({ message: "Internal server error" });
  }
});

// ---------------------------------------------------------------------------
// POST /api/clients — create (5-step wizard: step 1 always, rest optional)
// ---------------------------------------------------------------------------

function normalizeIndianPhoneDigits(raw: string): string {
  let clean = raw.trim().replace(/\D/g, "");
  if (clean.length === 12 && clean.startsWith("91")) {
    clean = clean.slice(2);
  } else if (clean.length === 11 && clean.startsWith("0")) {
    clean = clean.slice(1);
  }
  return clean;
}

function validateAndSanitizeExtraContacts(
  raw: unknown,
): { valid: true; contacts: Array<{ name: string; phone: string }> } | { valid: false; field: string; message: string } {
  if (raw === undefined || raw === null) {
    return { valid: true, contacts: [] };
  }
  if (!Array.isArray(raw)) {
    return { valid: false, field: "extraContacts", message: "extraContacts must be an array" };
  }
  if (raw.length > 20) {
    return { valid: false, field: "extraContacts", message: "Maximum 20 extra contacts allowed" };
  }

  const contacts: Array<{ name: string; phone: string }> = [];
  for (let i = 0; i < raw.length; i++) {
    const entry = raw[i] as Record<string, unknown> | null;
    if (!entry || typeof entry !== "object") {
      return { valid: false, field: `extraContacts[${i}]`, message: "Invalid extra contact entry" };
    }
    const cleanName = sanitizeInputText(entry["name"], 100);
    const rawPhone = typeof entry["phone"] === "string" ? entry["phone"].trim() : "";
    if (!cleanName && !rawPhone) continue;
    if (!cleanName) {
      return { valid: false, field: `extraContacts[${i}].name`, message: "Contact name is required for extra phone number" };
    }
    if (!rawPhone) {
      return { valid: false, field: `extraContacts[${i}].phone`, message: "Phone number is required for extra contact" };
    }
    const cleanPhone = normalizeIndianPhoneDigits(rawPhone);
    if (cleanPhone.length !== 10) {
      return { valid: false, field: `extraContacts[${i}].phone`, message: "Extra phone number must be 10 digits" };
    }
    contacts.push({ name: cleanName, phone: cleanPhone });
  }
  return { valid: true, contacts };
}

router.post("/", async (req: Request, res: Response) => {
  try {
    const {
      type = "Individual",
      tag = "Active",
      extraContacts,
      name,
      phone,
      email,
      address,
      aadhar,
      pan,
      notes,
      assignedTo,
      promisedCompletionDate,
      propertyDetails,
      subClients,
    } = req.body;

    if (!name || !name.trim()) {
      res.status(400).json({ field: "name", message: "Client name is required" });
      return;
    }

    if (phone && phone.trim()) {
      let cleanPhone = phone.trim().replace(/\D/g, "");
      if (cleanPhone.length === 12 && cleanPhone.startsWith("91")) {
        cleanPhone = cleanPhone.slice(2);
      } else if (cleanPhone.length === 11 && cleanPhone.startsWith("0")) {
        cleanPhone = cleanPhone.slice(1);
      }
      if (cleanPhone.length !== 10) {
        res.status(400).json({ field: "phone", message: "Phone number must be a valid 10-digit number" });
        return;
      }
    }

    if (email && email.trim()) {
      const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
      if (!emailRegex.test(email.trim())) {
        res.status(400).json({ field: "email", message: "Invalid email address format" });
        return;
      }
    }

    if (aadhar && aadhar.trim()) {
      const cleanAadhar = aadhar.trim().replace(/\D/g, "");
      if (cleanAadhar.length !== 12) {
        res.status(400).json({ field: "aadhar", message: "Aadhaar must be exactly 12 digits" });
        return;
      }
    }

    if (pan && pan.trim()) {
      const panRegex = /^[A-Z]{5}[0-9]{4}[A-Z]{1}$/i;
      if (!panRegex.test(pan.trim())) {
        res.status(400).json({ field: "pan", message: "Invalid PAN format (e.g. ABCDE1234F)" });
        return;
      }
    }

    if (subClients !== undefined) {
      if (!Array.isArray(subClients)) {
        res.status(400).json({ field: "subClients", message: "subClients must be an array" });
        return;
      }
      for (let i = 0; i < subClients.length; i++) {
        const sc = subClients[i];
        if (!sc || typeof sc !== "object" || !sc.name || !String(sc.name).trim()) {
          res.status(400).json({ field: `subClients[${i}].name`, message: "Sub-client name is required" });
          return;
        }
        if (sc.phone && String(sc.phone).trim()) {
          let clean = String(sc.phone).trim().replace(/\D/g, "");
          if (clean.length === 12 && clean.startsWith("91")) {
            clean = clean.slice(2);
          } else if (clean.length === 11 && clean.startsWith("0")) {
            clean = clean.slice(1);
          }
          if (clean.length !== 10) {
            res.status(400).json({ field: `subClients[${i}].phone`, message: "Sub-client phone must be 10 digits" });
            return;
          }
        }
        if (sc.email && String(sc.email).trim()) {
          const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
          if (!emailRegex.test(String(sc.email).trim())) {
            res.status(400).json({ field: `subClients[${i}].email`, message: "Sub-client email format is invalid" });
            return;
          }
        }
      }
    }

    const hasPropertyData =
      propertyDetails &&
      typeof propertyDetails === "object" &&
      Object.values(propertyDetails).some((v) => v !== undefined && v !== null && String(v).trim() !== "");

    let cleanPropertyDetails: Record<string, string> | undefined = undefined;
    if (hasPropertyData) {
      cleanPropertyDetails = {
        address: propertyDetails.address ? sanitizeInputText(String(propertyDetails.address), 1000) : "",
        surveyNo: propertyDetails.surveyNo ? sanitizeInputText(String(propertyDetails.surveyNo), 200) : "",
        chsName: propertyDetails.chsName ? sanitizeInputText(String(propertyDetails.chsName), 300) : "",
        sector: propertyDetails.sector ? sanitizeInputText(String(propertyDetails.sector), 200) : "",
        plot: propertyDetails.plot ? sanitizeInputText(String(propertyDetails.plot), 200) : "",
        area: propertyDetails.area ? sanitizeInputText(String(propertyDetails.area), 200) : "",
      };
    }

    const extraContactsCheck = validateAndSanitizeExtraContacts(extraContacts);
    if (!extraContactsCheck.valid) {
      res.status(400).json({ field: extraContactsCheck.field, message: extraContactsCheck.message });
      return;
    }

    let parsedPromisedDate: Date | null = null;
    if (promisedCompletionDate !== undefined && promisedCompletionDate !== null && promisedCompletionDate !== "") {
      parsedPromisedDate = new Date(promisedCompletionDate);
      if (isNaN(parsedPromisedDate.getTime())) {
        res.status(400).json({ field: "promisedCompletionDate", message: "Invalid date format for promised completion date" });
        return;
      }
    }

    // Safely filter assignedTo array to valid ObjectIds
    const safeAssignedTo = (Array.isArray(assignedTo) ? assignedTo : assignedTo ? [assignedTo] : [])
      .map((id: any) => (id?._id || id)?.toString().trim())
      .filter((id: string) => Boolean(id) && Types.ObjectId.isValid(id))
      .map((id: string) => new Types.ObjectId(id));

    // Identity auto-verification: if Aadhar + PAN provided, mark Verified
    const kyc = aadhar && pan ? "Verified" : "Pending";

    const client = await Client.create({
      type,
      tag,
      name: name.trim(),
      phone: phone ? phone.trim() : "",
      extraContacts: extraContactsCheck.contacts,
      email: email ? email.trim() : "",
      address: address ? address.trim() : "",
      aadhar: aadhar ? aadhar.trim() : "",
      pan: pan ? pan.trim().toUpperCase() : "",
      kyc,
      notes: notes ?? "",
      assignedTo: safeAssignedTo,
      promisedCompletionDate: parsedPromisedDate,
      propertyDetails: cleanPropertyDetails,
      subClients: subClients ?? [],
      createdBy: req.userId,
      updatedBy: req.userId,
    });

    try {
      await AuditLog.create({
        userId: req.userId,
        userName: req.user?.name ?? "Unknown",
        action: "create",
        resource: "client",
        resourceId: client._id.toString(),
        resourceName: client.name,
        ip: req.ip,
        userAgent: req.headers["user-agent"],
      });
    } catch (auditErr) {
      console.error("[clients] Failed to create audit log on client creation:", auditErr);
    }

    const populatedClient = await Client.findById(client._id).populate("assignedTo", "name email title initials");

    const io = req.app.get("io");
    if (io) {
      io.emit("client:created", {
        clientId: client._id.toString(),
      });
    }

    res.status(201).json({ client: populatedClient ?? client });
  } catch (err: any) {
    console.error("[clients] Create error:", err);
    if (err.code === 11000) {
      res.status(409).json({ message: "A client with these details already exists" });
      return;
    }
    res.status(500).json({ message: "Internal server error" });
  }
});

// ---------------------------------------------------------------------------
// PATCH /api/clients/:id — partial update (with authorization)
// ---------------------------------------------------------------------------

router.patch("/:id", requireResourceAccess("client"), async (req: Request, res: Response) => {
  try {
    // Explicit whitelist — never spread req.body into DB updates.
    // _id, createdBy, createdAt, updatedAt are server-controlled.
    const ALLOWED_FIELDS = [
      "name", "type", "tag", "phone", "extraContacts", "email", "address",
      "aadhar", "pan", "notes", "assignedTo", "promisedCompletionDate",
      "kyc", "propertyDetails", "subClients",
    ] as const;

    const updates: Record<string, unknown> = {};
    for (const key of ALLOWED_FIELDS) {
      if (req.body[key] !== undefined) updates[key] = req.body[key];
    }
    // updatedBy is always the current authenticated user — never from client input.
    updates["updatedBy"] = req.userId;

    if (updates["name"] !== undefined && (!updates["name"] || !String(updates["name"]).trim())) {
      res.status(400).json({ field: "name", message: "Client name cannot be empty" });
      return;
    }

    if (updates["phone"] && typeof updates["phone"] === "string" && updates["phone"].trim()) {
      const cleanPhone = updates["phone"].trim().replace(/\D/g, "");
      if (cleanPhone.length !== 10) {
        res.status(400).json({ field: "phone", message: "Phone number must be a valid 10-digit number" });
        return;
      }
    }

    if (updates["email"] && typeof updates["email"] === "string" && updates["email"].trim()) {
      const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
      if (!emailRegex.test(updates["email"].trim())) {
        res.status(400).json({ field: "email", message: "Invalid email address format" });
        return;
      }
    }

    if (updates["aadhar"] && typeof updates["aadhar"] === "string" && updates["aadhar"].trim()) {
      const cleanAadhar = updates["aadhar"].trim().replace(/\D/g, "");
      if (cleanAadhar.length !== 12) {
        res.status(400).json({ field: "aadhar", message: "Aadhaar must be exactly 12 digits" });
        return;
      }
    }

    if (updates["pan"] && typeof updates["pan"] === "string" && updates["pan"].trim()) {
      const panRegex = /^[A-Z]{5}[0-9]{4}[A-Z]{1}$/i;
      if (!panRegex.test(updates["pan"].trim())) {
        res.status(400).json({ field: "pan", message: "Invalid PAN format (e.g. ABCDE1234F)" });
        return;
      }
    }

    if (updates["extraContacts"] !== undefined) {
      const extraContactsCheck = validateAndSanitizeExtraContacts(updates["extraContacts"]);
      if (!extraContactsCheck.valid) {
        res.status(400).json({ field: extraContactsCheck.field, message: extraContactsCheck.message });
        return;
      }
      updates["extraContacts"] = extraContactsCheck.contacts;
    }

    if (updates["subClients"] !== undefined) {
      const scList = updates["subClients"];
      if (!Array.isArray(scList)) {
        res.status(400).json({ field: "subClients", message: "subClients must be an array" });
        return;
      }
      for (let i = 0; i < scList.length; i++) {
        const sc = scList[i];
        if (!sc || typeof sc !== "object" || !sc.name || !String(sc.name).trim()) {
          res.status(400).json({ field: `subClients[${i}].name`, message: "Sub-client name is required" });
          return;
        }
        if (sc.phone && String(sc.phone).trim()) {
          const clean = String(sc.phone).trim().replace(/\D/g, "");
          if (clean.length !== 10) {
            res.status(400).json({ field: `subClients[${i}].phone`, message: "Sub-client phone must be 10 digits" });
            return;
          }
        }
        if (sc.email && String(sc.email).trim()) {
          const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
          if (!emailRegex.test(String(sc.email).trim())) {
            res.status(400).json({ field: `subClients[${i}].email`, message: "Sub-client email format is invalid" });
            return;
          }
        }
      }
    }

    if (updates["propertyDetails"] !== undefined) {
      const p = updates["propertyDetails"] as Record<string, unknown> | null;
      const hasProp =
        p &&
        typeof p === "object" &&
        Object.values(p).some((v) => v !== undefined && v !== null && String(v).trim() !== "");
      updates["propertyDetails"] = hasProp ? p : undefined;
    }

    if (updates["promisedCompletionDate"] !== undefined) {
      if (updates["promisedCompletionDate"] === null || updates["promisedCompletionDate"] === "") {
        updates["promisedCompletionDate"] = null;
      } else {
        const d = new Date(updates["promisedCompletionDate"] as string);
        if (isNaN(d.getTime())) {
          res.status(400).json({ field: "promisedCompletionDate", message: "Invalid date format for promised completion date" });
          return;
        }
        updates["promisedCompletionDate"] = d;
      }
    }

    // Re-evaluate KYC if Aadhar/PAN change
    const existing = await Client.findById(req.params["id"]);
    if (!existing) {
      res.status(404).json({ message: "Client not found" });
      return;
    }

    const aadhar = (updates["aadhar"] ?? existing.aadhar) as string;
    const pan = (updates["pan"] ?? existing.pan) as string;
    if (updates["kyc"] === undefined) {
      updates["kyc"] = aadhar && pan ? "Verified" : existing.kyc;
    }

    const client = await Client.findByIdAndUpdate(req.params["id"], updates, {
      new: true,
      runValidators: true,
    }).populate("assignedTo", "name email title initials");

    if (!client) {
      res.status(404).json({ message: "Client not found" });
      return;
    }

    await AuditLog.create({
      userId: req.userId,
      userName: req.user?.name ?? "Unknown",
      action: "update",
      resource: "client",
      resourceId: client._id.toString(),
      resourceName: client.name,
      ip: req.ip,
      userAgent: req.headers["user-agent"],
    });

    const io = req.app.get("io");
    if (io) {
      io.emit("client:updated", {
        clientId: client._id.toString(),
      });
    }

    res.json({ client });
  } catch (err) {
    console.error("[clients] Update error:", err);
    res.status(500).json({ message: "Internal server error" });
  }
});

// ---------------------------------------------------------------------------
// POST /api/clients/import-excel — batch update clients from validated Excel import
// ---------------------------------------------------------------------------

router.post("/import-excel", async (req: Request, res: Response) => {
  try {
    if (req.user!.role !== "admin" && !req.user?.permissions?.clients) {
      res.status(403).json({ message: "You do not have permission to import clients" });
      return;
    }

    const { rows } = req.body as { rows?: Array<{ id: string; updates: Record<string, any> }> };
    if (!Array.isArray(rows) || rows.length === 0) {
      res.status(400).json({ message: "No rows provided for import" });
      return;
    }

    const ALLOWED_IMPORT_FIELDS = [
      "name", "type", "tag", "phone", "email", "address",
      "aadhar", "pan", "notes", "kyc",
    ];

    let updatedCount = 0;
    let unchangedCount = 0;
    const errors: Array<{ id: string; message: string }> = [];

    for (let i = 0; i < rows.length; i++) {
      const row = rows[i];
      if (!row || !row.id || !Types.ObjectId.isValid(row.id)) {
        errors.push({ id: row?.id || `Row ${i + 1}`, message: "Invalid client record ID" });
        continue;
      }

      const client = await Client.findById(row.id);
      if (!client) {
        errors.push({ id: row.id, message: `Client with ID ${row.id} not found` });
        continue;
      }

      const safeUpdates: Record<string, any> = {};
      let hasChanges = false;

      for (const field of ALLOWED_IMPORT_FIELDS) {
        if (row.updates && row.updates[field] !== undefined) {
          const newVal = row.updates[field];
          const currVal = (client as any)[field];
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

      if (safeUpdates["name"] !== undefined && !String(safeUpdates["name"]).trim()) {
        errors.push({ id: row.id, message: "Client name cannot be blank" });
        continue;
      }

      if (safeUpdates["phone"]) {
        const cleanPhone = String(safeUpdates["phone"]).replace(/\D/g, "");
        if (cleanPhone.length !== 10) {
          errors.push({ id: row.id, message: "Phone must be a valid 10-digit number" });
          continue;
        }
        safeUpdates["phone"] = cleanPhone;
      }

      if (safeUpdates["email"]) {
        const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
        if (!emailRegex.test(String(safeUpdates["email"]).trim())) {
          errors.push({ id: row.id, message: "Invalid email address format" });
          continue;
        }
      }

      safeUpdates["updatedBy"] = req.userId;
      Object.assign(client, safeUpdates);
      await client.save();
      updatedCount++;

      await AuditLog.create({
        userId: req.userId,
        userName: req.user?.name ?? "Unknown",
        action: "update",
        resource: "client",
        resourceId: client._id.toString(),
        resourceName: client.name,
        details: "Updated via Excel Import",
        ip: req.ip,
        userAgent: req.headers["user-agent"],
      });
    }

    const io = req.app.get("io");
    if (io && updatedCount > 0) {
      io.emit("client:updated", { count: updatedCount });
    }

    res.json({
      success: true,
      updatedCount,
      unchangedCount,
      errors,
    });
  } catch (err) {
    console.error("[clients] Excel import error:", err);
    res.status(500).json({ message: "Failed to process client Excel import" });
  }
});

// ---------------------------------------------------------------------------
// POST /api/clients/:id/visits — record law-firm visit
// ---------------------------------------------------------------------------

router.post("/:id/visits", requireResourceAccess("client"), async (req: Request, res: Response) => {
  try {
    const id = req.params["id"];
    if (!id || typeof id !== "string" || !Types.ObjectId.isValid(id)) {
      res.status(400).json({ message: "Invalid client ID format" });
      return;
    }

    const { purpose, notes, caseId, handledBy } = req.body as {
      purpose: string;
      notes?: string;
      caseId?: string;
      handledBy?: string;
    };

    if (!purpose || !purpose.trim()) {
      res.status(400).json({ message: "Visit purpose is required" });
      return;
    }

    const client = await Client.findById(id);
    if (!client) {
      res.status(404).json({ message: "Client not found" });
      return;
    }

    const newVisit = {
      visitedAt: new Date(),
      purpose: purpose.trim(),
      notes: notes ? notes.trim() : undefined,
      caseId: caseId && Types.ObjectId.isValid(caseId) ? new Types.ObjectId(caseId) : undefined,
      handledBy: handledBy && Types.ObjectId.isValid(handledBy) ? new Types.ObjectId(handledBy) : new Types.ObjectId(req.userId!),
      recordedBy: new Types.ObjectId(req.userId!),
    };

    client.visits.push(newVisit as any);
    await client.save();

    await AuditLog.create({
      userId: req.userId,
      userName: req.user?.name ?? "Unknown",
      action: "create",
      resource: "client",
      resourceId: client._id.toString(),
      resourceName: client.name,
      details: `Recorded client office visit: "${purpose.trim()}"`,
      ip: req.ip,
      userAgent: req.headers["user-agent"],
    });

    const populated = await Client.findById(id)
      .populate("visits.handledBy", "name email role")
      .populate("visits.recordedBy", "name email role")
      .lean();

    res.status(201).json({
      message: "Client visit recorded successfully",
      visits: (populated as any)?.visits || [],
    });
  } catch (err) {
    console.error("[clients] Record visit error:", err);
    res.status(500).json({ message: "Internal server error" });
  }
});

// ---------------------------------------------------------------------------
// GET /api/clients/:id/deletion-preview — preview cascade deletion impact (Admin only)
// ---------------------------------------------------------------------------

router.get("/:id/deletion-preview", async (req: Request, res: Response) => {
  try {
    if (req.user?.role !== "admin") {
      res.status(403).json({ message: "Only administrators can preview or perform client deletion" });
      return;
    }

    const id = req.params["id"];
    if (!id || typeof id !== "string" || !Types.ObjectId.isValid(id)) {
      res.status(400).json({ message: "Invalid client ID format" });
      return;
    }

    const client = await Client.findById(id).select("_id name tag type").lean();
    if (!client) {
      res.status(404).json({ message: "Client not found" });
      return;
    }

    const clientObjId = new Types.ObjectId(id);
    const linkedCaseFilter = {
      $or: [
        { "parties.clientId": clientObjId },
        { "parties.name": client.name, "parties.type": "client" },
      ],
    };
    const linkedCases = await Case.find(linkedCaseFilter).select("_id").lean();
    const caseIds = linkedCases.map((item) => item._id);
    const linkedTasks = await Task.find({
      $or: [
        { clientId: clientObjId },
        ...(caseIds.length > 0 ? [{ caseId: { $in: caseIds } }] : []),
      ],
    }).select("_id").lean();
    const taskIds = linkedTasks.map((item) => item._id);
    const linkedDocuments = await DocumentModel.find({
      $or: [
        { clientId: clientObjId },
        ...(caseIds.length > 0 ? [{ caseId: { $in: caseIds } }] : []),
        ...(taskIds.length > 0 ? [{ taskId: { $in: taskIds } }] : []),
      ],
    }).select("_id").lean();

    res.json({
      client,
      caseCount: caseIds.length,
      taskCount: taskIds.length,
      documentCount: linkedDocuments.length,
    });
  } catch (err) {
    console.error("[clients] Deletion preview error:", err);
    res.status(500).json({ message: "Internal server error" });
  }
});

// ---------------------------------------------------------------------------
// DELETE /api/clients/:id — client deletion
// Supports:
// 1) Soft-delete / Archive (default / backward compatible for legal records)
// 2) Full cascade permanent deletion (when ?permanent=true is passed by Admin)
// ---------------------------------------------------------------------------

router.delete("/:id", async (req: Request, res: Response) => {
  try {
    const isPermanent = req.query["permanent"] === "true";

    // Non-admin check: Only admin can delete/archive client
    if (req.user?.role !== "admin") {
      res.status(403).json({ message: "Only administrators are authorized to archive or delete clients" });
      return;
    }

    const id = req.params["id"];
    if (!id || typeof id !== "string" || !Types.ObjectId.isValid(id)) {
      res.status(400).json({ message: "Invalid client ID format" });
      return;
    }

    const client = await Client.findById(id);
    if (!client) {
      res.status(404).json({ message: "Client not found" });
      return;
    }

    const clientObjId = new Types.ObjectId(id);

    if (isPermanent) {
      // Resolve the complete relationship graph before deleting anything. This
      // keeps the deletion preview and permanent-delete cascade aligned for
      // tasks/documents linked through a case rather than directly to clientId.
      const linkedCaseFilter = {
        $or: [
          { "parties.clientId": clientObjId },
          { "parties.name": client.name, "parties.type": "client" },
        ],
      };
      const linkedCases = await Case.find(linkedCaseFilter).select("_id").lean();
      const caseIds = linkedCases.map((item) => item._id);
      const tasks = await Task.find({
        $or: [
          { clientId: clientObjId },
          ...(caseIds.length > 0 ? [{ caseId: { $in: caseIds } }] : []),
        ],
      }).select("_id").lean();
      const taskIds = tasks.map((item) => item._id);
      const documents = await DocumentModel.find({
        $or: [
          { clientId: clientObjId },
          ...(caseIds.length > 0 ? [{ caseId: { $in: caseIds } }] : []),
          ...(taskIds.length > 0 ? [{ taskId: { $in: taskIds } }] : []),
        ],
      }).lean();

      // Remove physical files first. Preserve the existing behavior of logging
      // storage failures; the database cascade below is limited to these IDs.
      for (const doc of documents) {
        if (doc.storagePath) {
          try {
            await StorageService.delete(doc.storagePath);
          } catch (storageErr) {
            console.warn(`[clients] Failed to delete storage file ${doc.storagePath}:`, storageErr);
          }
        }
      }
      const documentIds = documents.map((item) => item._id);
      if (documentIds.length > 0) {
        await DocumentModel.deleteMany({ _id: { $in: documentIds } });
      }

      // Delete reminders and tasks from both direct-client and linked-case paths.
      if (taskIds.length > 0) {
        await Reminder.deleteMany({ sourceType: "task", sourceId: { $in: taskIds } });
        await Task.deleteMany({ _id: { $in: taskIds } });
      }

      // Delete linked calendar events & hearing records
      await CalendarEvent.deleteMany({
        $or: [
          { clientId: clientObjId },
          ...(caseIds.length > 0 ? [{ caseId: { $in: caseIds } }] : []),
        ],
      });
      if (caseIds.length > 0) {
        await HearingRecord.deleteMany({ caseId: { $in: caseIds } });
      }

      // Delete the cases already included in the graph above.
      const deletedCases = await Case.deleteMany(linkedCaseFilter);

      // 4. Delete the client itself
      await Client.findByIdAndDelete(clientObjId);

      // 5. Create audit log
      await AuditLog.create({
        userId: req.userId,
        userName: req.user?.name ?? "Unknown",
        action: "delete",
        resource: "client",
        resourceId: client._id.toString(),
        resourceName: client.name,
        details: `Administrator permanently deleted client "${client.name}" and cascaded ${deletedCases.deletedCount} cases, ${tasks.length} tasks, ${documents.length} documents.`,
        ip: req.ip,
        userAgent: req.headers["user-agent"],
      });

      const io = req.app.get("io");
      if (io) {
        io.emit("client:deleted", {
          clientId: client._id.toString(),
        });
      }

      res.json({
        message: "Client and all associated cases, tasks, and files permanently deleted",
        deletedClientId: client._id.toString(),
      });
      return;
    }

    // Default: Soft-delete / Archive
    client.tag = "Archived";
    client.updatedBy = new Types.ObjectId(req.userId!);
    await client.save();

    await AuditLog.create({
      userId: req.userId,
      userName: req.user?.name ?? "Unknown",
      action: "archive",
      resource: "client",
      resourceId: client._id.toString(),
      resourceName: client.name,
      details: "Client archived (soft-delete)",
      ip: req.ip,
      userAgent: req.headers["user-agent"],
    });

    const io = req.app.get("io");
    if (io) {
      io.emit("client:deleted", {
        clientId: client._id.toString(),
      });
    }

    res.json({ message: "Client archived", client });
  } catch (err) {
    console.error("[clients] Delete error:", err);
    res.status(500).json({ message: "Internal server error" });
  }
});

function casesCountCleaned(c: any): number {
  return typeof c === "number" ? c : 0;
}

export default router;