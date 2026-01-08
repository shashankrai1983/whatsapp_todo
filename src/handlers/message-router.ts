import type { ParsedMessage } from "./webhook.js";
import { commandHandler } from "./command-handler.js";
import { buttonHandler } from "./button-handler.js";
import { createChildLogger } from "../utils/logger.js";
import { userService } from "../services/user.js";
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
    // TODO: Implement media handling (Issue #11)
    // For now, prompt user on how to use media
    await evolutionApi.sendText({
      to: message.from,
      text: "📎 Received your file!\n\nMedia attachments coming soon.\n\nFor now, you can:\n• !add <title> - Add a todo\n• !list - View your todos\n• !help - See all commands",
    });
  }

  private async handleNaturalLanguage(message: ParsedMessage): Promise<void> {
    const text = message.text?.toLowerCase() ?? "";
    logger.debug(
      { text: text.substring(0, 50), phone: message.phoneNumber },
      "Received natural language message",
    );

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
