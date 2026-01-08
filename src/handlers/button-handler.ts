import type { ParsedMessage } from "./webhook.js";
import { createChildLogger } from "../utils/logger.js";
import { evolutionApi } from "../services/evolution.js";
import { todoService } from "../services/todo.js";
import { userService } from "../services/user.js";

const logger = createChildLogger("button-handler");

class ButtonHandler {
  async handle(message: ParsedMessage): Promise<void> {
    const buttonId = message.buttonResponse?.buttonId;
    if (!buttonId) {
      logger.warn("Button response without buttonId");
      return;
    }

    logger.debug({ buttonId }, "Handling button response");

    const [action, ...params] = buttonId.split("_");
    const param = params.join("_");

    const user = await userService.findOrCreate(message.phoneNumber);

    switch (action) {
      case "done":
        await this.handleDone(message, param, user);
        break;

      case "remind":
        await this.handleRemind(message, param);
        break;

      case "view":
        await this.handleView(message, param, user);
        break;

      case "delete":
        await this.handleDelete(message, param, user);
        break;

      case "menu":
        await this.handleMenuAction(message, param, user);
        break;

      case "list":
        // Handle pagination buttons: list_page_mine_all_page:2
        if (params[0] === "page") {
          await this.handleListPagination(
            message,
            params.slice(1).join("_"),
            user,
          );
        }
        break;

      default:
        logger.warn({ action }, "Unknown button action");
    }
  }

  async handleList(message: ParsedMessage): Promise<void> {
    const rowId = message.listResponse?.rowId;
    if (!rowId) {
      logger.warn("List response without rowId");
      return;
    }

    logger.debug({ rowId }, "Handling list response");

    // Handle list selections (similar to button handling)
    const [action, ...params] = rowId.split("_");
    const param = params.join("_");

    const user = await userService.findOrCreate(message.phoneNumber);

    switch (action) {
      case "todo":
        await this.handleView(message, param, user);
        break;

      default:
        logger.warn({ action }, "Unknown list action");
    }
  }

  private async handleDone(
    message: ParsedMessage,
    todoId: string,
    user: Awaited<ReturnType<typeof userService.findOrCreate>>,
  ): Promise<void> {
    if (user.teams.length === 0) {
      await evolutionApi.sendText({
        to: message.from,
        text: "You're not in any team.",
      });
      return;
    }

    const todo = await todoService.markCompleteById(todoId);
    if (!todo) {
      await evolutionApi.sendText({
        to: message.from,
        text: "Todo not found.",
      });
      return;
    }

    await evolutionApi.sendText({
      to: message.from,
      text: `✅ Todo #${todo.displayId} completed: ${todo.title}`,
    });
  }

  private async handleRemind(
    message: ParsedMessage,
    _todoId: string, // Will be used when reminders are implemented (Issue #12)
  ): Promise<void> {
    // TODO: Implement reminder prompt (Issue #12)
    await evolutionApi.sendText({
      to: message.from,
      text: "Reminders coming soon!\n\nUse: !remind <#> <time>",
    });
  }

  private async handleView(
    message: ParsedMessage,
    todoId: string,
    _user: Awaited<ReturnType<typeof userService.findOrCreate>>, // Available for permission checks
  ): Promise<void> {
    const todo = await todoService.getById(todoId);
    if (!todo) {
      await evolutionApi.sendText({
        to: message.from,
        text: "Todo not found.",
      });
      return;
    }

    const details = [
      `📝 *Todo #${todo.displayId}*`,
      "",
      `*Title:* ${todo.title}`,
      `*Status:* ${todo.status === "completed" ? "✅ Completed" : "⏳ Pending"}`,
      `*Priority:* ${getPriorityEmoji(todo.priority)} ${capitalize(todo.priority)}`,
      todo.category ? `*Category:* @${todo.category}` : null,
      todo.assignedTo
        ? `*Assigned to:* ${todo.assignedTo.name ?? todo.assignedTo.phoneNumber}`
        : null,
      todo.dueDate ? `*Due:* ${formatDate(todo.dueDate)}` : null,
    ]
      .filter(Boolean)
      .join("\n");

    if (todo.status === "pending") {
      await evolutionApi.sendButtons({
        to: message.from,
        text: details,
        buttons: [
          { buttonId: `done_${todo.id}`, buttonText: "Mark Done" },
          { buttonId: `remind_${todo.id}`, buttonText: "Set Reminder" },
          { buttonId: `delete_${todo.id}`, buttonText: "Delete" },
        ],
      });
    } else {
      await evolutionApi.sendText({
        to: message.from,
        text: details,
      });
    }
  }

