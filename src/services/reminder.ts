import { prisma } from "../utils/db.js";
import { createChildLogger } from "../utils/logger.js";
import { reminderQueue } from "../workers/index.js";
import {
  parseRecurrencePattern,
  calculateNextOccurrence,
  formatRecurrencePattern,
} from "../utils/recurrence.js";

const logger = createChildLogger("reminder-service");

interface CreateReminderInput {
  todoId: string;
  userId: string;
  remindAt: Date;
  type?: "one_time" | "recurring";
  recurrencePattern?: string;
}

interface ReminderWithRelations {
  id: string;
  todoId: string;
  userId: string;
  remindAt: Date;
  type: string;
  recurrencePattern: string | null;
  status: string;
  snoozeCount: number;
  jobId: string | null;
  createdAt: Date;
  todo: {
    id: string;
    displayId: number;
    title: string;
    priority: string;
    category: string | null;
    dueDate: Date | null;
  };
  user: {
    id: string;
    phoneNumber: string;
    name: string | null;
  };
}

class ReminderService {
  /**
   * Create a new reminder and schedule the BullMQ job
   */
  async create(input: CreateReminderInput): Promise<ReminderWithRelations> {
    // Create reminder in database
    const reminder = await prisma.reminder.create({
      data: {
        todoId: input.todoId,
        userId: input.userId,
        remindAt: input.remindAt,
        type: input.type ?? "one_time",
        recurrencePattern: input.recurrencePattern,
        status: "pending",
      },
      include: {
        todo: {
          select: {
            id: true,
            displayId: true,
            title: true,
            priority: true,
            category: true,
            dueDate: true,
          },
        },
        user: {
          select: {
            id: true,
            phoneNumber: true,
            name: true,
          },
        },
      },
    });

    // Schedule BullMQ job
    const delay = input.remindAt.getTime() - Date.now();
    const job = await reminderQueue.add(
      `reminder_${reminder.id}`,
      {
        type: input.type ?? "one_time",
        reminderId: reminder.id,
        todoId: input.todoId,
        userId: input.userId,
      },
      {
        delay: Math.max(delay, 0), // Ensure non-negative delay
        removeOnComplete: true,
        removeOnFail: false,
      },
    );

    // Update reminder with job ID
    await prisma.reminder.update({
      where: { id: reminder.id },
      data: { jobId: job.id },
    });

    logger.info(
      {
        reminderId: reminder.id,
        todoId: input.todoId,
        remindAt: input.remindAt,
        jobId: job.id,
      },
      "Reminder created and scheduled",
    );

    return { ...reminder, jobId: job.id ?? null };
  }

  /**
   * Get a reminder by ID
   */
  async getById(reminderId: string): Promise<ReminderWithRelations | null> {
    return prisma.reminder.findUnique({
      where: { id: reminderId },
      include: {
        todo: {
          select: {
            id: true,
            displayId: true,
            title: true,
            priority: true,
            category: true,
            dueDate: true,
          },
        },
        user: {
          select: {
            id: true,
            phoneNumber: true,
            name: true,
          },
        },
      },
    });
  }

  /**
   * List pending reminders for a user
   */
  async listPendingForUser(userId: string): Promise<ReminderWithRelations[]> {
    return prisma.reminder.findMany({
      where: {
        userId,
        status: "pending",
        remindAt: { gte: new Date() },
      },
      include: {
        todo: {
          select: {
            id: true,
            displayId: true,
            title: true,
            priority: true,
            category: true,
            dueDate: true,
          },
        },
        user: {
          select: {
            id: true,
            phoneNumber: true,
            name: true,
          },
        },
      },
      orderBy: { remindAt: "asc" },
    });
  }

  /**
   * List reminders for a specific todo
   */
  async listForTodo(todoId: string): Promise<ReminderWithRelations[]> {
    return prisma.reminder.findMany({
      where: {
        todoId,
        status: "pending",
      },
      include: {
        todo: {
          select: {
            id: true,
            displayId: true,
            title: true,
            priority: true,
            category: true,
            dueDate: true,
          },
        },
        user: {
          select: {
            id: true,
            phoneNumber: true,
            name: true,
          },
        },
      },
      orderBy: { remindAt: "asc" },
    });
  }

