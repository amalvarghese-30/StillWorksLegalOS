import { Router, type Request, type Response } from "express";
import { requireAuth } from "../middleware/auth.js";
import { Types } from "mongoose";
import { Case } from "../models/Case.js";
import { Client } from "../models/Client.js";
import { DocumentModel } from "../models/Document.js";
import { Task } from "../models/Task.js";
import { User } from "../models/User.js";
import { canAccessCase, getAccessibleCaseIds, getAccessibleClientIds } from "../middleware/authorization.js";

const router = Router();

router.use(requireAuth);

// ---------------------------------------------------------------------------
// GET /api/search — global search across multiple entities
// ---------------------------------------------------------------------------

router.get("/", async (req: Request, res: Response) => {
  try {
    const { q, limit = "10" } = req.query;
    const searchQuery = q as string;
    const limitNum = Math.min(50, Math.max(1, parseInt(limit as string, 10) || 10));

    if (!searchQuery || !searchQuery.trim()) {
      res.json({
        cases: [],
        clients: [],
        documents: [],
        tasks: [],
        users: [],
      });
      return;
    }

    const queryRegex = new RegExp(searchQuery.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i");

    // We'll search in parallel for each entity type
    const [cases, clients, documents, tasks, users] = await Promise.all([
      // Search cases
      (async () => {
        // Build filter for cases user can access
        let caseFilter: any = {
          $or: [
            { title: queryRegex },
            { number: queryRegex },
            { courtCaseId: queryRegex },
            { category: queryRegex },
            { mainCategory: queryRegex },
          ],
        };

        // Non-admins only see cases they have access to
        if (req.user!.role !== "admin") {
          const accessibleCaseIds = await getAccessibleCaseIds(req.userId!, req.user!.role);
          if (accessibleCaseIds.length === 0) {
            return [];
          }
          caseFilter = {
            $and: [
              caseFilter,
              { _id: { $in: accessibleCaseIds } },
            ],
          };
        }

        return await Case.find(caseFilter)
          .limit(limitNum)
          .select("title number _id status category")
          .lean();
      })(),

      // Search clients
      (async () => {
        let clientFilter: any = {
          $or: [
            { name: queryRegex },
            { email: queryRegex },
            { phone: queryRegex },
          ],
        };

        if (req.user!.role !== "admin") {
          const accessibleClientIds = await getAccessibleClientIds(req.userId!, req.user!.role);
          if (accessibleClientIds.length === 0) {
            return [];
          }
          clientFilter = {
            $and: [
              clientFilter,
              { _id: { $in: accessibleClientIds } },
            ],
          };
        }

        return await Client.find(clientFilter)
          .limit(limitNum)
          .select("name _id kyc type")
          .lean();
      })(),

      // Search documents
      (async () => {
        const nameFilter = { name: queryRegex };

        // Non-admins only see documents they have access to (BOLA consistent)
        if (req.user!.role !== "admin") {
          const accessibleCaseIds = await getAccessibleCaseIds(req.userId!, req.user!.role);
          const accessConditions: any[] = [
            { uploadedBy: req.userId },
            { accessRequests: { $elemMatch: { userId: req.userId, status: "approved" } } },
          ];
          if (accessibleCaseIds.length > 0) {
            accessConditions.push({ caseId: { $in: accessibleCaseIds } });
          }

          return await DocumentModel.find({
            $and: [
              nameFilter,
              { $or: accessConditions },
            ],
          })
            .limit(limitNum)
            .select("name _id")
            .lean();
        }

        return await DocumentModel.find(nameFilter)
          .limit(limitNum)
          .select("name _id")
          .lean();
      })(),

      // Search tasks
      (async () => {
        const taskSearchCondition = {
          $or: [
            { title: queryRegex },
            { category: queryRegex },
            { description: queryRegex },
            { "checklist.text": queryRegex },
            { "checklist.subItems.text": queryRegex },
          ],
        };

        // Non-admins only see non-deleted tasks assigned to them, co-assigned to them, or created by them
        let taskFilter: any;
        if (req.user!.role !== "admin") {
          const userObjId = Types.ObjectId.isValid(req.userId!) ? new Types.ObjectId(req.userId!) : null;
          taskFilter = {
            $and: [
              taskSearchCondition,
              { isDeleted: { $ne: true } },
              {
                $or: [
                  { assignedTo: req.userId },
                  ...(userObjId ? [{ assignedTo: userObjId }] : []),
                  { assignedUsers: req.userId },
                  ...(userObjId ? [{ assignedUsers: userObjId }] : []),
                  { createdBy: req.userId },
                  ...(userObjId ? [{ createdBy: userObjId }] : []),
                ],
              },
            ],
          };
        } else {
          taskFilter = {
            $and: [
              taskSearchCondition,
              { isDeleted: { $ne: true } },
            ],
          };
        }

        return await Task.find(taskFilter)
          .limit(limitNum)
          .select("title _id status priority category")
          .lean();
      })(),

      // Search users (maybe we don't want to expose all users, but for now, let's allow searching for users to mention or assign)
      (async () => {
        // Only allow admins to search users? Or allow everyone to search for their own name?
        // We'll allow everyone to search for users, but only return limited fields.
        let userFilter: any = {
          $or: [
            { name: queryRegex },
            { email: queryRegex },
          ],
        };

        // Non-admins can only see themselves? Or we can let them see all users?
        // We'll return limited fields for non-admins: only their own user record.
        if (req.user!.role !== "admin") {
          userFilter._id = req.userId; // Only return the current user
        }

        return await User.find(userFilter)
          .limit(limitNum)
          .select("name email _id role")
          .lean();
      })(),
    ]);

    res.json({
      cases,
      clients,
      documents,
      tasks,
      users,
    });
  } catch (err) {
    console.error("[search] Error:", err);
    res.status(500).json({ message: "Internal server error" });
  }
});

export default router;