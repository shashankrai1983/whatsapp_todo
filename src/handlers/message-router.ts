import type { ParsedMessage } from "./webhook.js";
import { commandHandler } from "./command-handler.js";
import { buttonHandler } from "./button-handler.js";
import { onboardingHandler } from "./onboarding-handler.js";
import { createChildLogger } from "../utils/logger.js";
import { userService } from "../services/user.js";
import { todoService } from "../services/todo.js";
import { attachmentService } from "../services/attachment.js";
import { evolutionApi } from "../services/evolution.js";

const logger = createChildLogger("message-router");

export type MessageType = "command" | "button" | "list" | "media" | "natural";

function determineMessageType(message: ParsedMessage): MessageType {
  if (message.buttonResponse) {
    return "button";
  }

  if (message.listResponse) {
    return "list";
  }

  if (message.text?.startsWith("!")) {
    return "command";
  }

  if (message.media && !message.text) {
    return "media";
  }

  return "natural";
}

class MessageRouter {
  async route(message: ParsedMessage): Promise<void> {
    const messageType = determineMessageType(message);

    logger.debug(
      {
        type: messageType,
        phone: message.phoneNumber,
        text: message.text?.substring(0, 50),
      },
      "Routing message",
    );

    // Update user's last message time
    await userService.updateLastMessageTime(message.phoneNumber);

    try {
      // Check for onboarding button responses first
      if (messageType === "button" && message.buttonResponse) {
        const handled = await onboardingHandler.handleButtonResponse(
          message,
          message.buttonResponse.buttonId,
        );
        if (handled) return;
      }

      // Check if user is in onboarding flow
      const handledByOnboarding =
        await onboardingHandler.handleMessage(message);
      if (handledByOnboarding) {
        logger.debug(
          { phone: message.phoneNumber },
          "Message handled by onboarding",
        );
        return;
      }

      switch (messageType) {
        case "command":
          await commandHandler.handle(message);
          break;

        case "button":
          await buttonHandler.handle(message);
          break;

        case "list":
          await buttonHandler.handleList(message);
          break;

        case "media":
          await this.handleMedia(message);
          break;

        case "natural":
          await this.handleNaturalLanguage(message);
          break;
      }
    } catch (error) {
      logger.error({ error, messageType }, "Message handling failed");
      // Send user-friendly error message (Issue #19)
      await this.sendErrorMessage(message);
    }
  }

  private async handleMedia(message: ParsedMessage): Promise<void> {
    logger.info(
      { mediaType: message.media?.type, phone: message.phoneNumber },
      "Received media without command",
    );

    // Get user to check if they have a team
    const user = await userService.findOrCreate(message.phoneNumber);

    if (user.teams.length === 0) {
      await evolutionApi.sendText({
        to: message.from,
        text: "📎 Received your file!\n\nTo save media, you need to be in a team first.\n\n• !team create <name> - Create a team\n• !join <code> - Join a team",
      });
      return;
    }

    const team = user.teams[0]!;

    // Auto-create a todo from the media (especially images)
    if (message.media?.url) {
      const mediaType = message.media.type;
      const emoji = attachmentService.getMediaEmoji(
        message.media.mimetype ?? mediaType,
      );

      // Generate a title based on media type
      let title = "Media item";
      if (mediaType === "image") {
        title = "Image note";
      } else if (mediaType === "document") {
        title = message.media.filename ?? "Document";
      } else if (mediaType === "audio") {
        title = "Voice note";
      } else if (mediaType === "video") {
        title = "Video note";
      }

      // Create the todo
      const todo = await todoService.create({
        teamId: team.teamId,
        title,
        createdById: user.id,
      });

      // Create the attachment
      await attachmentService.create({
        todoId: todo.id,
        mediaUrl: message.media.url,
        mediaType: message.media.mimetype ?? mediaType,
        filename: message.media.filename,
      });

      logger.info(
        {
          todoId: todo.id,
          displayId: todo.displayId,
          mediaType,
          phone: message.phoneNumber,
        },
        "Auto-created todo from media",
      );

      await evolutionApi.sendText({
        to: message.from,
        text: `${emoji} Created todo #${todo.displayId}: "${title}"\n\n📎 Attachment saved!\n\n*Tips:*\n• !edit ${todo.displayId} <new title> - Rename it\n• !attach ${todo.displayId} - Add more files\n• !view ${todo.displayId} - See details`,
      });
    } else {
      // No URL in media, can't save it
      await evolutionApi.sendText({
        to: message.from,
        text: "📎 Received your file, but couldn't save it.\n\nTry sending it again or use:\n• !add <title> - Add a todo\n• !attach <#> - Attach to existing todo",
      });
    }
  }

