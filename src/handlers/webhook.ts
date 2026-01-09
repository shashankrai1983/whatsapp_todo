import { Request, Response } from "express";
import { z } from "zod";
import { createChildLogger } from "../utils/logger.js";
import { messageRouter } from "./message-router.js";
import { extractPhoneFromJid } from "../utils/phone.js";
import { tryMarkMessageProcessed } from "../utils/redis.js";

const logger = createChildLogger("webhook");

// Evolution API webhook event schemas
const messageKeySchema = z.object({
  remoteJid: z.string(),
  fromMe: z.boolean(),
  id: z.string(),
});

const textMessageSchema = z.object({
  conversation: z.string().optional(),
  extendedTextMessage: z
    .object({
      text: z.string(),
    })
    .optional(),
});

const buttonResponseSchema = z.object({
  selectedButtonId: z.string(),
  selectedDisplayText: z.string().optional(),
});

const listResponseSchema = z.object({
  singleSelectReply: z.object({
    selectedRowId: z.string(),
  }),
});

const mediaMessageSchema = z.object({
  imageMessage: z
    .object({
      url: z.string().optional(),
      mimetype: z.string().optional(),
      caption: z.string().optional(),
    })
    .optional(),
  documentMessage: z
    .object({
      url: z.string().optional(),
      mimetype: z.string().optional(),
      fileName: z.string().optional(),
    })
    .optional(),
  audioMessage: z
    .object({
      url: z.string().optional(),
      mimetype: z.string().optional(),
    })
    .optional(),
  videoMessage: z
    .object({
      url: z.string().optional(),
      mimetype: z.string().optional(),
      caption: z.string().optional(),
    })
    .optional(),
});

const webhookEventSchema = z.object({
  event: z.string(),
  instance: z.string(),
  data: z.unknown(),
});

export interface ParsedMessage {
  messageId: string;
  from: string;
  phoneNumber: string;
  isGroup: boolean;
  groupId?: string;
  text?: string;
  buttonResponse?: {
    buttonId: string;
    displayText?: string;
  };
  listResponse?: {
    rowId: string;
  };
  media?: {
    type: "image" | "document" | "audio" | "video";
    url?: string;
    mimetype?: string;
    caption?: string;
    filename?: string;
  };
  timestamp: number;
}

function isGroupChat(jid: string): boolean {
  return jid.endsWith("@g.us");
}

