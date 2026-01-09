import { Worker, Queue } from "bullmq";
import { createChildLogger } from "../utils/logger.js";
import { config } from "../config/index.js";
import { connectDatabase } from "../utils/db.js";
import { evolutionApi } from "../services/evolution.js";
import { prisma } from "../utils/db.js";
import { reminderService } from "../services/reminder.js";

const logger = createChildLogger("worker");

// BullMQ connection config - use URL directly to avoid type conflicts
const connectionConfig = {
  url: config.redisUrl,
  maxRetriesPerRequest: null,
} as const;

// Queue definitions
export const reminderQueue = new Queue("reminders", {
  connection: connectionConfig,
});
export const mediaQueue = new Queue("media", { connection: connectionConfig });
export const maintenanceQueue = new Queue("maintenance", {
  connection: connectionConfig,
});

// Reminder worker
const reminderWorker = new Worker(
  "reminders",
  async (job) => {
    const { type, reminderId, todoId } = job.data;
    // userId available in job.data for user-specific logic

    logger.info({ type, reminderId, todoId }, "Processing reminder job");

    try {
      // Get reminder and todo details
      const reminder = await prisma.reminder.findUnique({
        where: { id: reminderId },
        include: {
          todo: true,
          user: true,
        },
      });

      if (!reminder || reminder.status !== "pending") {
        logger.info({ reminderId }, "Reminder not found or already processed");
        return;
      }

      const phoneJid = `${reminder.user.phoneNumber}@s.whatsapp.net`;

      // Check if user has messaged within 24 hours
      const isWithin24Hours =
        reminder.user.lastMessageAt &&
        Date.now() - reminder.user.lastMessageAt.getTime() <
          24 * 60 * 60 * 1000;

      if (isWithin24Hours) {
        // Send rich message with buttons - use 3 quick action buttons
        const priorityEmoji =
          reminder.todo.priority === "high"
            ? "🔴"
            : reminder.todo.priority === "low"
              ? "🟢"
              : "🟡";
        await evolutionApi.sendButtons({
          to: phoneJid,
          text: `⏰ *Reminder*\n\n${priorityEmoji} *#${reminder.todo.displayId}:* ${reminder.todo.title}`,
          buttons: [
            { buttonId: `done_${todoId}`, buttonText: "✅ Mark Done" },
            { buttonId: `snooze_1h_${todoId}`, buttonText: "⏰ Snooze 1h" },
            {
              buttonId: `snooze_tomorrow_${todoId}`,
              buttonText: "📅 Tomorrow",
            },
          ],
          footer: type === "recurring" ? "Recurring reminder" : undefined,
        });
      } else {
        // Send template message for 24+ hour window
        // TODO: Implement template messages (Issue #17)
        await evolutionApi.sendText({
          to: phoneJid,
          text: `⏰ Reminder: ${reminder.todo.title}\n\nReply !done ${reminder.todo.displayId} to complete.`,
        });
      }

      // Handle recurring reminders - schedule next occurrence before marking sent
      if (type === "recurring" && reminder.recurrencePattern) {
        logger.info({ reminderId }, "Recurring reminder - scheduling next");
        const next = await reminderService.scheduleNextOccurrence(reminderId);
        if (next) {
          logger.info(
            { reminderId, nextRemindAt: next.remindAt },
            "Scheduled next occurrence",
          );
        }
      } else {
        // For one-time reminders, mark as sent
        await prisma.reminder.update({
          where: { id: reminderId },
          data: { status: "sent" },
        });
      }

      // Handle escalation reminders
      if (type === "escalation") {
        // TODO: Implement escalation logic (Issue #14)
        logger.info({ reminderId }, "Escalation reminder processed");
      }
    } catch (error) {
      logger.error({ error, job: job.data }, "Failed to process reminder");
      throw error;
    }
  },
  {
    connection: connectionConfig,
    concurrency: 5,
  },
);

// Media processing worker (CLIP embeddings)
const mediaWorker = new Worker(
  "media",
  async (job) => {
    const { attachmentId, mediaType } = job.data;
    // mediaUrl available in job.data when needed for CLIP processing

    logger.info({ attachmentId, mediaType }, "Processing media job");

    try {
      // TODO: Implement CLIP embedding generation (Issue #24)
      // For now, just log that we received the media
      logger.info({ attachmentId }, "Media processing placeholder");
    } catch (error) {
      logger.error({ error, job: job.data }, "Failed to process media");
      throw error;
    }
  },
  {
    connection: connectionConfig,
    concurrency: 2, // Lower concurrency for CPU-intensive work
  },
);

// Maintenance worker
const maintenanceWorker = new Worker(
  "maintenance",
  async (job) => {
    const { type } = job.data;

    logger.info({ type }, "Processing maintenance job");

    try {
      switch (type) {
        case "cleanup": {
          // Clean up old deleted todos (30+ days)
          const thirtyDaysAgo = new Date();
          thirtyDaysAgo.setDate(thirtyDaysAgo.getDate() - 30);

          const result = await prisma.todo.deleteMany({
            where: {
              status: "deleted",
              updatedAt: { lt: thirtyDaysAgo },
            },
          });

          logger.info({ deleted: result.count }, "Cleanup completed");
          break;
        }

        case "sync": {
          // TODO: Process offline sync queue (Issue #26)
          logger.info("Sync processing placeholder");
          break;
        }

        default:
          logger.warn({ type }, "Unknown maintenance job type");
      }
    } catch (error) {
      logger.error(
        { error, job: job.data },
        "Failed to process maintenance job",
      );
      throw error;
    }
  },
  {
    connection: connectionConfig,
    concurrency: 1,
  },
);

// Worker event handlers
[reminderWorker, mediaWorker, maintenanceWorker].forEach((worker) => {
  worker.on("completed", (job) => {
    logger.debug({ jobId: job.id, queue: worker.name }, "Job completed");
  });

  worker.on("failed", (job, error) => {
    logger.error({ jobId: job?.id, queue: worker.name, error }, "Job failed");
  });

  worker.on("error", (error) => {
    logger.error({ queue: worker.name, error }, "Worker error");
  });
});

// Graceful shutdown
const shutdown = async (signal: string) => {
  logger.info({ signal }, "Received shutdown signal");

  await Promise.all([
    reminderWorker.close(),
    mediaWorker.close(),
    maintenanceWorker.close(),
  ]);

  logger.info("Workers closed");
  process.exit(0);
};

process.on("SIGTERM", () => shutdown("SIGTERM"));
process.on("SIGINT", () => shutdown("SIGINT"));

// Start workers
const start = async () => {
  try {
    await connectDatabase();
    logger.info("Workers started");

    // Schedule recurring maintenance jobs
    await maintenanceQueue.add(
      "cleanup",
      { type: "cleanup" },
      {
        repeat: { pattern: "0 2 * * *" }, // 2 AM daily
      },
    );

    logger.info("Maintenance jobs scheduled");
  } catch (error) {
    logger.fatal({ error }, "Failed to start workers");
    process.exit(1);
  }
};

start();
