import { prisma } from "../utils/db.js";
import { createChildLogger } from "../utils/logger.js";

const logger = createChildLogger("attachment-service");

interface CreateAttachmentInput {
  todoId: string;
  mediaUrl: string;
  mediaType: string;
  filename?: string;
  fileSize?: number;
}

interface AttachmentInfo {
  id: string;
  mediaUrl: string;
  mediaType: string;
  filename: string | null;
  fileSize: number | null;
  createdAt: Date;
}

class AttachmentService {
  async create(input: CreateAttachmentInput): Promise<AttachmentInfo> {
    const attachment = await prisma.attachment.create({
      data: {
        todoId: input.todoId,
        mediaUrl: input.mediaUrl,
        mediaType: input.mediaType,
        filename: input.filename,
        fileSize: input.fileSize,
      },
    });

    logger.info(
      {
        attachmentId: attachment.id,
        todoId: input.todoId,
        mediaType: input.mediaType,
      },
      "Attachment created",
    );

    return {
      id: attachment.id,
      mediaUrl: attachment.mediaUrl,
      mediaType: attachment.mediaType,
      filename: attachment.filename,
      fileSize: attachment.fileSize,
      createdAt: attachment.createdAt,
    };
  }

  async getByTodoId(todoId: string): Promise<AttachmentInfo[]> {
    const attachments = await prisma.attachment.findMany({
      where: { todoId },
      orderBy: { createdAt: "asc" },
    });

    return attachments.map((a) => ({
      id: a.id,
      mediaUrl: a.mediaUrl,
      mediaType: a.mediaType,
      filename: a.filename,
      fileSize: a.fileSize,
      createdAt: a.createdAt,
    }));
  }

  async countByTodoId(todoId: string): Promise<number> {
    return prisma.attachment.count({
      where: { todoId },
    });
  }

  async delete(attachmentId: string): Promise<boolean> {
    try {
      await prisma.attachment.delete({
        where: { id: attachmentId },
      });
      logger.info({ attachmentId }, "Attachment deleted");
      return true;
    } catch {
      return false;
    }
  }

  /**
   * Get media type emoji for display
   */
  getMediaEmoji(mediaType: string): string {
    if (mediaType.startsWith("image")) return "🖼️";
    if (mediaType.startsWith("video")) return "🎬";
    if (mediaType.startsWith("audio")) return "🎵";
    if (mediaType.includes("pdf")) return "📄";
    if (mediaType.includes("document") || mediaType.includes("doc"))
      return "📎";
    return "📁";
  }

  /**
   * Format file size for display
   */
  formatFileSize(bytes: number | null): string {
    if (!bytes) return "";
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  }
}

export const attachmentService = new AttachmentService();