  private async handleDelete(
    message: ParsedMessage,
    todoId: string,
    user: Awaited<ReturnType<typeof userService.findOrCreate>>,
  ): Promise<void> {
    if (user.teams.length === 0) {
      await evolutionApi.sendText({
        to: message.from,
        text: "You're not in any team.",
      });
      return;
    }

    const todo = await todoService.softDeleteById(todoId);
    if (!todo) {
      await evolutionApi.sendText({
        to: message.from,
        text: "Todo not found.",
      });
      return;
    }

    await evolutionApi.sendText({
      to: message.from,
      text: `🗑️ Todo #${todo.displayId} deleted: ${todo.title}`,
    });
  }

  private async handleListPagination(
    message: ParsedMessage,
    filterString: string,
    user: Awaited<ReturnType<typeof userService.findOrCreate>>,
  ): Promise<void> {
    if (user.teams.length === 0) {
      await evolutionApi.sendText({
        to: message.from,
        text: "You're not in any team.",
      });
      return;
    }

    // Parse filter string: mine_all_@category_page:2
    const parts = filterString.split("_");
    const showMine = parts.includes("mine");
    const showAll = parts.includes("all");
    const showDone = parts.includes("done");
    const categoryPart = parts.find((p) => p.startsWith("@"));
    const category = categoryPart?.slice(1);
    const pagePart = parts.find((p) => p.startsWith("page:"));
    const page = pagePart ? parseInt(pagePart.slice(5), 10) : 1;

    const PAGE_SIZE = 10;
    const offset = (page - 1) * PAGE_SIZE;
    const team = user.teams[0]!;

    // Determine status filter
    let status: "pending" | "completed" | undefined;
    if (showAll) {
      status = undefined;
    } else if (showDone) {
      status = "completed";
    } else {
      status = "pending";
    }

    const filterOptions: Parameters<typeof todoService.list>[0] = {
      teamId: team.teamId,
      status,
      category,
      limit: PAGE_SIZE + 1,
      offset,
    };

    if (showMine) {
      filterOptions.assignedToId = user.id;
    }

    const todos = await todoService.list(filterOptions);
    const hasMore = todos.length > PAGE_SIZE;
    const displayTodos = hasMore ? todos.slice(0, PAGE_SIZE) : todos;

    if (displayTodos.length === 0) {
      await evolutionApi.sendText({
        to: message.from,
        text: "No more todos to show.",
      });
      return;
    }

    // Build list header
    let headerText = "📋 *";
    if (showMine) headerText += "My ";
    if (showAll) headerText += "All ";
    else if (showDone) headerText += "Completed ";
    else headerText += "Pending ";
    headerText += `Todos* (${team.teamName})`;

    const todoList = displayTodos
      .map((t, i) => {
        const idx = offset + i + 1;
        const statusIcon =
          t.status === "completed" ? "✅" : getPriorityEmoji(t.priority);
        const dueDateStr = t.dueDate ? ` 📅${formatShortDate(t.dueDate)}` : "";
        return `${idx}. ${statusIcon} #${t.displayId} ${t.title}${t.category ? ` @${t.category}` : ""}${dueDateStr}`;
      })
      .join("\n");

    const pageInfo = `\nPage ${page}${hasMore ? " • More available" : ""}`;

    // Build pagination buttons
    const buttons: Array<{ buttonId: string; buttonText: string }> = [];

    if (page > 1) {
      const prevParts: string[] = [];
      if (showMine) prevParts.push("mine");
      if (showAll) prevParts.push("all");
      if (showDone) prevParts.push("done");
      if (category) prevParts.push(`@${category}`);
      prevParts.push(`page:${page - 1}`);
      buttons.push({
        buttonId: `list_page_${prevParts.join("_")}`,
        buttonText: "⬅️ Previous",
      });
    }

    if (hasMore) {
      const nextParts: string[] = [];
      if (showMine) nextParts.push("mine");
      if (showAll) nextParts.push("all");
      if (showDone) nextParts.push("done");
      if (category) nextParts.push(`@${category}`);
      nextParts.push(`page:${page + 1}`);
      buttons.push({
        buttonId: `list_page_${nextParts.join("_")}`,
        buttonText: "➡️ Next",
      });
    }

    const fullText = `${headerText}\n\n${todoList}${pageInfo}\n\nUse !view <#> for details`;

    if (buttons.length > 0) {
      await evolutionApi.sendButtons({
        to: message.from,
        text: fullText,
        buttons,
      });
    } else {
      await evolutionApi.sendText({
        to: message.from,
        text: fullText,
      });
    }
  }

