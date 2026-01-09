import { prisma } from "../utils/db.js";
import { createChildLogger } from "../utils/logger.js";

const logger = createChildLogger("todo-service");

interface CreateTodoInput {
  teamId: string;
  title: string;
  category?: string;
  priority?: "high" | "medium" | "low";
  createdById: string;
  assignedToId?: string;
  dueDate?: Date;
  description?: string;
}

interface ListTodosInput {
  teamId: string;
  status?: "pending" | "completed" | "deleted";
  category?: string;
  assignedToId?: string;
  limit?: number;
  offset?: number;
}

interface TodoWithRelations {
  id: string;
  displayId: number;
  title: string;
  description: string | null;
  category: string | null;
  priority: string;
  status: string;
  dueDate: Date | null;
  completedAt: Date | null;
  createdAt: Date;
  createdBy: {
    id: string;
    name: string | null;
    phoneNumber: string;
  };
  assignedTo: {
    id: string;
    name: string | null;
    phoneNumber: string;
  } | null;
  attachments: Array<{
    id: string;
    mediaUrl: string;
    mediaType: string;
    filename: string | null;
  }>;
}

class TodoService {
  async create(input: CreateTodoInput): Promise<TodoWithRelations> {
    // Get the next display ID for this team
    const maxDisplayId = await prisma.todo.aggregate({
      where: { teamId: input.teamId },
      _max: { displayId: true },
    });

    const nextDisplayId = (maxDisplayId._max.displayId ?? 0) + 1;

    const todo = await prisma.todo.create({
      data: {
        teamId: input.teamId,
        displayId: nextDisplayId,
        title: input.title,
        description: input.description,
        category: input.category,
        priority: input.priority ?? "medium",
        createdById: input.createdById,
        assignedToId: input.assignedToId,
        dueDate: input.dueDate,
      },
      include: {
        createdBy: {
          select: { id: true, name: true, phoneNumber: true },
        },
        assignedTo: {
          select: { id: true, name: true, phoneNumber: true },
        },
        attachments: {
          select: { id: true, mediaUrl: true, mediaType: true, filename: true },
        },
      },
    });

    logger.info(
      { todoId: todo.id, displayId: todo.displayId, teamId: input.teamId },
      "Todo created",
    );

    return todo;
  }

  async list(input: ListTodosInput): Promise<TodoWithRelations[]> {
    const todos = await prisma.todo.findMany({
      where: {
        teamId: input.teamId,
        // If status is undefined, show all non-deleted; if specified, filter by that status
        ...(input.status !== undefined
          ? { status: input.status }
          : { status: { not: "deleted" } }),
        ...(input.category && { category: input.category }),
        ...(input.assignedToId && { assignedToId: input.assignedToId }),
      },
      include: {
        createdBy: {
          select: { id: true, name: true, phoneNumber: true },
        },
        assignedTo: {
          select: { id: true, name: true, phoneNumber: true },
        },
        attachments: {
          select: { id: true, mediaUrl: true, mediaType: true, filename: true },
        },
      },
      orderBy: [{ priority: "asc" }, { createdAt: "desc" }],
      take: input.limit ?? 20,
      skip: input.offset ?? 0,
    });

    return todos;
  }

  async getById(todoId: string): Promise<TodoWithRelations | null> {
    return prisma.todo.findUnique({
      where: { id: todoId },
      include: {
        createdBy: {
          select: { id: true, name: true, phoneNumber: true },
        },
        assignedTo: {
          select: { id: true, name: true, phoneNumber: true },
        },
        attachments: {
          select: { id: true, mediaUrl: true, mediaType: true, filename: true },
        },
      },
    });
  }

  async getByDisplayId(
    teamId: string,
    displayId: number,
  ): Promise<TodoWithRelations | null> {
    return prisma.todo.findFirst({
      where: {
        teamId,
        displayId,
        status: { not: "deleted" },
      },
      include: {
        createdBy: {
          select: { id: true, name: true, phoneNumber: true },
        },
        assignedTo: {
          select: { id: true, name: true, phoneNumber: true },
        },
        attachments: {
          select: { id: true, mediaUrl: true, mediaType: true, filename: true },
        },
      },
    });
  }

  async markComplete(
    teamId: string,
    displayId: number,
  ): Promise<TodoWithRelations | null> {
    const todo = await prisma.todo.findFirst({
      where: { teamId, displayId, status: "pending" },
    });

    if (!todo) return null;

    return prisma.todo.update({
      where: { id: todo.id },
      data: {
        status: "completed",
        completedAt: new Date(),
      },
      include: {
        createdBy: {
          select: { id: true, name: true, phoneNumber: true },
        },
        assignedTo: {
          select: { id: true, name: true, phoneNumber: true },
        },
        attachments: {
          select: { id: true, mediaUrl: true, mediaType: true, filename: true },
        },
      },
    });
  }

  async markCompleteById(todoId: string): Promise<TodoWithRelations | null> {
    try {
      return prisma.todo.update({
        where: { id: todoId, status: "pending" },
        data: {
          status: "completed",
          completedAt: new Date(),
        },
        include: {
          createdBy: {
            select: { id: true, name: true, phoneNumber: true },
          },
          assignedTo: {
            select: { id: true, name: true, phoneNumber: true },
          },
          attachments: {
            select: {
              id: true,
              mediaUrl: true,
              mediaType: true,
              filename: true,
            },
          },
        },
      });
    } catch {
      return null;
    }
  }

