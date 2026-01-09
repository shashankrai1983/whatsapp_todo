import type { ParsedMessage } from "./webhook.js";
import { createChildLogger } from "../utils/logger.js";
import { evolutionApi } from "../services/evolution.js";
import { userService } from "../services/user.js";
import { todoService } from "../services/todo.js";
import { teamService } from "../services/team.js";
import { reminderService } from "../services/reminder.js";
import { attachmentService } from "../services/attachment.js";
import { onboardingHandler } from "./onboarding-handler.js";
import * as chrono from "chrono-node";
import {
  parseRecurrencePattern,
  calculateNextOccurrence,
  formatRecurrencePattern,
  serializePattern,
} from "../utils/recurrence.js";

const logger = createChildLogger("command-handler");

const PAGE_SIZE = 10;

interface CommandContext {
  message: ParsedMessage;
  command: string;
  args: string[];
  rawArgs: string;
  user: Awaited<ReturnType<typeof userService.findOrCreate>>;
}

type CommandFunction = (ctx: CommandContext) => Promise<void>;

const commands: Record<string, CommandFunction> = {
  // Todo commands
  add: handleAdd,
  list: handleList,
  done: handleDone,
  delete: handleDelete,
  edit: handleEdit,
  view: handleView,
  attach: handleAttach,
  attachments: handleAttachments,

  // Assignment commands
  assign: handleAssign,
  unassign: handleUnassign,
  my: handleMy,
  assigned: handleAssigned,

  // Team commands
  team: handleTeam,
  join: handleJoin,

  // Reminder commands
  remind: handleRemind,
  reminders: handleReminders,
  recurring: handleRecurring,
  snooze: handleSnooze,

  // AI commands
  find: handleFind,
  search: handleSearch,
  recall: handleRecall,

  // System commands
  help: handleHelp,
  menu: handleMenu,
  settings: handleSettings,
  tutorial: handleTutorial,
};

class CommandHandler {
  async handle(message: ParsedMessage): Promise<void> {
    const text = message.text ?? "";
    const parts = text.slice(1).split(/\s+/);
    const command = parts[0]?.toLowerCase() ?? "";
    const args = parts.slice(1);
    const rawArgs = text.slice(command.length + 2);

    const user = await userService.findOrCreate(message.phoneNumber);

    const ctx: CommandContext = {
      message,
      command,
      args,
      rawArgs,
      user,
    };

    logger.debug({ command, args, userId: user.id }, "Processing command");

    const handler = commands[command];
    if (handler) {
      try {
        await handler(ctx);
      } catch (error) {
        logger.error({ error, command }, "Command handler error");
        await evolutionApi.sendText({
          to: message.from,
          text: "⚠️ Something went wrong processing your command. Please try again.",
        });
      }
    } else {
      await sendUnknownCommand(ctx);
    }
  }
}

// === Todo Commands ===

async function handleAdd(ctx: CommandContext): Promise<void> {
  const { message, rawArgs, user } = ctx;

  if (!rawArgs.trim()) {
    await evolutionApi.sendText({
      to: message.from,
      text: "Please provide a todo title.\n\nUsage: !add <title> [@category] [!priority]",
    });
    return;
  }

  // Check if user has a team
  if (user.teams.length === 0) {
    await evolutionApi.sendText({
      to: message.from,
      text: "You're not in any team yet.\n\nCreate one: !team create <name>\nOr join one: !join <code>",
    });
    return;
  }

  // Parse todo from raw args
  const parsed = parseTodoInput(rawArgs);

  // Use first team by default (or parse team from input in future)
  const team = user.teams[0]!;

  const todo = await todoService.create({
    teamId: team.teamId,
    title: parsed.title,
    category: parsed.category,
    priority: parsed.priority,
    createdById: user.id,
    dueDate: parsed.dueDate,
  });

  await evolutionApi.sendButtons({
    to: message.from,
    text: `✅ Todo #${todo.displayId} added: ${todo.title}${parsed.category ? `\n📁 Category: ${parsed.category}` : ""}${parsed.priority !== "medium" ? `\n${getPriorityEmoji(parsed.priority)} Priority: ${capitalize(parsed.priority)}` : ""}`,
    buttons: [
      { buttonId: `done_${todo.id}`, buttonText: "Mark Done" },
      { buttonId: `remind_${todo.id}`, buttonText: "Set Reminder" },
      { buttonId: `view_${todo.id}`, buttonText: "View Details" },
    ],
  });
}