  /**
   * Cancel a reminder
   */
  async cancel(reminderId: string): Promise<ReminderWithRelations | null> {
    const reminder = await this.getById(reminderId);
    if (!reminder) return null;

    // Remove the BullMQ job if it exists
    if (reminder.jobId) {
      try {
        const job = await reminderQueue.getJob(reminder.jobId);
        if (job) {
          await job.remove();
          logger.info({ jobId: reminder.jobId }, "Removed scheduled job");
        }
      } catch (error) {
        logger.warn({ error, jobId: reminder.jobId }, "Failed to remove job");
      }
    }

    // Update reminder status
    const updated = await prisma.reminder.update({
      where: { id: reminderId },
      data: { status: "cancelled" },
      include: {
        todo: {
          select: {
            id: true,
            displayId: true,
            title: true,
            priority: true,
            category: true,
            dueDate: true,
          },
        },
        user: {
          select: {
            id: true,
            phoneNumber: true,
            name: true,
          },
        },
      },
    });

    logger.info({ reminderId }, "Reminder cancelled");
    return updated;
  }

  /**
   * Snooze a reminder
   */
  async snooze(
    reminderId: string,
    snoozeUntil: Date,
  ): Promise<ReminderWithRelations | null> {
    const reminder = await this.getById(reminderId);
    if (!reminder) return null;

    // Remove old job
    if (reminder.jobId) {
      try {
        const job = await reminderQueue.getJob(reminder.jobId);
        if (job) {
          await job.remove();
        }
      } catch (error) {
        logger.warn(
          { error, jobId: reminder.jobId },
          "Failed to remove old job",
        );
      }
    }

    // Schedule new job
    const delay = snoozeUntil.getTime() - Date.now();
    const newJob = await reminderQueue.add(
      `reminder_${reminder.id}_snoozed`,
      {
        type: "one_time",
        reminderId: reminder.id,
        todoId: reminder.todoId,
        userId: reminder.userId,
      },
      {
        delay: Math.max(delay, 0),
        removeOnComplete: true,
        removeOnFail: false,
      },
    );

    // Update reminder
    const updated = await prisma.reminder.update({
      where: { id: reminderId },
      data: {
        remindAt: snoozeUntil,
        snoozeCount: { increment: 1 },
        jobId: newJob.id,
        status: "pending",
      },
      include: {
        todo: {
          select: {
            id: true,
            displayId: true,
            title: true,
            priority: true,
            category: true,
            dueDate: true,
          },
        },
        user: {
          select: {
            id: true,
            phoneNumber: true,
            name: true,
          },
        },
      },
    });

    logger.info(
      { reminderId, snoozeUntil, snoozeCount: updated.snoozeCount },
      "Reminder snoozed",
    );

    return updated;
  }

  /**
   * Get reminder by todo display ID for a user
   */
  async getByTodoDisplayId(
    teamId: string,
    displayId: number,
    userId: string,
  ): Promise<ReminderWithRelations | null> {
    const todo = await prisma.todo.findFirst({
      where: { teamId, displayId },
    });

    if (!todo) return null;

    return prisma.reminder.findFirst({
      where: {
        todoId: todo.id,
        userId,
        status: "pending",
      },
      include: {
        todo: {
          select: {
            id: true,
            displayId: true,
            title: true,
            priority: true,
            category: true,
            dueDate: true,
          },
        },
        user: {
          select: {
            id: true,
            phoneNumber: true,
            name: true,
          },
        },
      },
      orderBy: { remindAt: "asc" },
    });
  }