  async softDelete(
    teamId: string,
    displayId: number,
  ): Promise<TodoWithRelations | null> {
    const todo = await prisma.todo.findFirst({
      where: { teamId, displayId, status: { not: "deleted" } },
    });

    if (!todo) return null;

    return prisma.todo.update({
      where: { id: todo.id },
      data: { status: "deleted" },
      include: {
        createdBy: {
          select: { id: true, name: true, phoneNumber: true },
        },
        assignedTo: {
          select: { id: true, name: true, phoneNumber: true },
        },
        attachments: {
          select: { id: true, mediaUrl: true, mediaType: true, filename: true },
        },
      },
    });
  }

  async softDeleteById(todoId: string): Promise<TodoWithRelations | null> {
    try {
      return prisma.todo.update({
        where: { id: todoId, status: { not: "deleted" } },
        data: { status: "deleted" },
        include: {
          createdBy: {
            select: { id: true, name: true, phoneNumber: true },
          },
          assignedTo: {
            select: { id: true, name: true, phoneNumber: true },
          },
          attachments: {
            select: {
              id: true,
              mediaUrl: true,
              mediaType: true,
              filename: true,
            },
          },
        },
      });
    } catch {
      return null;
    }
  }

  async updateTitle(
    teamId: string,
    displayId: number,
    title: string,
  ): Promise<TodoWithRelations | null> {
    const todo = await prisma.todo.findFirst({
      where: { teamId, displayId, status: { not: "deleted" } },
    });

    if (!todo) return null;

    return prisma.todo.update({
      where: { id: todo.id },
      data: { title },
      include: {
        createdBy: {
          select: { id: true, name: true, phoneNumber: true },
        },
        assignedTo: {
          select: { id: true, name: true, phoneNumber: true },
        },
        attachments: {
          select: { id: true, mediaUrl: true, mediaType: true, filename: true },
        },
      },
    });
  }

  async assignTo(
    teamId: string,
    displayId: number,
    assignedToId: string,
  ): Promise<{
    todo: TodoWithRelations;
    previousAssignee: {
      id: string;
      name: string | null;
      phoneNumber: string;
    } | null;
  } | null> {
    const todo = await prisma.todo.findFirst({
      where: { teamId, displayId, status: { not: "deleted" } },
      include: {
        assignedTo: {
          select: { id: true, name: true, phoneNumber: true },
        },
      },
    });

    if (!todo) return null;

    const previousAssignee = todo.assignedTo;

    const updatedTodo = await prisma.todo.update({
      where: { id: todo.id },
      data: { assignedToId },
      include: {
        createdBy: {
          select: { id: true, name: true, phoneNumber: true },
        },
        assignedTo: {
          select: { id: true, name: true, phoneNumber: true },
        },
        attachments: {
          select: { id: true, mediaUrl: true, mediaType: true, filename: true },
        },
      },
    });

    return { todo: updatedTodo, previousAssignee };
  }

  async unassign(
    teamId: string,
    displayId: number,
  ): Promise<{
    todo: TodoWithRelations;
    previousAssignee: {
      id: string;
      name: string | null;
      phoneNumber: string;
    } | null;
  } | null> {
    const todo = await prisma.todo.findFirst({
      where: { teamId, displayId, status: { not: "deleted" } },
      include: {
        assignedTo: {
          select: { id: true, name: true, phoneNumber: true },
        },
      },
    });

    if (!todo) return null;

    const previousAssignee = todo.assignedTo;

    const updatedTodo = await prisma.todo.update({
      where: { id: todo.id },
      data: { assignedToId: null },
      include: {
        createdBy: {
          select: { id: true, name: true, phoneNumber: true },
        },
        assignedTo: {
          select: { id: true, name: true, phoneNumber: true },
        },
        attachments: {
          select: { id: true, mediaUrl: true, mediaType: true, filename: true },
        },
      },
    });

    return { todo: updatedTodo, previousAssignee };
  }

  /**
   * Get todos grouped by assignee for a team
   */
  async listGroupedByAssignee(
    teamId: string,
  ): Promise<Map<string | null, TodoWithRelations[]>> {
    const todos = await this.list({ teamId, status: "pending" });

    const grouped = new Map<string | null, TodoWithRelations[]>();

    for (const todo of todos) {
      const key = todo.assignedTo?.id ?? null;
      if (!grouped.has(key)) {
        grouped.set(key, []);
      }
      grouped.get(key)!.push(todo);
    }

    return grouped;
  }

  async setDueDate(
    teamId: string,
    displayId: number,
    dueDate: Date | null,
  ): Promise<TodoWithRelations | null> {
    const todo = await prisma.todo.findFirst({
      where: { teamId, displayId, status: { not: "deleted" } },
    });

    if (!todo) return null;

    return prisma.todo.update({
      where: { id: todo.id },
      data: { dueDate },
      include: {
        createdBy: {
          select: { id: true, name: true, phoneNumber: true },
        },
        assignedTo: {
          select: { id: true, name: true, phoneNumber: true },
        },
        attachments: {
          select: { id: true, mediaUrl: true, mediaType: true, filename: true },
        },
      },
    });
  }

  async count(options: {
    teamId: string;
    status?: string;
    assignedToId?: string;
  }): Promise<number> {
    return prisma.todo.count({
      where: {
        teamId: options.teamId,
        ...(options.status && { status: options.status }),
        ...(options.assignedToId && { assignedToId: options.assignedToId }),
      },
    });
  }
}

export const todoService = new TodoService();