async function handleList(ctx: CommandContext): Promise<void> {
  const { message, args, user } = ctx;

  if (user.teams.length === 0) {
    await evolutionApi.sendText({
      to: message.from,
      text: "You're not in any team yet.\n\nCreate one: !team create <name>\nOr join one: !join <code>",
    });
    return;
  }

  const team = user.teams[0]!;

  // Parse args: !list [mine|all|done] [@category] [page:N]
  const showMine = args.includes("mine");
  const showAll = args.includes("all");
  const showDone = args.includes("done");
  const category = args.find((a) => a.startsWith("@"))?.slice(1);
  const pageArg = args.find((a) => a.startsWith("page:"));
  const page = pageArg ? parseInt(pageArg.slice(5), 10) : 1;
  const offset = (page - 1) * PAGE_SIZE;

  // Determine status filter
  let status: "pending" | "completed" | undefined;
  if (showAll) {
    status = undefined; // Show all statuses
  } else if (showDone) {
    status = "completed";
  } else {
    status = "pending";
  }

  // Build filter options
  const filterOptions: Parameters<typeof todoService.list>[0] = {
    teamId: team.teamId,
    status,
    category,
    limit: PAGE_SIZE + 1, // Fetch one extra to check if more exist
    offset,
  };

  // Filter by assignee if !list mine
  if (showMine) {
    filterOptions.assignedToId = user.id;
  }

  const todos = await todoService.list(filterOptions);

  // Check if there are more pages
  const hasMore = todos.length > PAGE_SIZE;
  const displayTodos = hasMore ? todos.slice(0, PAGE_SIZE) : todos;

  if (displayTodos.length === 0) {
    const noTodosMessage = showMine
      ? "No todos assigned to you."
      : status === "pending"
        ? "No pending todos. Add one with !add <title>"
        : status === "completed"
          ? "No completed todos yet."
          : "No todos found.";
    await evolutionApi.sendText({
      to: message.from,
      text: noTodosMessage,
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
    .map((t) => {
      const statusIcon =
        t.status === "completed" ? "✅" : getPriorityEmoji(t.priority);
      const dueDateStr = t.dueDate ? ` 📅${formatShortDate(t.dueDate)}` : "";
      return `${statusIcon} *#${t.displayId}* ${t.title}${t.category ? ` @${t.category}` : ""}${t.assignedTo ? ` 👤${t.assignedTo.name ?? t.assignedTo.phoneNumber}` : ""}${dueDateStr}`;
    })
    .join("\n");

  // Build pagination info
  const pageInfo = `\nPage ${page}${hasMore ? " • More available" : ""}`;

  // Build buttons for pagination
  const buttons: Array<{ buttonId: string; buttonText: string }> = [];

  if (page > 1) {
    const prevFilter = buildListFilter({
      showMine,
      showAll,
      showDone,
      category,
      page: page - 1,
    });
    buttons.push({
      buttonId: `list_page_${prevFilter}`,
      buttonText: "⬅️ Previous",
    });
  }

  if (hasMore) {
    const nextFilter = buildListFilter({
      showMine,
      showAll,
      showDone,
      category,
      page: page + 1,
    });
    buttons.push({
      buttonId: `list_page_${nextFilter}`,
      buttonText: "➡️ Next",
    });
  }

  const fullText = `${headerText}\n\n${todoList}${pageInfo}`;

  // Build navigation hints for pagination
  const navHints: string[] = [];
  if (page > 1) {
    navHints.push(`• !list page:${page - 1} - Previous page`);
  }
  if (hasMore) {
    navHints.push(`• !list page:${page + 1} - Next page`);
  }
  const navText =
    navHints.length > 0 ? `\n\n*Navigation:*\n${navHints.join("\n")}` : "";

  // Always use plain text for maximum compatibility (WhatsApp Business doesn't render buttons)
  await evolutionApi.sendText({
    to: message.from,
    text: `${fullText}\n\nUse !view <#> for details\nUse !done <#> to complete${navText}`,
  });
}

// Helper to build list filter string for pagination buttons
function buildListFilter(opts: {
  showMine: boolean;
  showAll: boolean;
  showDone: boolean;
  category?: string;
  page: number;
}): string {
  const parts: string[] = [];
  if (opts.showMine) parts.push("mine");
  if (opts.showAll) parts.push("all");
  if (opts.showDone) parts.push("done");
  if (opts.category) parts.push(`@${opts.category}`);
  parts.push(`page:${opts.page}`);
  return parts.join("_");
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

async function handleDone(ctx: CommandContext): Promise<void> {
  const { message, args, user } = ctx;

  const todoRef = args[0];
  if (!todoRef) {
    await evolutionApi.sendText({
      to: message.from,
      text: "Please specify a todo number.\n\nUsage: !done <#>",
    });
    return;
  }

  const displayId = parseInt(todoRef.replace("#", ""), 10);
  if (isNaN(displayId)) {
    await evolutionApi.sendText({
      to: message.from,
      text: "Invalid todo number.",
    });
    return;
  }

  const team = user.teams[0];
  if (!team) {
    await evolutionApi.sendText({
      to: message.from,
      text: "You're not in any team.",
    });
    return;
  }

  const todo = await todoService.markComplete(team.teamId, displayId);
  if (!todo) {
    await evolutionApi.sendText({
      to: message.from,
      text: `Todo #${displayId} not found.`,
    });
    return;
  }

  await evolutionApi.sendText({
    to: message.from,
    text: `✅ Todo #${displayId} completed: ${todo.title}`,
  });
}

async function handleDelete(ctx: CommandContext): Promise<void> {
  const { message, args, user } = ctx;

  const todoRef = args[0];
  if (!todoRef) {
    await evolutionApi.sendText({
      to: message.from,
      text: "Please specify a todo number.\n\nUsage: !delete <#>",
    });
    return;
  }

  const displayId = parseInt(todoRef.replace("#", ""), 10);
  if (isNaN(displayId)) {
    await evolutionApi.sendText({
      to: message.from,
      text: "Invalid todo number.",
    });
    return;
  }

  const team = user.teams[0];
  if (!team) {
    await evolutionApi.sendText({
      to: message.from,
      text: "You're not in any team.",
    });
    return;
  }

  const todo = await todoService.softDelete(team.teamId, displayId);
  if (!todo) {
    await evolutionApi.sendText({
      to: message.from,
      text: `Todo #${displayId} not found.`,
    });
    return;
  }

  await evolutionApi.sendText({
    to: message.from,
    text: `🗑️ Todo #${displayId} deleted: ${todo.title}`,
  });
}

async function handleEdit(ctx: CommandContext): Promise<void> {
  const { message, args, user } = ctx;

  const todoRef = args[0];
  if (!todoRef || args.length < 2) {
    await evolutionApi.sendText({
      to: message.from,
      text: "Please specify a todo number and new title.\n\nUsage: !edit <#> <new title>",
    });
    return;
  }

  const displayId = parseInt(todoRef.replace("#", ""), 10);
  if (isNaN(displayId)) {
    await evolutionApi.sendText({
      to: message.from,
      text: "Invalid todo number.",
    });
    return;
  }

  const team = user.teams[0];
  if (!team) {
    await evolutionApi.sendText({
      to: message.from,
      text: "You're not in any team.",
    });
    return;
  }

  const newTitle = args.slice(1).join(" ");
  const todo = await todoService.updateTitle(team.teamId, displayId, newTitle);
  if (!todo) {
    await evolutionApi.sendText({
      to: message.from,
      text: `Todo #${displayId} not found.`,
    });
    return;
  }

  await evolutionApi.sendText({
    to: message.from,
    text: `✏️ Todo #${displayId} updated: ${todo.title}`,
  });
}

async function handleView(ctx: CommandContext): Promise<void> {
  const { message, args, user } = ctx;

  const todoRef = args[0];
  if (!todoRef) {
    await evolutionApi.sendText({
      to: message.from,
      text: "Please specify a todo number.\n\nUsage: !view <#>",
    });
    return;
  }

  const displayId = parseInt(todoRef.replace("#", ""), 10);
  if (isNaN(displayId)) {
    await evolutionApi.sendText({
      to: message.from,
      text: "Invalid todo number.",
    });
    return;
  }

  const team = user.teams[0];
  if (!team) {
    await evolutionApi.sendText({
      to: message.from,
      text: "You're not in any team.",
    });
    return;
  }

  const todo = await todoService.getByDisplayId(team.teamId, displayId);
  if (!todo) {
    await evolutionApi.sendText({
      to: message.from,
      text: `Todo #${displayId} not found.`,
    });
    return;
  }

  // Get attachment count
  const attachmentCount = await attachmentService.countByTodoId(todo.id);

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
    attachmentCount > 0
      ? `*Attachments:* 📎 ${attachmentCount} file${attachmentCount > 1 ? "s" : ""}`
      : null,
    "",
    `Created by ${todo.createdBy.name ?? todo.createdBy.phoneNumber}`,
    `on ${formatDate(todo.createdAt)}`,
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

// === Attachment Commands ===

async function handleAttach(ctx: CommandContext): Promise<void> {
  const { message, args, user } = ctx;

  const team = user.teams[0];
  if (!team) {
    await evolutionApi.sendText({
      to: message.from,
      text: "You're not in any team.",
    });
    return;
  }

  const todoRef = args[0];
  if (!todoRef) {
    await evolutionApi.sendText({
      to: message.from,
      text: "Please specify a todo number.\n\nUsage:\n• Reply to an image/file with: !attach <#>\n• Send media with caption: !attach <#>",
    });
    return;
  }

  const displayId = parseInt(todoRef.replace("#", ""), 10);
  if (isNaN(displayId)) {
    await evolutionApi.sendText({
      to: message.from,
      text: "Invalid todo number.",
    });
    return;
  }

  // Find the todo
  const todo = await todoService.getByDisplayId(team.teamId, displayId);
  if (!todo) {
    await evolutionApi.sendText({
      to: message.from,
      text: `Todo #${displayId} not found.`,
    });
    return;
  }

  // Check if there's media attached to this message
  if (!message.media || !message.media.url) {
    await evolutionApi.sendText({
      to: message.from,
      text: `No media found in your message.\n\n*To attach media to #${displayId}:*\n• Send an image/file with caption: !attach ${displayId}\n• Or reply to an image/file with: !attach ${displayId}`,
    });
    return;
  }

  // Create the attachment
  const attachment = await attachmentService.create({
    todoId: todo.id,
    mediaUrl: message.media.url,
    mediaType: message.media.mimetype ?? message.media.type,
    filename: message.media.filename,
  });

  const emoji = attachmentService.getMediaEmoji(attachment.mediaType);
  const sizeStr = attachment.fileSize
    ? ` (${attachmentService.formatFileSize(attachment.fileSize)})`
    : "";
  const nameStr = attachment.filename ? ` ${attachment.filename}` : "";

  // Get total attachment count for this todo
  const count = await attachmentService.countByTodoId(todo.id);

  await evolutionApi.sendText({
    to: message.from,
    text: `${emoji} Attached to #${displayId} "${todo.title}"${nameStr}${sizeStr}\n\n📎 Total attachments: ${count}\n\nView with: !attachments ${displayId}`,
  });
}

async function handleAttachments(ctx: CommandContext): Promise<void> {
  const { message, args, user } = ctx;

  const team = user.teams[0];
  if (!team) {
    await evolutionApi.sendText({
      to: message.from,
      text: "You're not in any team.",
    });
    return;
  }

  const todoRef = args[0];
  if (!todoRef) {
    await evolutionApi.sendText({
      to: message.from,
      text: "Please specify a todo number.\n\nUsage: !attachments <#>",
    });
    return;
  }

  const displayId = parseInt(todoRef.replace("#", ""), 10);
  if (isNaN(displayId)) {
    await evolutionApi.sendText({
      to: message.from,
      text: "Invalid todo number.",
    });
    return;
  }

  // Find the todo
  const todo = await todoService.getByDisplayId(team.teamId, displayId);
  if (!todo) {
    await evolutionApi.sendText({
      to: message.from,
      text: `Todo #${displayId} not found.`,
    });
    return;
  }

  // Get attachments for this todo
  const attachments = await attachmentService.getByTodoId(todo.id);

  if (attachments.length === 0) {
    await evolutionApi.sendText({
      to: message.from,
      text: `📎 No attachments for #${displayId} "${todo.title}"\n\n*To attach media:*\nSend an image/file with caption: !attach ${displayId}`,
    });
    return;
  }

  const attachmentList = attachments
    .map((a, i) => {
      const emoji = attachmentService.getMediaEmoji(a.mediaType);
      const sizeStr = a.fileSize
        ? ` (${attachmentService.formatFileSize(a.fileSize)})`
        : "";
      const nameStr = a.filename ?? a.mediaType.split("/")[1] ?? "file";
      const dateStr = a.createdAt.toLocaleDateString("en-US", {
        month: "short",
        day: "numeric",
      });
      return `${i + 1}. ${emoji} ${nameStr}${sizeStr} - ${dateStr}`;
    })
    .join("\n");

  await evolutionApi.sendText({
    to: message.from,
    text: `📎 *Attachments for #${displayId}* "${todo.title}"\n\n${attachmentList}\n\nTotal: ${attachments.length} file${attachments.length > 1 ? "s" : ""}`,
  });
}

// === Assignment Commands ===

async function handleAssign(ctx: CommandContext): Promise<void> {
  const { message, args, user } = ctx;

  if (args.length < 2) {
    await evolutionApi.sendText({
      to: message.from,
      text: "Please specify a todo number and assignee.\n\nUsage:\n!assign <#> <phone> - Assign by phone\n!assign <#> @name - Assign by name\n!assign <#> me - Assign to yourself",
    });
    return;
  }

  const team = user.teams[0];
  if (!team) {
    await evolutionApi.sendText({
      to: message.from,
      text: "You're not in any team.",
    });
    return;
  }

  const displayId = parseInt(args[0]!.replace("#", ""), 10);
  if (isNaN(displayId)) {
    await evolutionApi.sendText({
      to: message.from,
      text: "Invalid todo number.",
    });
    return;
  }

  const assigneeArg = args.slice(1).join(" ");

  // Find the assignee
  let assigneeId: string;
  let assigneeName: string;

  if (assigneeArg.toLowerCase() === "me") {
    // Assign to self
    assigneeId = user.id;
    assigneeName = "yourself";
  } else if (assigneeArg.startsWith("@")) {
    // Assign by name
    const namePart = assigneeArg.slice(1);
    const matches = await teamService.findMembersByName(team.teamId, namePart);

    if (matches.length === 0) {
      await evolutionApi.sendText({
        to: message.from,
        text: `No team member found matching "@${namePart}".`,
      });
      return;
    }

    if (matches.length > 1) {
      const matchList = matches
        .map((m, i) => `${i + 1}. ${m.name ?? "Unknown"} (${m.phoneNumber})`)
        .join("\n");
      await evolutionApi.sendText({
        to: message.from,
        text: `❓ Multiple matches for "@${namePart}":\n\n${matchList}\n\nUse the full name or phone number.`,
      });
      return;
    }

    assigneeId = matches[0]!.userId;
    assigneeName = matches[0]!.name ?? matches[0]!.phoneNumber;
  } else {
    // Assign by phone number
    const member = await teamService.findMemberByPhone(
      team.teamId,
      assigneeArg,
    );

    if (!member) {
      await evolutionApi.sendText({
        to: message.from,
        text: `❌ ${assigneeArg} is not a team member.\n\nInvite them first or assign to existing members.`,
      });
      return;
    }

    assigneeId = member.userId;
    assigneeName = member.name ?? member.phoneNumber;
  }

  // Perform the assignment
  const result = await todoService.assignTo(team.teamId, displayId, assigneeId);

  if (!result) {
    await evolutionApi.sendText({
      to: message.from,
      text: `Todo #${displayId} not found.`,
    });
    return;
  }

  const { todo, previousAssignee } = result;
  const isReassign = previousAssignee && previousAssignee.id !== assigneeId;

  // Notify the assigner
  if (isReassign) {
    const prevName = previousAssignee.name ?? previousAssignee.phoneNumber;
    await evolutionApi.sendButtons({
      to: message.from,
      text: `✅ "${todo.title}" reassigned from ${prevName} to ${assigneeName}`,
      buttons: [
        { buttonId: `view_${todo.id}`, buttonText: "View Todo" },
        { buttonId: `unassign_${todo.id}`, buttonText: "Unassign" },
      ],
    });

    // Notify the previous assignee (if not self)
    if (previousAssignee.id !== user.id) {
      await evolutionApi.sendText({
        to: `${previousAssignee.phoneNumber}@s.whatsapp.net`,
        text: `📤 Task reassigned to someone else:\n"${todo.title}" → Now with ${assigneeName}`,
      });
    }
  } else {
    const selfAssign = assigneeId === user.id;
    await evolutionApi.sendButtons({
      to: message.from,
      text: `✅ "${todo.title}" assigned to ${selfAssign ? "yourself" : assigneeName}`,
      buttons: [
        { buttonId: `view_${todo.id}`, buttonText: "View Todo" },
        { buttonId: `done_${todo.id}`, buttonText: "Mark Done" },
      ],
    });
  }

  // Notify the new assignee (if not self and not already notified as assigner)
  if (assigneeId !== user.id) {
    const priorityEmoji = getPriorityEmoji(todo.priority);
    const assignerName = user.name ?? user.phoneNumber;

    await evolutionApi.sendButtons({
      to: `${todo.assignedTo!.phoneNumber}@s.whatsapp.net`,
      text: `📌 New task assigned to you!\n\n"${todo.title}"\n${priorityEmoji} Priority: ${capitalize(todo.priority)}${todo.category ? `\n📁 Category: @${todo.category}` : ""}${todo.dueDate ? `\n📅 Due: ${formatDate(todo.dueDate)}` : ""}\n👤 Assigned by: ${assignerName}`,
      buttons: [
        { buttonId: `done_${todo.id}`, buttonText: "Mark Done" },
        { buttonId: `view_${todo.id}`, buttonText: "View Details" },
      ],
    });
  }
}

async function handleUnassign(ctx: CommandContext): Promise<void> {
  const { message, args, user } = ctx;

  const todoRef = args[0];
  if (!todoRef) {
    await evolutionApi.sendText({
      to: message.from,
      text: "Please specify a todo number.\n\nUsage: !unassign <#>",
    });
    return;
  }

  const team = user.teams[0];
  if (!team) {
    await evolutionApi.sendText({
      to: message.from,
      text: "You're not in any team.",
    });
    return;
  }

  const displayId = parseInt(todoRef.replace("#", ""), 10);
  if (isNaN(displayId)) {
    await evolutionApi.sendText({
      to: message.from,
      text: "Invalid todo number.",
    });
    return;
  }

  const result = await todoService.unassign(team.teamId, displayId);

  if (!result) {
    await evolutionApi.sendText({
      to: message.from,
      text: `Todo #${displayId} not found.`,
    });
    return;
  }

  const { todo, previousAssignee } = result;

  if (!previousAssignee) {
    await evolutionApi.sendText({
      to: message.from,
      text: `Todo #${displayId} was already unassigned.`,
    });
    return;
  }

  await evolutionApi.sendButtons({
    to: message.from,
    text: `✅ "${todo.title}" is now unassigned.\nAny team member can pick it up.`,
    buttons: [
      { buttonId: `assign_me_${todo.id}`, buttonText: "Assign to Me" },
      { buttonId: `view_${todo.id}`, buttonText: "View Todo" },
    ],
  });

  // Notify the previous assignee if not the current user
  if (previousAssignee.id !== user.id) {
    const unassignerName = user.name ?? user.phoneNumber;
    await evolutionApi.sendText({
      to: `${previousAssignee.phoneNumber}@s.whatsapp.net`,
      text: `📤 Task unassigned by ${unassignerName}:\n"${todo.title}"\n\nThis task is now available for anyone to pick up.`,
    });
  }
}

async function handleMy(ctx: CommandContext): Promise<void> {
  const { message, user } = ctx;

  if (user.teams.length === 0) {
    await evolutionApi.sendText({
      to: message.from,
      text: "You're not in any team yet.\n\nCreate one: !team create <name>",
    });
    return;
  }

  const team = user.teams[0]!;

  const todos = await todoService.list({
    teamId: team.teamId,
    status: "pending",
    assignedToId: user.id,
  });

  if (todos.length === 0) {
    await evolutionApi.sendText({
      to: message.from,
      text: "No todos assigned to you.\n\nUse !list to see all team todos.",
    });
    return;
  }

  const todoList = todos
    .map((t) => {
      const priorityEmoji = getPriorityEmoji(t.priority);
      const dueDateStr = t.dueDate ? ` 📅${formatShortDate(t.dueDate)}` : "";
      const creatorName = t.createdBy.name ?? t.createdBy.phoneNumber;
      return `${priorityEmoji} #${t.displayId} ${t.title}${t.category ? ` @${t.category}` : ""}${dueDateStr}\n   From: ${creatorName}`;
    })
    .join("\n\n");

  await evolutionApi.sendText({
    to: message.from,
    text: `📋 *Your Assigned Todos* (${todos.length})\n\n${todoList}\n\nUse !done <#> to complete`,
  });
}

async function handleAssigned(ctx: CommandContext): Promise<void> {
  const { message, user } = ctx;

  if (user.teams.length === 0) {
    await evolutionApi.sendText({
      to: message.from,
      text: "You're not in any team yet.",
    });
    return;
  }

  const team = user.teams[0]!;
  const groupedTodos = await todoService.listGroupedByAssignee(team.teamId);
  const teamMembers = await teamService.getTeamMembers(team.teamId);

  if (groupedTodos.size === 0) {
    await evolutionApi.sendText({
      to: message.from,
      text: "No pending todos in the team.",
    });
    return;
  }

  // Build the grouped list
  const lines: string[] = [`📋 *Assigned Todos* (${team.teamName})\n`];

  // First show assigned todos by member
  for (const [assigneeId, todos] of groupedTodos) {
    if (assigneeId === null) continue; // Handle unassigned separately

    const member = teamMembers.find((m) => m.userId === assigneeId);
    const memberName = member?.name ?? member?.phoneNumber ?? "Unknown";
    const isYou = assigneeId === user.id;

    lines.push(
      `👤 *${memberName}*${isYou ? " (You)" : ""} (${todos.length} task${todos.length > 1 ? "s" : ""})`,
    );

    for (const todo of todos.slice(0, 3)) {
      lines.push(
        `   ${getPriorityEmoji(todo.priority)} #${todo.displayId} ${todo.title}`,
      );
    }

    if (todos.length > 3) {
      lines.push(`   ... and ${todos.length - 3} more`);
    }

    lines.push("");
  }

  // Show unassigned todos
  const unassignedTodos = groupedTodos.get(null) ?? [];
  if (unassignedTodos.length > 0) {
    lines.push(
      `👤 *Unassigned* (${unassignedTodos.length} task${unassignedTodos.length > 1 ? "s" : ""})`,
    );

    for (const todo of unassignedTodos.slice(0, 3)) {
      lines.push(
        `   ${getPriorityEmoji(todo.priority)} #${todo.displayId} ${todo.title}`,
      );
    }

    if (unassignedTodos.length > 3) {
      lines.push(`   ... and ${unassignedTodos.length - 3} more`);
    }
  }

  await evolutionApi.sendButtons({
    to: message.from,
    text: lines.join("\n"),
    buttons: [
      { buttonId: "list_mine", buttonText: "My Tasks" },
      { buttonId: "list_all", buttonText: "All Todos" },
    ],
  });
}

// === Team Commands ===

async function handleTeam(ctx: CommandContext): Promise<void> {
  const { message, args, user } = ctx;

  const subcommand = args[0]?.toLowerCase();

  switch (subcommand) {
    case "create": {
      const teamName = args.slice(1).join(" ");
      if (!teamName) {
        await evolutionApi.sendText({
          to: message.from,
          text: "Please provide a team name.\n\nUsage: !team create <name>",
        });
        return;
      }

      const team = await teamService.create(teamName, user.id);
      await evolutionApi.sendText({
        to: message.from,
        text: `🎉 Team "${team.name}" created!\n\nJoin code: *${team.joinCode}*\nShare this code to invite others.`,
      });
      break;
    }

    case "invite": {
      const phone = args[1];
      if (!phone) {
        await evolutionApi.sendText({
          to: message.from,
          text: "Please provide a phone number.\n\nUsage: !team invite <phone>\n\nExample: !team invite 919876543210",
        });
        return;
      }

      // Check if user has a team
      if (user.teams.length === 0) {
        await evolutionApi.sendText({
          to: message.from,
          text: "You're not in any team yet.\n\nCreate one first: !team create <name>",
        });
        return;
      }

      // Normalize phone number - remove +, spaces, dashes
      const normalizedPhone = phone.replace(/[\s+\-()]/g, "");

      // Validate phone number (should be digits only, 10-15 digits)
      if (!/^\d{10,15}$/.test(normalizedPhone)) {
        await evolutionApi.sendText({
          to: message.from,
          text: "Invalid phone number format.\n\nPlease use format: 919876543210\n(Country code + number, no spaces or symbols)",
        });
        return;
      }

      // Check if trying to invite self
      if (normalizedPhone === user.phoneNumber) {
        await evolutionApi.sendText({
          to: message.from,
          text: "You can't invite yourself! 😄",
        });
        return;
      }

      const team = user.teams[0]!;
      const inviterName = user.name ?? user.phoneNumber;
      const inviteeJid = `${normalizedPhone}@s.whatsapp.net`;

      // Send invitation message to the invitee
      try {
        await evolutionApi.sendText({
          to: inviteeJid,
          text: `👋 *Team Invitation*

${inviterName} has invited you to join their team "*${team.teamName}*" on WhatsApp Todo Bot!

To join, simply reply with:
*!join ${team.joinCode}*

Once you join, you'll be able to:
• Create and manage shared todos
• Assign tasks to team members
• Set reminders and track progress

If you haven't used this bot before, send *!help* to get started.`,
        });

        // Confirm to the inviter
        await evolutionApi.sendText({
          to: message.from,
          text: `✅ Invitation sent to ${normalizedPhone}!\n\nThey'll receive a message with your team's join code.\n\n*Join code:* ${team.joinCode}`,
        });

        logger.info(
          { teamId: team.teamId, inviter: user.id, invitee: normalizedPhone },
          "Team invitation sent",
        );
      } catch (error) {
        logger.error(
          { error, phone: normalizedPhone },
          "Failed to send invite",
        );
        await evolutionApi.sendText({
          to: message.from,
          text: `⚠️ Couldn't send invitation to ${normalizedPhone}.\n\nYou can share the join code manually:\n*${team.joinCode}*`,
        });
      }
      break;
    }

    case "list": {
      if (user.teams.length === 0) {
        await evolutionApi.sendText({
          to: message.from,
          text: "You're not in any teams.\n\nCreate one: !team create <name>",
        });
        return;
      }

      const teamList = user.teams
        .map((t, i) => `${i + 1}. ${t.teamName} (${t.role})`)
        .join("\n");

      await evolutionApi.sendText({
        to: message.from,
        text: `👥 *Your Teams*\n\n${teamList}`,
      });
      break;
    }

    default:
      await evolutionApi.sendText({
        to: message.from,
        text: "Team commands:\n\n!team create <name> - Create a team\n!team list - List your teams\n!team invite <phone> - Invite someone",
      });
  }
}

async function handleJoin(ctx: CommandContext): Promise<void> {
  const { message, args, user } = ctx;

  const joinCode = args[0]?.toUpperCase();
  if (!joinCode) {
    await evolutionApi.sendText({
      to: message.from,
      text: "Please provide a join code.\n\nUsage: !join <code>",
    });
    return;
  }

  const result = await teamService.joinByCode(joinCode, user.id);
  if (!result) {
    await evolutionApi.sendText({
      to: message.from,
      text: "Invalid or expired join code.",
    });
    return;
  }

  await evolutionApi.sendText({
    to: message.from,
    text: `🎉 You've joined "${result.teamName}"!\n\nUse !list to see todos.`,
  });
}

// === Reminder Commands ===

async function handleRemind(ctx: CommandContext): Promise<void> {
  const { message, args, user } = ctx;

  if (args.length === 0) {
    await evolutionApi.sendText({
      to: message.from,
      text: `Set a reminder for a todo.

*One-time:*
!remind <#> <time>

*Recurring:*
!remind <#> daily <time>
!remind <#> weekly <day> <time>
!remind <#> monthly <date> <time>
!remind <#> weekdays <time>

*Manage:*
!remind cancel <#>
!remind pause <#>
!remind resume <#>

*Examples:*
!remind 1 tomorrow 9am
!remind 1 daily 9am
!remind 1 weekly monday 10am
!remind 1 monthly 1st 9am`,
    });
    return;
  }

  const team = user.teams[0];
  if (!team) {
    await evolutionApi.sendText({
      to: message.from,
      text: "You're not in any team.",
    });
    return;
  }

  const subCommand = args[0]?.toLowerCase();

  // Handle !remind cancel <#>
  if (subCommand === "cancel") {
    const todoRef = args[1];
    if (!todoRef) {
      await evolutionApi.sendText({
        to: message.from,
        text: "Please specify a todo number.\n\nUsage: !remind cancel <#>",
      });
      return;
    }

    const displayId = parseInt(todoRef.replace("#", ""), 10);
    if (isNaN(displayId)) {
      await evolutionApi.sendText({
        to: message.from,
        text: "Invalid todo number.",
      });
      return;
    }

    // Find and cancel any reminder for this todo (one-time or recurring)
    const reminder =
      (await reminderService.getByTodoDisplayId(
        team.teamId,
        displayId,
        user.id,
      )) ??
      (await reminderService.getRecurringByTodoDisplayId(
        team.teamId,
        displayId,
        user.id,
      ));

    if (!reminder) {
      await evolutionApi.sendText({
        to: message.from,
        text: `No pending reminder found for todo #${displayId}.`,
      });
      return;
    }

    await reminderService.cancel(reminder.id);
    const typeText =
      reminder.type === "recurring" ? "Recurring reminder" : "Reminder";
    await evolutionApi.sendText({
      to: message.from,
      text: `🔕 ${typeText} cancelled for #${displayId} "${reminder.todo.title}"`,
    });
    return;
  }

  // Handle !remind pause <#>
  if (subCommand === "pause") {
    const todoRef = args[1];
    if (!todoRef) {
      await evolutionApi.sendText({
        to: message.from,
        text: "Please specify a todo number.\n\nUsage: !remind pause <#>",
      });
      return;
    }

    const displayId = parseInt(todoRef.replace("#", ""), 10);
    if (isNaN(displayId)) {
      await evolutionApi.sendText({
        to: message.from,
        text: "Invalid todo number.",
      });
      return;
    }

    // Find recurring reminder for this todo
    const reminder = await reminderService.getRecurringByTodoDisplayId(
      team.teamId,
      displayId,
      user.id,
    );

    if (!reminder) {
      await evolutionApi.sendText({
        to: message.from,
        text: `No recurring reminder found for todo #${displayId}.`,
      });
      return;
    }

    if (reminder.status === "paused") {
      await evolutionApi.sendText({
        to: message.from,
        text: `Recurring reminder for #${displayId} is already paused.\n\nResume with: !remind resume ${displayId}`,
      });
      return;
    }

    const paused = await reminderService.pause(reminder.id);
    if (!paused) {
      await evolutionApi.sendText({
        to: message.from,
        text: "Failed to pause reminder.",
      });
      return;
    }

    const patternDisplay = reminder.recurrencePattern
      ? reminderService.getPatternDisplay(reminder.recurrencePattern)
      : "Unknown pattern";

    await evolutionApi.sendButtons({
      to: message.from,
      text: `⏸️ Recurring reminder paused for "${reminder.todo.title}"\n\nWas: ${patternDisplay}\n\nResume anytime with !remind resume ${displayId}`,
      buttons: [
        { buttonId: `remind_resume_${reminder.id}`, buttonText: "Resume" },
        {
          buttonId: `remind_cancel_${reminder.id}`,
          buttonText: "Cancel Permanently",
        },
      ],
    });
    return;
  }

  // Handle !remind resume <#>
  if (subCommand === "resume") {
    const todoRef = args[1];
    if (!todoRef) {
      await evolutionApi.sendText({
        to: message.from,
        text: "Please specify a todo number.\n\nUsage: !remind resume <#>",
      });
      return;
    }

    const displayId = parseInt(todoRef.replace("#", ""), 10);
    if (isNaN(displayId)) {
      await evolutionApi.sendText({
        to: message.from,
        text: "Invalid todo number.",
      });
      return;
    }

    // Find paused recurring reminder for this todo
    const reminder = await reminderService.getRecurringByTodoDisplayId(
      team.teamId,
      displayId,
      user.id,
    );

    if (!reminder) {
      await evolutionApi.sendText({
        to: message.from,
        text: `No recurring reminder found for todo #${displayId}.`,
      });
      return;
    }

    if (reminder.status !== "paused") {
      await evolutionApi.sendText({
        to: message.from,
        text: `Recurring reminder for #${displayId} is not paused.`,
      });
      return;
    }

    const resumed = await reminderService.resume(reminder.id);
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
    return;
  }

  // Handle !remind <#> <time or pattern>
  const todoRef = args[0];
  const patternOrTimeText = args.slice(1).join(" ");

  if (!todoRef || !patternOrTimeText) {
    await evolutionApi.sendText({
      to: message.from,
      text: "Please specify a todo number and time.\n\nUsage: !remind <#> <time>\n\nExamples:\n!remind 1 tomorrow 9am\n!remind 1 daily 9am",
    });
    return;
  }

  const displayId = parseInt(todoRef.replace("#", ""), 10);
  if (isNaN(displayId)) {
    await evolutionApi.sendText({
      to: message.from,
      text: "Invalid todo number.",
    });
    return;
  }

  // Find the todo
  const todo = await todoService.getByDisplayId(team.teamId, displayId);
  if (!todo) {
    await evolutionApi.sendText({
      to: message.from,
      text: `Todo #${displayId} not found.`,
    });
    return;
  }

  // Check if this is a recurring pattern
  const recurrencePattern = parseRecurrencePattern(patternOrTimeText);

  if (recurrencePattern) {
    // Create recurring reminder
    const nextOccurrence = calculateNextOccurrence(recurrencePattern);
    const serializedPattern = serializePattern(recurrencePattern);

    // Cancel any existing reminder for this todo
    const existingReminder = await reminderService.getByTodoDisplayId(
      team.teamId,
      displayId,
      user.id,
    );
    const existingRecurring = await reminderService.getRecurringByTodoDisplayId(
      team.teamId,
      displayId,
      user.id,
    );

    if (existingReminder) {
      await reminderService.cancel(existingReminder.id);
    }
    if (existingRecurring) {
      await reminderService.cancel(existingRecurring.id);
    }

    // Create the recurring reminder
    const reminder = await reminderService.create({
      todoId: todo.id,
      userId: user.id,
      remindAt: nextOccurrence,
      type: "recurring",
      recurrencePattern: serializedPattern,
    });

    const patternDisplay = formatRecurrencePattern(recurrencePattern);
    const nextTimeDisplay = formatReminderTime(nextOccurrence);

    await evolutionApi.sendButtons({
      to: message.from,
      text: `🔁 Recurring reminder set for "${todo.title}"\n\n📅 ${patternDisplay}\n➡️ Next: ${nextTimeDisplay}`,
      buttons: [
        { buttonId: `remind_pause_${reminder.id}`, buttonText: "Pause" },
        { buttonId: `remind_cancel_${reminder.id}`, buttonText: "Cancel" },
      ],
    });
    return;
  }

  // Not a recurring pattern, try one-time reminder with chrono
  const chronoResults = chrono.parse(patternOrTimeText, new Date(), {
    forwardDate: true,
  });
  const firstResult = chronoResults[0];

  if (!firstResult) {
    await evolutionApi.sendText({
      to: message.from,
      text: `Couldn't understand "${patternOrTimeText}".

*One-time:*
• tomorrow 9am
• in 2 hours
• friday 5pm

*Recurring:*
• daily 9am
• weekly monday 10am
• monthly 1st 9am
• weekdays 9am`,
    });
    return;
  }

  const remindAt = firstResult.start.date();

  // Validate the time is in the future
  if (remindAt.getTime() <= Date.now()) {
    await evolutionApi.sendText({
      to: message.from,
      text: "⚠️ Reminder time must be in the future.\n\nTry something like:\n• in 30 minutes\n• tomorrow 9am",
    });
    return;
  }

  // Check if reminder already exists for this todo
  const existingReminder = await reminderService.getByTodoDisplayId(
    team.teamId,
    displayId,
    user.id,
  );

  if (existingReminder) {
    // Cancel the existing one and create new
    await reminderService.cancel(existingReminder.id);
  }

  // Create the reminder
  const reminder = await reminderService.create({
    todoId: todo.id,
    userId: user.id,
    remindAt,
    type: "one_time",
  });

  const formattedTime = formatReminderTime(remindAt);

  await evolutionApi.sendButtons({
    to: message.from,
    text: `⏰ Reminder set for #${displayId} "${todo.title}"\n\n📅 ${formattedTime}${existingReminder ? "\n\n(Previous reminder was replaced)" : ""}`,
    buttons: [
      {
        buttonId: `remind_cancel_${reminder.id}`,
        buttonText: "Cancel Reminder",
      },
      { buttonId: `view_${todo.id}`, buttonText: "View Todo" },
    ],
  });
}

async function handleReminders(ctx: CommandContext): Promise<void> {
  const { message, user } = ctx;

  if (user.teams.length === 0) {
    await evolutionApi.sendText({
      to: message.from,
      text: "You're not in any team yet.",
    });
    return;
  }

  const reminders = await reminderService.listPendingForUser(user.id);

  if (reminders.length === 0) {
    await evolutionApi.sendText({
      to: message.from,
      text: "No pending reminders.\n\nSet one with: !remind <#> <time>",
    });
    return;
  }

  const reminderList = reminders
    .map((r) => {
      const formattedTime = formatReminderTime(r.remindAt);
      const priorityEmoji = getPriorityEmoji(r.todo.priority);
      return `${priorityEmoji} #${r.todo.displayId} ${r.todo.title}\n   ⏰ ${formattedTime}${r.snoozeCount > 0 ? ` (snoozed ${r.snoozeCount}x)` : ""}`;
    })
    .join("\n\n");

  await evolutionApi.sendText({
    to: message.from,
    text: `⏰ *Your Reminders* (${reminders.length})\n\n${reminderList}\n\nUse !remind cancel <#> to cancel\nUse !snooze <#> <duration> to snooze`,
  });
}

async function handleRecurring(ctx: CommandContext): Promise<void> {
  const { message, user } = ctx;

  if (user.teams.length === 0) {
    await evolutionApi.sendText({
      to: message.from,
      text: "You're not in any team yet.",
    });
    return;
  }

  const recurringReminders = await reminderService.listRecurringForUser(
    user.id,
  );

  if (recurringReminders.length === 0) {
    await evolutionApi.sendText({
      to: message.from,
      text: `No recurring reminders set.

Set one with:
!remind <#> daily 9am
!remind <#> weekly monday 10am
!remind <#> monthly 1st 9am
!remind <#> weekdays 9am`,
    });
    return;
  }

  const reminderList = recurringReminders
    .map((r) => {
      const priorityEmoji = getPriorityEmoji(r.todo.priority);
      const patternDisplay = r.recurrencePattern
        ? reminderService.getPatternDisplay(r.recurrencePattern)
        : "Unknown pattern";
      const statusIcon = r.status === "paused" ? "⏸️" : "🔁";
      const nextTime =
        r.status === "pending" ? ` | ➡️ ${formatShortDate(r.remindAt)}` : "";

      return `${priorityEmoji} #${r.todo.displayId} "${r.todo.title}"\n   ${statusIcon} ${patternDisplay}${nextTime}`;
    })
    .join("\n\n");

  await evolutionApi.sendText({
    to: message.from,
    text: `🔁 *Recurring Reminders* (${recurringReminders.length})

${reminderList}

Manage:
!remind pause <#> - Pause
!remind resume <#> - Resume
!remind cancel <#> - Cancel`,
  });
}

async function handleSnooze(ctx: CommandContext): Promise<void> {
  const { message, args, user } = ctx;

  if (args.length === 0) {
    await evolutionApi.sendText({
      to: message.from,
      text: "Snooze a reminder.\n\nUsage:\n!snooze <#> <duration>\n\nPresets:\n• 1h - 1 hour\n• 3h - 3 hours\n• tomorrow - Tomorrow 9am\n\nOr use natural language:\n• !snooze 1 in 2 hours\n• !snooze 3 friday 5pm",
    });
    return;
  }

  const team = user.teams[0];
  if (!team) {
    await evolutionApi.sendText({
      to: message.from,
      text: "You're not in any team.",
    });
    return;
  }

  const todoRef = args[0];
  const durationText = args.slice(1).join(" ").toLowerCase();

  if (!todoRef) {
    await evolutionApi.sendText({
      to: message.from,
      text: "Please specify a todo number.\n\nUsage: !snooze <#> <duration>",
    });
    return;
  }

  const displayId = parseInt(todoRef.replace("#", ""), 10);
  if (isNaN(displayId)) {
    await evolutionApi.sendText({
      to: message.from,
      text: "Invalid todo number.",
    });
    return;
  }

  // Find the reminder
  const reminder = await reminderService.getByTodoDisplayId(
    team.teamId,
    displayId,
    user.id,
  );

  if (!reminder) {
    await evolutionApi.sendText({
      to: message.from,
      text: `No pending reminder found for todo #${displayId}.`,
    });
    return;
  }

  // If no duration provided, show options
  if (!durationText) {
    await evolutionApi.sendButtons({
      to: message.from,
      text: `Snooze reminder for #${displayId} "${reminder.todo.title}"?`,
      buttons: [
        { buttonId: `snooze_1h_${reminder.id}`, buttonText: "1 hour" },
        { buttonId: `snooze_3h_${reminder.id}`, buttonText: "3 hours" },
        {
          buttonId: `snooze_tomorrow_${reminder.id}`,
          buttonText: "Tomorrow 9am",
        },
      ],
    });
    return;
  }

  // Parse duration
  let snoozeUntil: Date;

  // Handle preset durations
  if (durationText === "1h" || durationText === "1 hour") {
    snoozeUntil = new Date(Date.now() + 60 * 60 * 1000);
  } else if (durationText === "3h" || durationText === "3 hours") {
    snoozeUntil = new Date(Date.now() + 3 * 60 * 60 * 1000);
  } else if (durationText === "tomorrow") {
    // Tomorrow at 9am
    snoozeUntil = new Date();
    snoozeUntil.setDate(snoozeUntil.getDate() + 1);
    snoozeUntil.setHours(9, 0, 0, 0);
  } else {
    // Try natural language parsing
    const chronoResults = chrono.parse(durationText, new Date(), {
      forwardDate: true,
    });
    const firstResult = chronoResults[0];

    if (!firstResult) {
      await evolutionApi.sendText({
        to: message.from,
        text: `Couldn't understand "${durationText}".\n\nUse presets: 1h, 3h, tomorrow\n\nOr try: "in 2 hours", "friday 5pm"`,
      });
      return;
    }

    snoozeUntil = firstResult.start.date();
  }

  // Validate snooze time is in the future
  if (snoozeUntil.getTime() <= Date.now()) {
    await evolutionApi.sendText({
      to: message.from,
      text: "⚠️ Snooze time must be in the future.",
    });
    return;
  }

  // Perform the snooze
  const updated = await reminderService.snooze(reminder.id, snoozeUntil);

  if (!updated) {
    await evolutionApi.sendText({
      to: message.from,
      text: "Failed to snooze reminder.",
    });
    return;
  }

  const formattedTime = formatReminderTime(snoozeUntil);

  await evolutionApi.sendButtons({
    to: message.from,
    text: `😴 Reminder snoozed for #${displayId} "${reminder.todo.title}"\n\n⏰ New time: ${formattedTime}${updated.snoozeCount > 1 ? `\n\n(Snoozed ${updated.snoozeCount} times)` : ""}`,
    buttons: [
      {
        buttonId: `remind_cancel_${updated.id}`,
        buttonText: "Cancel Reminder",
      },
      { buttonId: `view_${reminder.todo.id}`, buttonText: "View Todo" },
    ],
  });
}

// === AI Commands (Stubs) ===

async function handleFind(ctx: CommandContext): Promise<void> {
  // TODO: Implement semantic search (Issue #22)
  await evolutionApi.sendText({
    to: ctx.message.from,
    text: "AI search coming soon!\n\nUsage: !find <query>",
  });
}

async function handleSearch(ctx: CommandContext): Promise<void> {
  await evolutionApi.sendText({
    to: ctx.message.from,
    text: "AI search coming soon!",
  });
}

async function handleRecall(ctx: CommandContext): Promise<void> {
  await evolutionApi.sendText({
    to: ctx.message.from,
    text: "Knowledge base recall coming soon!",
  });
}

// === System Commands ===

// Help topics content
const helpTopics: Record<string, { title: string; content: string }> = {
  todos: {
    title: "Todo Commands",
    content: `*Creating & Managing Todos*

!add <title> - Add a new todo
  Examples:
  • !add Buy groceries
  • !add Meeting tomorrow @work !high
  • !add Call mom next Friday

!list - List pending todos
!list done - List completed todos
!list all - List all todos

!done <#> - Mark todo as complete
  Example: !done 3

!delete <#> - Delete a todo
  Example: !delete 5

!edit <#> <new title> - Edit title
  Example: !edit 2 Updated task title

!view <#> - View todo details
  Example: !view 1

*Pro Tips:*
• Add @category to categorize: !add Task @work
• Add !high or !low for priority
• Add dates naturally: !add Task tomorrow 3pm`,
  },

  reminders: {
    title: "Reminder Commands",
    content: `*Setting Reminders*

!remind <#> <time> - One-time reminder
  Examples:
  • !remind 1 tomorrow 9am
  • !remind 2 in 2 hours
  • !remind 3 Friday 5pm

*Recurring Reminders*
!remind <#> daily <time>
  Example: !remind 1 daily 9am

!remind <#> weekly <day> <time>
  Example: !remind 2 weekly monday 10am

!remind <#> weekdays <time>
  Example: !remind 3 weekdays 8:30am

*Managing Reminders*
!reminders - List all active reminders
!recurring - List recurring reminders only
!remind pause <#> - Pause a reminder
!remind resume <#> - Resume a paused reminder
!remind cancel <#> - Cancel a reminder
!snooze <#> <time> - Snooze for later
  Example: !snooze 1 30min`,
  },

  teams: {
    title: "Team Commands",
    content: `*Team Collaboration*

!team create <name> - Create a new team
  Example: !team create Family Tasks

!join <code> - Join an existing team
  Example: !join ABC123

*How Teams Work:*
• Teams share a common todo list
• All members can add and manage todos
• Use assignments to delegate tasks
• Perfect for family, work, or projects

*Getting Your Team Code:*
When you create a team, you'll receive a 6-character join code. Share this with others so they can join your team.

*Tip:* You can be a member of multiple teams!`,
  },

  assign: {
    title: "Assignment Commands",
    content: `*Assigning Todos*

!assign <#> me - Assign to yourself
  Example: !assign 3 me

!assign <#> <phone> - Assign by phone number
  Example: !assign 3 +1234567890

!assign <#> @name - Assign by name
  Example: !assign 3 @john

!unassign <#> - Remove assignment
  Example: !unassign 3

*Viewing Assignments*
!my - List todos assigned to you
!assigned - List all team assignments

*Tips:*
• Assignees get notified when assigned
• Use !my to quickly see your tasks
• Names are matched from team members`,
  },

  categories: {
    title: "Categories & Priority",
    content: `*Organizing with Categories*

Add @category when creating todos:
  !add Buy milk @shopping
  !add Fix bug @work
  !add Call doctor @health

*Setting Priority*
Add !high or !low when creating:
  !add Urgent task !high
  !add Someday task !low

Default priority is medium.

*Priority Indicators:*
🔴 High priority
🟡 Medium priority
🟢 Low priority

*Pro Tips:*
• Combine category and priority:
  !add Client meeting @work !high
• Categories help filter and organize
• Use consistent category names`,
  },
};

async function handleHelp(ctx: CommandContext): Promise<void> {
  const { args } = ctx;
  const topic = args[0]?.toLowerCase();

  // If topic specified, show topic-specific help
  if (topic && helpTopics[topic]) {
    const topicHelp = helpTopics[topic];
    await evolutionApi.sendText({
      to: ctx.message.from,
      text: `📖 *${topicHelp.title}*\n\n${topicHelp.content}`,
    });
    return;
  }

  // If invalid topic, suggest available topics
  if (topic) {
    const availableTopics = Object.keys(helpTopics).join(", ");
    await evolutionApi.sendText({
      to: ctx.message.from,
      text: `Topic "${topic}" not found.\n\n*Available topics:*\n${availableTopics}\n\nExample: !help reminders`,
    });
    return;
  }

  // Show overview help with categories
  const overviewHelp = `📚 *WhatsApp Todo Bot*

*Quick Commands*
!add <title> - Add a todo
!list - View todos
!done <#> - Complete todo
!menu - Quick actions

*Help Topics*
Type !help <topic> for details:

• !help todos - Creating & managing todos
• !help reminders - Setting up reminders
• !help teams - Team collaboration
• !help assign - Assigning tasks
• !help categories - Categories & priority

*Other Commands*
!settings - Your preferences
!tutorial - Interactive guide

Need quick actions? Type !menu`;

  await evolutionApi.sendText({
    to: ctx.message.from,
    text: overviewHelp,
  });
}

async function handleMenu(ctx: CommandContext): Promise<void> {
  const { message, user } = ctx;

  // Check if user has teams
  if (user.teams.length === 0) {
    await evolutionApi.sendText({
      to: message.from,
      text: `📱 *Main Menu*

You're not in any team yet.
Create or join a team to start adding todos.

*Quick Actions:*
• !team create <name> - Create a team
• !join <code> - Join a team
• !help - See all commands`,
    });
    return;
  }

  const team = user.teams[0]!;
  const pendingCount = await todoService.count({
    teamId: team.teamId,
    status: "pending",
  });
  const myCount = await todoService.count({
    teamId: team.teamId,
    status: "pending",
    assignedToId: user.id,
  });

  await evolutionApi.sendText({
    to: message.from,
    text: `📱 *Main Menu*

📋 Team: ${team.teamName}
⏳ Pending: ${pendingCount} todos
👤 Assigned to you: ${myCount}

*Quick Actions:*
• !my - View your tasks
• !list - View all tasks
• !add <title> - Add a task
• !done <#> - Complete a task
• !help - See all commands`,
  });
}

async function handleSettings(ctx: CommandContext): Promise<void> {
  const { message, args, user } = ctx;
  const subCommand = args[0]?.toLowerCase();

  // Sub-commands: name, timezone, or show current settings
  if (subCommand === "name") {
    const newName = args.slice(1).join(" ").trim();
    if (!newName) {
      await evolutionApi.sendText({
        to: message.from,
        text: `Your current name: *${user.name ?? "Not set"}*\n\nTo change: !settings name <new name>`,
      });
      return;
    }
    if (newName.length > 100) {
      await evolutionApi.sendText({
        to: message.from,
        text: "Name too long! Maximum 100 characters.",
      });
      return;
    }
    await userService.updateName(message.phoneNumber, newName);
    await evolutionApi.sendText({
      to: message.from,
      text: `Name updated to: *${newName}*`,
    });
    return;
  }

  if (subCommand === "timezone" || subCommand === "tz") {
    const newTimezone = args.slice(1).join(" ").trim();
    if (!newTimezone) {
      await evolutionApi.sendText({
        to: message.from,
        text: `Your current timezone: *${user.timezone}*\n\nTo change: !settings timezone <timezone>\n\nExamples:\n• Asia/Kolkata\n• America/New_York\n• Europe/London`,
      });
      return;
    }
    // Validate timezone
    const validTimezones = Intl.supportedValuesOf("timeZone");
    const match = validTimezones.find(
      (tz) => tz.toLowerCase() === newTimezone.toLowerCase(),
    );
    if (!match) {
      await evolutionApi.sendText({
        to: message.from,
        text: `Invalid timezone: ${newTimezone}\n\nUse format like:\n• Asia/Kolkata\n• America/New_York\n• Europe/London`,
      });
      return;
    }
    await userService.updateTimezone(message.phoneNumber, match);
    await evolutionApi.sendText({
      to: message.from,
      text: `Timezone updated to: *${match}*`,
    });
    return;
  }

  // Show current settings
  const teamsText =
    user.teams.length > 0
      ? user.teams.map((t) => `• ${t.teamName} (${t.role})`).join("\n")
      : "No teams yet";

  const settingsText = `*Your Settings*

*Name:* ${user.name ?? "Not set"}
*Timezone:* ${user.timezone}
*Phone:* ${user.phoneNumber}

*Teams:*
${teamsText}

*Change Settings:*
• !settings name <name> - Change name
• !settings timezone <tz> - Change timezone

*Other Options:*
• !tutorial - Run setup tutorial again`;

  await evolutionApi.sendText({
    to: message.from,
    text: settingsText,
  });
}

async function handleTutorial(ctx: CommandContext): Promise<void> {
  const { message, user } = ctx;

  // Start tutorial through onboarding handler
  await onboardingHandler.setState(message.phoneNumber, {
    step: "tutorial",
    name: user.name ?? undefined,
    timezone: user.timezone,
    tutorialStep: 0,
  });

  await evolutionApi.sendText({
    to: message.from,
    text: `*Interactive Tutorial*

Let's walk through the basics! You can type *skip* at any point to exit.

*Step 1: Creating a Todo*

Let's add your first todo! Try typing:
*!add Buy groceries*

This creates a simple todo. You can also add details:
• *!add Meeting tomorrow @work !high* - with category and priority
• *!add Call mom Friday 3pm* - with a due date

Type !add <your task> to continue, or type *skip* to exit the tutorial.`,
  });
}

async function sendUnknownCommand(ctx: CommandContext): Promise<void> {
  await evolutionApi.sendText({
    to: ctx.message.from,
    text: `Unknown command: !${ctx.command}\n\nType !help for available commands.`,
  });
}

// === Helper Functions ===

interface ParsedTodo {
  title: string;
  category?: string;
  priority: "high" | "medium" | "low";
  dueDate?: Date;
}

function parseTodoInput(input: string): ParsedTodo {
  let title = input;
  let category: string | undefined;
  let priority: "high" | "medium" | "low" = "medium";
  let dueDate: Date | undefined;

  // Extract @category
  const categoryMatch = input.match(/@(\w+)/);
  if (categoryMatch) {
    category = categoryMatch[1];
    title = title.replace(categoryMatch[0], "");
  }

  // Extract !priority
  if (input.includes("!high")) {
    priority = "high";
    title = title.replace("!high", "");
  } else if (input.includes("!low")) {
    priority = "low";
    title = title.replace("!low", "");
  }

  // Parse natural language dates with chrono-node
  const chronoResults = chrono.parse(title);
  const firstResult = chronoResults[0];
  if (firstResult) {
    dueDate = firstResult.start.date();
    // Remove the matched date text from title
    title = title.replace(firstResult.text, "").trim();
  }

  return {
    title: title.trim(),
    category,
    priority,
    dueDate,
  };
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

function formatReminderTime(date: Date): string {
  const now = new Date();
  const diff = date.getTime() - now.getTime();
  const hours = Math.floor(diff / (1000 * 60 * 60));
  const minutes = Math.floor((diff % (1000 * 60 * 60)) / (1000 * 60));

  // Format the date part
  const dateOptions: Intl.DateTimeFormatOptions = {
    weekday: "short",
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  };

  const formattedDate = date.toLocaleDateString("en-US", dateOptions);

  // Add relative time for nearby reminders
  if (hours < 1 && minutes > 0) {
    return `${formattedDate} (in ${minutes}m)`;
  } else if (hours < 24) {
    return `${formattedDate} (in ${hours}h ${minutes}m)`;
  }

  return formattedDate;
}

export const commandHandler = new CommandHandler();