  /**
   * Cancel all reminders for a todo
   */
  async cancelAllForTodo(todoId: string): Promise<number> {
    const reminders = await prisma.reminder.findMany({
      where: { todoId, status: { in: ["pending", "paused"] } },
    });

    // Remove all jobs
    for (const reminder of reminders) {
      if (reminder.jobId) {
        try {
          const job = await reminderQueue.getJob(reminder.jobId);
          if (job) await job.remove();
        } catch (error) {
          logger.warn({ error, jobId: reminder.jobId }, "Failed to remove job");
        }
      }
    }

    // Update all reminders
    const result = await prisma.reminder.updateMany({
      where: { todoId, status: { in: ["pending", "paused"] } },
      data: { status: "cancelled" },
    });

    logger.info(
      { todoId, count: result.count },
      "Cancelled all reminders for todo",
    );
    return result.count;
  }

  /**
   * List recurring reminders for a user
   */
  async listRecurringForUser(userId: string): Promise<ReminderWithRelations[]> {
    return prisma.reminder.findMany({
      where: {
        userId,
        type: "recurring",
        status: { in: ["pending", "paused"] },
      },
      include: {
        todo: {
          select: {
            id: true,
            displayId: true,
            title: true,
            priority: true,
            category: true,
            dueDate: true,
          },
        },
        user: {
          select: {
            id: true,
            phoneNumber: true,
            name: true,
          },
        },
      },
      orderBy: { remindAt: "asc" },
    });
  }

  /**
   * Pause a recurring reminder
   */
  async pause(reminderId: string): Promise<ReminderWithRelations | null> {
    const reminder = await this.getById(reminderId);
    if (!reminder) return null;

    if (reminder.type !== "recurring") {
      logger.warn({ reminderId }, "Attempted to pause non-recurring reminder");
      return null;
    }

    // Remove the BullMQ job if it exists
    if (reminder.jobId) {
      try {
        const job = await reminderQueue.getJob(reminder.jobId);
        if (job) {
          await job.remove();
          logger.info({ jobId: reminder.jobId }, "Removed scheduled job");
        }
      } catch (error) {
        logger.warn({ error, jobId: reminder.jobId }, "Failed to remove job");
      }
    }

    // Update reminder status to paused
    const updated = await prisma.reminder.update({
      where: { id: reminderId },
      data: { status: "paused", jobId: null },
      include: {
        todo: {
          select: {
            id: true,
            displayId: true,
            title: true,
            priority: true,
            category: true,
            dueDate: true,
          },
        },
        user: {
          select: {
            id: true,
            phoneNumber: true,
            name: true,
          },
        },
      },
    });

    logger.info({ reminderId }, "Recurring reminder paused");
    return updated;
  }

  /**
   * Resume a paused recurring reminder
   */
  async resume(reminderId: string): Promise<ReminderWithRelations | null> {
    const reminder = await this.getById(reminderId);
    if (!reminder) return null;

    if (reminder.type !== "recurring" || reminder.status !== "paused") {
      logger.warn(
        { reminderId, type: reminder.type, status: reminder.status },
        "Cannot resume: not a paused recurring reminder",
      );
      return null;
    }

    if (!reminder.recurrencePattern) {
      logger.error({ reminderId }, "No recurrence pattern found");
      return null;
    }

    // Parse the pattern and calculate next occurrence
    const pattern = parseRecurrencePattern(reminder.recurrencePattern);
    if (!pattern) {
      logger.error(
        { reminderId, recurrencePattern: reminder.recurrencePattern },
        "Failed to parse recurrence pattern",
      );
      return null;
    }

    const nextOccurrence = calculateNextOccurrence(pattern);

    // Schedule new job
    const delay = nextOccurrence.getTime() - Date.now();
    const job = await reminderQueue.add(
      `reminder_${reminder.id}_resumed`,
      {
        type: "recurring",
        reminderId: reminder.id,
        todoId: reminder.todoId,
        userId: reminder.userId,
      },
      {
        delay: Math.max(delay, 0),
        removeOnComplete: true,
        removeOnFail: false,
      },
    );

    // Update reminder
    const updated = await prisma.reminder.update({
      where: { id: reminderId },
      data: {
        status: "pending",
        remindAt: nextOccurrence,
        jobId: job.id,
      },
      include: {
        todo: {
          select: {
            id: true,
            displayId: true,
            title: true,
            priority: true,
            category: true,
            dueDate: true,
          },
        },
        user: {
          select: {
            id: true,
            phoneNumber: true,
            name: true,
          },
        },
      },
    });

    logger.info(
      { reminderId, nextOccurrence, jobId: job.id },
      "Recurring reminder resumed",
    );
    return updated;
  }