function parseMessage(data: unknown): ParsedMessage | null {
  try {
    const messageData = data as {
      key: {
        remoteJid: string;
        fromMe: boolean;
        id: string;
        remoteJidAlt?: string;
        addressingMode?: string;
      };
      message?: Record<string, unknown>;
      messageTimestamp?: number;
      pushName?: string;
      source?: string;
    };

    const key = messageKeySchema.parse(messageData.key);
    const isLidMessage = key.remoteJid.endsWith("@lid");

    // Skip messages from bot itself
    // For LID format messages, Evolution API incorrectly sets fromMe=true for incoming messages
    // Check source field: "android"/"ios" = user device, "web" = bot/API
    if (key.fromMe) {
      if (isLidMessage && messageData.source && messageData.source !== "web") {
        // This is actually an incoming message from user (LID format bug workaround)
        logger.debug(
          { source: messageData.source, remoteJid: key.remoteJid },
          "LID message detected, treating as incoming",
        );
      } else {
        return null;
      }
    }

    const message = messageData.message;
    if (!message) {
      return null;
    }

    // For LID messages, use remoteJidAlt (actual phone number) for responses
    const extendedKey = messageData.key as {
      remoteJid: string;
      remoteJidAlt?: string;
    };
    const effectiveJid =
      isLidMessage && extendedKey.remoteJidAlt
        ? extendedKey.remoteJidAlt
        : key.remoteJid;

    const parsed: ParsedMessage = {
      messageId: key.id,
      from: effectiveJid,
      phoneNumber: extractPhoneFromJid(effectiveJid),
      isGroup: isGroupChat(effectiveJid),
      timestamp: messageData.messageTimestamp ?? Date.now() / 1000,
    };

    if (parsed.isGroup) {
      parsed.groupId = key.remoteJid;
      // Extract actual sender from participant field (for group messages)
      // Try multiple possible field names as Evolution API may vary
      const participant =
        (messageData as { participant?: string }).participant ??
        (messageData as { key: { participant?: string } }).key?.participant;
      if (participant) {
        parsed.phoneNumber = extractPhoneFromJid(participant);
      }
    }

    // Text message
    const textParsed = textMessageSchema.safeParse(message);
    if (textParsed.success) {
      const text =
        textParsed.data.conversation ??
        textParsed.data.extendedTextMessage?.text;
      if (text) {
        parsed.text = text;
        return parsed;
      }
    }

    // Button response
    const buttonParsed = buttonResponseSchema.safeParse(
      message.buttonsResponseMessage,
    );
    if (buttonParsed.success) {
      parsed.buttonResponse = {
        buttonId: buttonParsed.data.selectedButtonId,
        displayText: buttonParsed.data.selectedDisplayText,
      };
      return parsed;
    }

    // List response
    const listParsed = listResponseSchema.safeParse(
      message.listResponseMessage,
    );
    if (listParsed.success) {
      parsed.listResponse = {
        rowId: listParsed.data.singleSelectReply.selectedRowId,
      };
      return parsed;
    }

    // Media messages
    const mediaParsed = mediaMessageSchema.safeParse(message);
    if (mediaParsed.success) {
      if (mediaParsed.data.imageMessage) {
        parsed.media = {
          type: "image",
          url: mediaParsed.data.imageMessage.url,
          mimetype: mediaParsed.data.imageMessage.mimetype,
          caption: mediaParsed.data.imageMessage.caption,
        };
        parsed.text = mediaParsed.data.imageMessage.caption;
        return parsed;
      }
      if (mediaParsed.data.documentMessage) {
        parsed.media = {
          type: "document",
          url: mediaParsed.data.documentMessage.url,
          mimetype: mediaParsed.data.documentMessage.mimetype,
          filename: mediaParsed.data.documentMessage.fileName,
        };
        return parsed;
      }
      if (mediaParsed.data.audioMessage) {
        parsed.media = {
          type: "audio",
          url: mediaParsed.data.audioMessage.url,
          mimetype: mediaParsed.data.audioMessage.mimetype,
        };
        return parsed;
      }
      if (mediaParsed.data.videoMessage) {
        parsed.media = {
          type: "video",
          url: mediaParsed.data.videoMessage.url,
          mimetype: mediaParsed.data.videoMessage.mimetype,
          caption: mediaParsed.data.videoMessage.caption,
        };
        parsed.text = mediaParsed.data.videoMessage.caption;
        return parsed;
      }
    }

    return null;
  } catch (error) {
    logger.error({ error }, "Failed to parse message");
    return null;
  }
}

export async function handleWebhook(
  req: Request,
  res: Response,
): Promise<void> {
  // Respond quickly to avoid blocking Evolution API
  res.status(200).json({ status: "received" });

  try {
    const parsed = webhookEventSchema.safeParse(req.body);
    if (!parsed.success) {
      logger.warn({ body: req.body }, "Invalid webhook payload");
      return;
    }

    const { event, data } = parsed.data;

    logger.debug({ event }, "Received webhook event");

    switch (event) {
      case "messages.upsert": {
        const message = parseMessage(data);
        if (message) {
          // Atomic deduplication - prevents race conditions from duplicate webhooks
          try {
            const isFirstProcessor = await tryMarkMessageProcessed(
              message.messageId,
            );
            if (!isFirstProcessor) {
              logger.debug(
                { messageId: message.messageId },
                "Duplicate message, skipping",
              );
              return;
            }
          } catch (redisError) {
            // Log but continue - don't block messages if Redis is down
            logger.warn(
              { error: redisError },
              "Redis deduplication check failed, proceeding",
            );
          }

          logger.info(
            {
              from: message.phoneNumber,
              isGroup: message.isGroup,
              hasText: !!message.text,
              hasMedia: !!message.media,
              hasButton: !!message.buttonResponse,
            },
            "Processing incoming message",
          );

          // Process message asynchronously
          messageRouter.route(message).catch((error) => {
            logger.error({ error, message }, "Failed to process message");
          });
        }
        break;
      }

      case "connection.update": {
        const connectionData = data as {
          state?: string;
          statusReason?: number;
        };
        logger.info(
          {
            state: connectionData.state,
            reason: connectionData.statusReason,
          },
          "Connection status update",
        );
        break;
      }

      case "groups.upsert": {
        const groupData = data as { id?: string; subject?: string };
        logger.info(
          { groupId: groupData.id, name: groupData.subject },
          "Bot added to group",
        );
        // TODO: Auto-create team from group (Issue #6)
        break;
      }

      case "messages.update": {
        // Message delivery/read status
        logger.debug({ event, data }, "Message status update");
        break;
      }

      default:
        logger.debug({ event }, "Unhandled webhook event");
    }
  } catch (error) {
    logger.error({ error }, "Webhook handler error");
  }
}