  private async handleNaturalLanguage(message: ParsedMessage): Promise<void> {
    const text = message.text?.toLowerCase() ?? "";
    logger.debug(
      { text: text.substring(0, 50), phone: message.phoneNumber },
      "Received natural language message",
    );

    // If message has media with caption, create a todo using caption as title
    if (message.media?.url && message.text) {
      const user = await userService.findOrCreate(message.phoneNumber);

      if (user.teams.length > 0) {
        const team = user.teams[0]!;
        const emoji = attachmentService.getMediaEmoji(
          message.media.mimetype ?? message.media.type,
        );

        // Use the caption as the todo title
        const todo = await todoService.create({
          teamId: team.teamId,
          title: message.text,
          createdById: user.id,
        });

        // Create the attachment
        await attachmentService.create({
          todoId: todo.id,
          mediaUrl: message.media.url,
          mediaType: message.media.mimetype ?? message.media.type,
          filename: message.media.filename,
        });

        logger.info(
          {
            todoId: todo.id,
            displayId: todo.displayId,
            title: message.text,
            phone: message.phoneNumber,
          },
          "Created todo from media with caption",
        );

        await evolutionApi.sendText({
          to: message.from,
          text: `${emoji} Created todo #${todo.displayId}: "${message.text}"\n\n📎 Attachment saved!\n\n*Tips:*\n• !view ${todo.displayId} - See details\n• !done ${todo.displayId} - Mark complete`,
        });
        return;
      }
    }

    // TODO: Implement AI handler (Issue #22, #23)
    // For now, try to suggest commands based on content

    let suggestion = "";

    // Check for common intents
    if (
      text.includes("add") ||
      text.includes("create") ||
      text.includes("new") ||
      text.includes("todo")
    ) {
      suggestion = "\n\n💡 Try: *!add <your task>*";
    } else if (
      text.includes("list") ||
      text.includes("show") ||
      text.includes("todos")
    ) {
      suggestion = "\n\n💡 Try: *!list*";
    } else if (text.includes("done") || text.includes("complete")) {
      suggestion = "\n\n💡 Try: *!done <#>*";
    } else if (text.includes("delete") || text.includes("remove")) {
      suggestion = "\n\n💡 Try: *!delete <#>*";
    } else if (
      text.includes("team") ||
      text.includes("join") ||
      text.includes("create")
    ) {
      suggestion = "\n\n💡 Try: *!team create <name>* or *!join <code>*";
    } else if (
      text.includes("hi") ||
      text.includes("hello") ||
      text.includes("hey")
    ) {
      await evolutionApi.sendText({
        to: message.from,
        text: "👋 Hello! I'm your Todo Bot.\n\nType *!help* to see what I can do, or try *!menu* for quick actions.",
      });
      return;
    }

    await evolutionApi.sendText({
      to: message.from,
      text: `I didn't understand that message.${suggestion}\n\nCommands start with *!*\n\nQuick commands:\n• !add <task> - Add a todo\n• !list - View todos\n• !help - All commands\n• !menu - Quick actions`,
    });
  }

  private async sendErrorMessage(message: ParsedMessage): Promise<void> {
    try {
      await evolutionApi.sendText({
        to: message.from,
        text: "❌ Something went wrong. Please try again.\n\nIf this continues, type *!help* for assistance.",
      });
    } catch (sendError) {
      logger.error({ sendError }, "Failed to send error message to user");
    }
  }
}

export const messageRouter = new MessageRouter();