  /**
   * Schedule the next occurrence of a recurring reminder
   * Called by the worker after a reminder fires
   */
  async scheduleNextOccurrence(
    reminderId: string,
  ): Promise<ReminderWithRelations | null> {
    const reminder = await this.getById(reminderId);
    if (!reminder) return null;

    if (reminder.type !== "recurring" || !reminder.recurrencePattern) {
      logger.warn({ reminderId }, "Not a recurring reminder or no pattern");
      return null;
    }

    // Check if the todo is still pending
    const todo = await prisma.todo.findUnique({
      where: { id: reminder.todoId },
    });

    if (!todo || todo.status !== "pending") {
      logger.info(
        { reminderId, todoStatus: todo?.status },
        "Todo completed or deleted, stopping recurrence",
      );
      await prisma.reminder.update({
        where: { id: reminderId },
        data: { status: "completed" },
      });
      return null;
    }

    // Parse the pattern and calculate next occurrence
    const pattern = parseRecurrencePattern(reminder.recurrencePattern);
    if (!pattern) {
      logger.error(
        { reminderId, recurrencePattern: reminder.recurrencePattern },
        "Failed to parse recurrence pattern",
      );
      return null;
    }

    const nextOccurrence = calculateNextOccurrence(pattern);

    // Schedule next job
    const delay = nextOccurrence.getTime() - Date.now();
    const job = await reminderQueue.add(
      `reminder_${reminder.id}_next`,
      {
        type: "recurring",
        reminderId: reminder.id,
        todoId: reminder.todoId,
        userId: reminder.userId,
      },
      {
        delay: Math.max(delay, 0),
        removeOnComplete: true,
        removeOnFail: false,
      },
    );

    // Update reminder with new time and job ID
    const updated = await prisma.reminder.update({
      where: { id: reminderId },
      data: {
        remindAt: nextOccurrence,
        jobId: job.id,
        status: "pending",
      },
      include: {
        todo: {
          select: {
            id: true,
            displayId: true,
            title: true,
            priority: true,
            category: true,
            dueDate: true,
          },
        },
        user: {
          select: {
            id: true,
            phoneNumber: true,
            name: true,
          },
        },
      },
    });

    logger.info(
      { reminderId, nextOccurrence, jobId: job.id },
      "Scheduled next occurrence",
    );
    return updated;
  }

  /**
   * Get the recurrence pattern display string for a reminder
   */
  getPatternDisplay(recurrencePattern: string): string {
    const pattern = parseRecurrencePattern(recurrencePattern);
    if (!pattern) return recurrencePattern;
    return formatRecurrencePattern(pattern);
  }

  /**
   * Get recurring reminder by todo display ID for a user
   */
  async getRecurringByTodoDisplayId(
    teamId: string,
    displayId: number,
    userId: string,
  ): Promise<ReminderWithRelations | null> {
    const todo = await prisma.todo.findFirst({
      where: { teamId, displayId },
    });

    if (!todo) return null;

    return prisma.reminder.findFirst({
      where: {
        todoId: todo.id,
        userId,
        type: "recurring",
        status: { in: ["pending", "paused"] },
      },
      include: {
        todo: {
          select: {
            id: true,
            displayId: true,
            title: true,
            priority: true,
            category: true,
            dueDate: true,
          },
        },
        user: {
          select: {
            id: true,
            phoneNumber: true,
            name: true,
          },
        },
      },
    });
  }
}

export const reminderService = new ReminderService();
