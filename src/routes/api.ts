import { Router, Request, Response } from "express";
import { todoService } from "../services/todo.js";
import { teamService } from "../services/team.js";
import { z } from "zod";
import { createChildLogger } from "../utils/logger.js";

const logger = createChildLogger("api-routes");
const router = Router();

// Validation schemas
const createTodoSchema = z.object({
  teamId: z.string().uuid(),
  title: z.string().min(1).max(500),
  category: z.string().max(50).optional(),
  priority: z.enum(["high", "medium", "low"]).optional(),
  assignedTo: z.string().uuid().optional(),
  dueDate: z.string().datetime().optional(),
});

const listTodosSchema = z.object({
  teamId: z.string().uuid(),
  status: z.enum(["pending", "completed", "deleted"]).optional(),
  category: z.string().optional(),
  limit: z.coerce.number().min(1).max(100).optional(),
  offset: z.coerce.number().min(0).optional(),
});

const updateTodoSchema = z.object({
  title: z.string().min(1).max(500).optional(),
  status: z.enum(["pending", "completed", "deleted"]).optional(),
  category: z.string().max(50).optional(),
  priority: z.enum(["high", "medium", "low"]).optional(),
  assignedTo: z.string().uuid().nullable().optional(),
  dueDate: z.string().datetime().nullable().optional(),
});

// Error handler helper
const handleError = (res: Response, error: unknown, message: string) => {
  logger.error({ error }, message);
  if (error instanceof z.ZodError) {
    res.status(400).json({
      error: {
        code: "VALIDATION_ERROR",
        message: "Invalid request payload",
        details: error.errors,
      },
    });
    return;
  }
  res.status(500).json({
    error: {
      code: "INTERNAL_ERROR",
      message: "An unexpected error occurred",
    },
  });
};

// GET /api/todos
router.get("/todos", async (req: Request, res: Response) => {
  try {
    const query = listTodosSchema.parse(req.query);

    const todos = await todoService.list({
      teamId: query.teamId,
      status: query.status,
      category: query.category,
      limit: query.limit,
      offset: query.offset,
    });

    const total = await todoService.count({
      teamId: query.teamId,
      status: query.status,
    });

    res.json({
      todos,
      total,
      limit: query.limit ?? 20,
      offset: query.offset ?? 0,
      hasMore: (query.offset ?? 0) + todos.length < total,
    });
  } catch (error) {
    handleError(res, error, "Failed to list todos");
  }
});

// POST /api/todos
router.post("/todos", async (req: Request, res: Response) => {
  try {
    const body = createTodoSchema.parse(req.body);

    // Note: In a real app, createdById would come from auth context
    // For now, we'll require it in the body
    const createdById = req.body.createdById;
    if (!createdById) {
      res.status(400).json({
        error: {
          code: "VALIDATION_ERROR",
          message: "createdById is required",
        },
      });
      return;
    }

    const todo = await todoService.create({
      teamId: body.teamId,
      title: body.title,
      category: body.category,
      priority: body.priority,
      createdById,
      assignedToId: body.assignedTo,
      dueDate: body.dueDate ? new Date(body.dueDate) : undefined,
    });

    res.status(201).json(todo);
  } catch (error) {
    handleError(res, error, "Failed to create todo");
  }
});

// GET /api/todos/:id
router.get("/todos/:id", async (req: Request, res: Response) => {
  try {
    const todo = await todoService.getById(req.params.id!);

    if (!todo) {
      res.status(404).json({
        error: {
          code: "NOT_FOUND",
          message: "Todo not found",
        },
      });
      return;
    }

    res.json(todo);
  } catch (error) {
    handleError(res, error, "Failed to get todo");
  }
});

// PATCH /api/todos/:id
router.patch("/todos/:id", async (req: Request, res: Response) => {
  try {
    const body = updateTodoSchema.parse(req.body);

    const existing = await todoService.getById(req.params.id!);
    if (!existing) {
      res.status(404).json({
        error: {
          code: "NOT_FOUND",
          message: "Todo not found",
        },
      });
      return;
    }

    // Handle status change
    if (body.status === "completed") {
      const todo = await todoService.markCompleteById(req.params.id!);
      res.json(todo);
      return;
    }

    if (body.status === "deleted") {
      const todo = await todoService.softDeleteById(req.params.id!);
      res.json(todo);
      return;
    }

    // For other updates, would need a generic update method
    // For now, return the existing todo
    res.json(existing);
  } catch (error) {
    handleError(res, error, "Failed to update todo");
  }
});

// DELETE /api/todos/:id
router.delete("/todos/:id", async (req: Request, res: Response) => {
  try {
    const todo = await todoService.softDeleteById(req.params.id!);

    if (!todo) {
      res.status(404).json({
        error: {
          code: "NOT_FOUND",
          message: "Todo not found",
        },
      });
      return;
    }

    res.json({ id: todo.id, status: "deleted" });
  } catch (error) {
    handleError(res, error, "Failed to delete todo");
  }
});

// POST /api/teams
router.post("/teams", async (req: Request, res: Response) => {
  try {
    const { name, createdBy } = req.body;

    if (!name || !createdBy) {
      res.status(400).json({
        error: {
          code: "VALIDATION_ERROR",
          message: "name and createdBy are required",
        },
      });
      return;
    }

    const team = await teamService.create(name, createdBy);
    res.status(201).json(team);
  } catch (error) {
    handleError(res, error, "Failed to create team");
  }
});

// POST /api/teams/join
router.post("/teams/join", async (req: Request, res: Response) => {
  try {
    const { joinCode, userId } = req.body;

    if (!joinCode || !userId) {
      res.status(400).json({
        error: {
          code: "VALIDATION_ERROR",
          message: "joinCode and userId are required",
        },
      });
      return;
    }

    const result = await teamService.joinByCode(joinCode, userId);

    if (!result) {
      res.status(404).json({
        error: {
          code: "NOT_FOUND",
          message: "Invalid join code",
        },
      });
      return;
    }

    res.json(result);
  } catch (error) {
    handleError(res, error, "Failed to join team");
  }
});

// GET /api/teams/:id
router.get("/teams/:id", async (req: Request, res: Response) => {
  try {
    const team = await teamService.getById(req.params.id!);

    if (!team) {
      res.status(404).json({
        error: {
          code: "NOT_FOUND",
          message: "Team not found",
        },
      });
      return;
    }

    res.json(team);
  } catch (error) {
    handleError(res, error, "Failed to get team");
  }
});

export default router;