  private async handleMenuAction(
    message: ParsedMessage,
    action: string,
    user: Awaited<ReturnType<typeof userService.findOrCreate>>,
  ): Promise<void> {
    switch (action) {
      case "list": {
        // Trigger list command
        if (user.teams.length === 0) {
          await evolutionApi.sendText({
            to: message.from,
            text: "You're not in any team yet.\n\nCreate one: !team create <name>\nOr join one: !join <code>",
          });
          return;
        }

        const team = user.teams[0]!;
        const todos = await todoService.list({
          teamId: team.teamId,
          status: "pending",
          limit: 10,
        });

        if (todos.length === 0) {
          await evolutionApi.sendText({
            to: message.from,
            text: "No pending todos. Add one with !add <title>",
          });
        } else {
          const todoList = todos
            .map(
              (t, i) =>
                `${i + 1}. ${getPriorityEmoji(t.priority)} #${t.displayId} ${t.title}`,
            )
            .join("\n");

          await evolutionApi.sendText({
            to: message.from,
            text: `📋 *Pending Todos* (${team.teamName})\n\n${todoList}`,
          });
        }
        break;
      }

      case "add":
        await evolutionApi.sendText({
          to: message.from,
          text: "To add a todo, send:\n\n!add <title> [@category] [!high/!low]\n\nExample: !add Buy groceries @shopping !high",
        });
        break;

      case "help": {
        const helpText = `📚 *WhatsApp Todo Bot*

*Todo Commands*
!add <title> - Add a todo
!list - List pending todos
!done <#> - Mark todo complete
!delete <#> - Delete a todo
!view <#> - View todo details

*Team Commands*
!team create <name> - Create team
!team list - List your teams
!join <code> - Join a team

Type !menu for quick actions`;

        await evolutionApi.sendText({
          to: message.from,
          text: helpText,
        });
        break;
      }

      default:
        logger.warn({ action }, "Unknown menu action");
    }
  }
}

function getPriorityEmoji(priority: string): string {
  switch (priority) {
    case "high":
      return "🔴";
    case "low":
      return "🟢";
    default:
      return "🟡";
  }
}

function capitalize(str: string): string {
  return str.charAt(0).toUpperCase() + str.slice(1);
}

function formatDate(date: Date): string {
  return date.toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
}

function formatShortDate(date: Date): string {
  const now = new Date();
  const diff = date.getTime() - now.getTime();
  const days = Math.ceil(diff / (1000 * 60 * 60 * 24));

  if (days === 0) return "Today";
  if (days === 1) return "Tomorrow";
  if (days === -1) return "Yesterday";
  if (days > 0 && days <= 7) return `${days}d`;

  return date.toLocaleDateString("en-US", { month: "short", day: "numeric" });
}

export const buttonHandler = new ButtonHandler();
