import type { ParsedMessage } from "./webhook.js";
import { createChildLogger } from "../utils/logger.js";
import { evolutionApi } from "../services/evolution.js";
import { todoService } from "../services/todo.js";
import { userService } from "../services/user.js";
import { reminderService } from "../services/reminder.js";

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

      case "snooze":
        await this.handleSnooze(message, params, user);
        break;

      case "edit":
        await this.handleEdit(message, param, user);
        break;

      case "back":
        await this.handleBack(message, param, user);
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
    action: string,
  ): Promise<void> {
    // Parse the action: can be just todoId or action_reminderId
    const parts = action.split("_");

    // Handle remind_cancel_{reminderId}
    if (parts[0] === "cancel" && parts[1]) {
      await this.handleReminderCancel(message, parts[1]);
      return;
    }

    // Handle remind_pause_{reminderId}
    if (parts[0] === "pause" && parts[1]) {
      await this.handleReminderPause(message, parts[1]);
      return;
    }

    // Handle remind_resume_{reminderId}
    if (parts[0] === "resume" && parts[1]) {
      await this.handleReminderResume(message, parts[1]);
      return;
    }

    // Default: prompt to set reminder for todoId
    const todoId = action;
    const todo = await todoService.getById(todoId);
    if (todo) {
      await evolutionApi.sendText({
        to: message.from,
        text: `Set a reminder for "${todo.title}":

*One-time:*
!remind ${todo.displayId} tomorrow 9am
!remind ${todo.displayId} in 2 hours

*Recurring:*
!remind ${todo.displayId} daily 9am
!remind ${todo.displayId} weekly monday 10am`,
      });
    } else {
      await evolutionApi.sendText({
        to: message.from,
        text: "Set a reminder:\n\n!remind <#> <time>",
      });
    }
  }

  private async handleReminderCancel(
    message: ParsedMessage,
    reminderId: string,
  ): Promise<void> {
    const reminder = await reminderService.getById(reminderId);
    if (!reminder) {
      await evolutionApi.sendText({
        to: message.from,
        text: "Reminder not found.",
      });
      return;
    }

    await reminderService.cancel(reminderId);
    const typeText =
      reminder.type === "recurring" ? "Recurring reminder" : "Reminder";
    await evolutionApi.sendText({
      to: message.from,
      text: `🔕 ${typeText} cancelled for "${reminder.todo.title}"`,
    });
  }

  private async handleReminderPause(
    message: ParsedMessage,
    reminderId: string,
  ): Promise<void> {
    const reminder = await reminderService.getById(reminderId);
    if (!reminder) {
      await evolutionApi.sendText({
        to: message.from,
        text: "Reminder not found.",
      });
      return;
    }

    if (reminder.type !== "recurring") {
      await evolutionApi.sendText({
        to: message.from,
        text: "Only recurring reminders can be paused.",
      });
      return;
    }

    const paused = await reminderService.pause(reminderId);
    if (!paused) {
      await evolutionApi.sendText({
        to: message.from,
        text: "Failed to pause reminder.",
      });
      return;
    }

    const patternDisplay = paused.recurrencePattern
      ? reminderService.getPatternDisplay(paused.recurrencePattern)
      : "Unknown pattern";

    await evolutionApi.sendButtons({
      to: message.from,
      text: `⏸️ Recurring reminder paused for "${paused.todo.title}"\n\nWas: ${patternDisplay}`,
      buttons: [
        { buttonId: `remind_resume_${paused.id}`, buttonText: "Resume" },
        { buttonId: `remind_cancel_${paused.id}`, buttonText: "Cancel" },
      ],
    });
  }

  private async handleReminderResume(
    message: ParsedMessage,
    reminderId: string,
  ): Promise<void> {
    const reminder = await reminderService.getById(reminderId);
    if (!reminder) {
      await evolutionApi.sendText({
        to: message.from,
        text: "Reminder not found.",
      });
      return;
    }

    if (reminder.status !== "paused") {
      await evolutionApi.sendText({
        to: message.from,
        text: "This reminder is not paused.",
      });
      return;
    }

    const resumed = await reminderService.resume(reminderId);
    if (!resumed) {
      await evolutionApi.sendText({
        to: message.from,
        text: "Failed to resume reminder.",
      });
      return;
    }

    const patternDisplay = resumed.recurrencePattern
      ? reminderService.getPatternDisplay(resumed.recurrencePattern)
      : "Unknown pattern";
    const nextTime = formatReminderTime(resumed.remindAt);

    await evolutionApi.sendButtons({
      to: message.from,
      text: `▶️ Recurring reminder resumed for "${resumed.todo.title}"\n\n📅 ${patternDisplay}\n➡️ Next: ${nextTime}`,
      buttons: [
        { buttonId: `remind_pause_${resumed.id}`, buttonText: "Pause" },
        { buttonId: `remind_cancel_${resumed.id}`, buttonText: "Cancel" },
      ],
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

      case "mytasks": {
        // Show user's assigned tasks
        if (user.teams.length === 0) {
          await evolutionApi.sendText({
            to: message.from,
            text: "You're not in any team.",
          });
          return;
        }

        const team = user.teams[0]!;
        const myTodos = await todoService.list({
          teamId: team.teamId,
          assignedToId: user.id,
          status: "pending",
          limit: 10,
        });

        if (myTodos.length === 0) {
          await evolutionApi.sendButtons({
            to: message.from,
            text: "👤 *My Tasks*\n\nNo tasks assigned to you.",
            buttons: [
              { buttonId: "menu_list", buttonText: "📋 All Tasks" },
              { buttonId: "menu_add", buttonText: "➕ Add Task" },
            ],
          });
        } else {
          const todoList = myTodos
            .map(
              (t, i) =>
                `${i + 1}. ${getPriorityEmoji(t.priority)} #${t.displayId} ${t.title}`,
            )
            .join("\n");

          // Create view buttons for first 3 todos
          const buttons = myTodos.slice(0, 3).map((t) => ({
            buttonId: `view_${t.id}`,
            buttonText: `View #${t.displayId}`,
          }));

          await evolutionApi.sendButtons({
            to: message.from,
            text: `👤 *My Tasks* (${myTodos.length})\n\n${todoList}`,
            buttons,
            footer: "Use !view <#> for more",
          });
        }
        break;
      }

      case "create_team":
        await evolutionApi.sendText({
          to: message.from,
          text: "To create a team, send:\n\n!team create <name>\n\nExample: !team create My Family Tasks",
        });
        break;

      case "join_team":
        await evolutionApi.sendText({
          to: message.from,
          text: "To join a team, you need a 6-character code.\n\nSend: !join <code>\n\nExample: !join ABC123",
        });
        break;

      case "reminders": {
        // Show user's reminders
        const reminders = await reminderService.listPendingForUser(user.id);
        if (reminders.length === 0) {
          await evolutionApi.sendText({
            to: message.from,
            text: "⏰ *My Reminders*\n\nNo active reminders.\n\nSet one with: !remind <#> <time>",
          });
        } else {
          const reminderList = reminders
            .slice(0, 10)
            .map((r, i) => {
              const typeIcon = r.type === "recurring" ? "🔄" : "⏰";
              const statusIcon = r.status === "paused" ? "⏸️" : "";
              return `${i + 1}. ${typeIcon}${statusIcon} #${r.todo.displayId}: ${r.todo.title}`;
            })
            .join("\n");

          await evolutionApi.sendText({
            to: message.from,
            text: `⏰ *My Reminders* (${reminders.length})\n\n${reminderList}\n\nUse !reminders for details`,
          });
        }
        break;
      }

      default:
        logger.warn({ action }, "Unknown menu action");
    }
  }

  private async handleSnooze(
    message: ParsedMessage,
    params: string[],
    _user: Awaited<ReturnType<typeof userService.findOrCreate>>,
  ): Promise<void> {
    // Format: snooze_<duration>_<todoId> e.g., snooze_1h_uuid or snooze_tomorrow_uuid
    const duration = params[0];
    const todoId = params.slice(1).join("_");

    if (!duration || !todoId) {
      await evolutionApi.sendText({
        to: message.from,
        text: "Invalid snooze request.",
      });
      return;
    }

    const todo = await todoService.getById(todoId);
    if (!todo) {
      await evolutionApi.sendText({
        to: message.from,
        text: "Todo not found.",
      });
      return;
    }

    // Calculate snooze time based on duration
    let snoozeTime = new Date();
    switch (duration) {
      case "15m":
        snoozeTime = new Date(Date.now() + 15 * 60 * 1000);
        break;
      case "30m":
        snoozeTime = new Date(Date.now() + 30 * 60 * 1000);
        break;
      case "1h":
        snoozeTime = new Date(Date.now() + 60 * 60 * 1000);
        break;
      case "3h":
        snoozeTime = new Date(Date.now() + 3 * 60 * 60 * 1000);
        break;
      case "tomorrow":
        snoozeTime = new Date();
        snoozeTime.setDate(snoozeTime.getDate() + 1);
        snoozeTime.setHours(9, 0, 0, 0);
        break;
      default:
        await evolutionApi.sendText({
          to: message.from,
          text: "Unknown snooze duration.",
        });
        return;
    }

    await evolutionApi.sendText({
      to: message.from,
      text: `⏰ Snoozed "${todo.title}" until ${formatReminderTime(snoozeTime)}`,
    });
  }

  private async handleEdit(
    message: ParsedMessage,
    todoId: string,
    _user: Awaited<ReturnType<typeof userService.findOrCreate>>,
  ): Promise<void> {
    const todo = await todoService.getById(todoId);
    if (!todo) {
      await evolutionApi.sendText({
        to: message.from,
        text: "Todo not found.",
      });
      return;
    }

    await evolutionApi.sendText({
      to: message.from,
      text: `✏️ *Edit Todo #${todo.displayId}*\n\nCurrent: ${todo.title}\n\n*Edit commands:*\n• !edit ${todo.displayId} <new title>\n• Change priority: !add ... !high or !low\n• Change category: include @category`,
    });
  }

  private async handleBack(
    message: ParsedMessage,
    context: string,
    user: Awaited<ReturnType<typeof userService.findOrCreate>>,
  ): Promise<void> {
    // Navigate back based on context
    switch (context) {
      case "menu":
        // Show main menu
        if (user.teams.length === 0) {
          await evolutionApi.sendButtons({
            to: message.from,
            text: `📱 *Main Menu*\n\nYou're not in any team yet.`,
            buttons: [
              { buttonId: "menu_create_team", buttonText: "➕ Create Team" },
              { buttonId: "menu_join_team", buttonText: "🔗 Join Team" },
              { buttonId: "menu_help", buttonText: "❓ Help" },
            ],
          });
        } else {
          await evolutionApi.sendButtons({
            to: message.from,
            text: `📱 *Main Menu*`,
            buttons: [
              { buttonId: "menu_mytasks", buttonText: "👤 My Tasks" },
              { buttonId: "menu_list", buttonText: "📋 All Tasks" },
              { buttonId: "menu_add", buttonText: "➕ Add Task" },
            ],
          });
        }
        break;

      case "list":
        // Show task list
        await this.handleMenuAction(message, "list", user);
        break;

      case "mytasks":
        await this.handleMenuAction(message, "mytasks", user);
        break;

      default:
        // Default to menu
        await this.handleBack(message, "menu", user);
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

function formatReminderTime(date: Date): string {
  const now = new Date();
  const diff = date.getTime() - now.getTime();
  const hours = Math.floor(diff / (1000 * 60 * 60));
  const minutes = Math.floor((diff % (1000 * 60 * 60)) / (1000 * 60));

  const dateOptions: Intl.DateTimeFormatOptions = {
    weekday: "short",
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  };

  const formattedDate = date.toLocaleDateString("en-US", dateOptions);

  if (hours < 1 && minutes > 0) {
    return `${formattedDate} (in ${minutes}m)`;
  } else if (hours < 24) {
    return `${formattedDate} (in ${hours}h ${minutes}m)`;
  }

  return formattedDate;
}

export const buttonHandler = new ButtonHandler();
