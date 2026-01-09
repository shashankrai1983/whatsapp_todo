/**
 * Recurrence pattern parsing and next occurrence calculation
 * Supports: daily, weekly, monthly, weekdays patterns
 */

import { createChildLogger } from "./logger.js";

const logger = createChildLogger("recurrence");

export interface RecurrencePattern {
  type: "daily" | "weekly" | "monthly" | "weekdays";
  time: { hours: number; minutes: number };
  days?: number[]; // 0=Sun, 1=Mon, ..., 6=Sat for weekly; 1-31 for monthly
  isLastDayOfMonth?: boolean; // For monthly "last"
}

const DAY_NAMES: Record<string, number> = {
  sun: 0,
  sunday: 0,
  mon: 1,
  monday: 1,
  tue: 2,
  tuesday: 2,
  wed: 3,
  wednesday: 3,
  thu: 4,
  thursday: 4,
  fri: 5,
  friday: 5,
  sat: 6,
  saturday: 6,
};

const ORDINAL_TO_NUMBER: Record<string, number> = {
  "1st": 1,
  "2nd": 2,
  "3rd": 3,
  first: 1,
  second: 2,
  third: 3,
  last: -1, // Special marker for last day
};

// Add 4th through 31st
for (let i = 4; i <= 31; i++) {
  const suffix =
    i === 11 || i === 12 || i === 13
      ? "th"
      : i % 10 === 1
        ? "st"
        : i % 10 === 2
          ? "nd"
          : i % 10 === 3
            ? "rd"
            : "th";
  ORDINAL_TO_NUMBER[`${i}${suffix}`] = i;
}

/**
 * Parse time string like "9am", "10:30pm", "14:00"
 */
function parseTime(timeStr: string): { hours: number; minutes: number } | null {
  const lowerTime = timeStr.toLowerCase().trim();

  // Handle 12-hour format: 9am, 10pm, 9:30am, 10:30pm
  const twelveHourMatch = lowerTime.match(/^(\d{1,2})(?::(\d{2}))?\s*(am|pm)$/);
  if (twelveHourMatch) {
    let hours = parseInt(twelveHourMatch[1]!, 10);
    const minutes = twelveHourMatch[2] ? parseInt(twelveHourMatch[2], 10) : 0;
    const meridiem = twelveHourMatch[3];

    if (hours < 1 || hours > 12 || minutes < 0 || minutes > 59) {
      return null;
    }

    if (meridiem === "pm" && hours !== 12) {
      hours += 12;
    } else if (meridiem === "am" && hours === 12) {
      hours = 0;
    }

    return { hours, minutes };
  }

  // Handle 24-hour format: 14:00, 09:30
  const twentyFourHourMatch = lowerTime.match(/^(\d{1,2}):(\d{2})$/);
  if (twentyFourHourMatch) {
    const hours = parseInt(twentyFourHourMatch[1]!, 10);
    const minutes = parseInt(twentyFourHourMatch[2]!, 10);

    if (hours < 0 || hours > 23 || minutes < 0 || minutes > 59) {
      return null;
    }

    return { hours, minutes };
  }

  // Handle hour only: 9, 14 (assume it's the hour)
  const hourOnlyMatch = lowerTime.match(/^(\d{1,2})$/);
  if (hourOnlyMatch) {
    const hours = parseInt(hourOnlyMatch[1]!, 10);
    if (hours >= 0 && hours <= 23) {
      return { hours, minutes: 0 };
    }
  }

  return null;
}

/**
 * Parse recurrence pattern string
 * Examples:
 * - "daily 9am"
 * - "weekly monday 9am"
 * - "weekly mon,wed,fri 9am"
 * - "monthly 1st 9am"
 * - "monthly last 5pm"
 * - "weekdays 9am"
 */
export function parseRecurrencePattern(
  patternStr: string,
): RecurrencePattern | null {
  const parts = patternStr.toLowerCase().trim().split(/\s+/);
  if (parts.length < 2) return null;

  const type = parts[0];
  const lastPart = parts[parts.length - 1]!;
  const time = parseTime(lastPart);

  if (!time) {
    logger.debug({ patternStr, lastPart }, "Failed to parse time from pattern");
    return null;
  }

  switch (type) {
    case "daily": {
      return { type: "daily", time };
    }

    case "weekdays": {
      return {
        type: "weekdays",
        time,
        days: [1, 2, 3, 4, 5], // Mon-Fri
      };
    }

    case "weekly": {
      // Parse day(s): "monday" or "mon,wed,fri"
      if (parts.length < 3) return null;

      const daysPart = parts[1]!;
      const dayNames = daysPart.split(",");
      const days: number[] = [];

      for (const dayName of dayNames) {
        const dayNum = DAY_NAMES[dayName.trim()];
        if (dayNum === undefined) {
          logger.debug({ dayName }, "Unknown day name");
          return null;
        }
        if (!days.includes(dayNum)) {
          days.push(dayNum);
        }
      }

      if (days.length === 0) return null;

      // Sort days for consistent ordering
      days.sort((a, b) => a - b);

      return { type: "weekly", time, days };
    }

    case "monthly": {
      // Parse date: "1st", "15th", "last"
      if (parts.length < 3) return null;

      const datePart = parts[1]!;

      if (datePart === "last") {
        return { type: "monthly", time, isLastDayOfMonth: true };
      }

      const dayOfMonth = ORDINAL_TO_NUMBER[datePart];
      if (dayOfMonth === undefined || dayOfMonth < 1 || dayOfMonth > 31) {
        logger.debug({ datePart }, "Invalid day of month");
        return null;
      }

      return { type: "monthly", time, days: [dayOfMonth] };
    }

    default:
      logger.debug({ type }, "Unknown recurrence type");
      return null;
  }
}

/**
 * Format recurrence pattern for display
 */
export function formatRecurrencePattern(pattern: RecurrencePattern): string {
  const timeStr = formatTime(pattern.time);

  switch (pattern.type) {
    case "daily":
      return `Every day at ${timeStr}`;

    case "weekdays":
      return `Monday-Friday at ${timeStr}`;

    case "weekly": {
      if (!pattern.days || pattern.days.length === 0) {
        return `Weekly at ${timeStr}`;
      }
      const dayNames = pattern.days.map((d) => getDayName(d)).join(", ");
      if (pattern.days.length === 1) {
        return `Every ${dayNames} at ${timeStr}`;
      }
      return `${dayNames} at ${timeStr}`;
    }

    case "monthly": {
      if (pattern.isLastDayOfMonth) {
        return `Last day of every month at ${timeStr}`;
      }
      if (pattern.days && pattern.days.length > 0) {
        const ordinal = getOrdinal(pattern.days[0]!);
        return `${ordinal} of every month at ${timeStr}`;
      }
      return `Monthly at ${timeStr}`;
    }

    default:
      return `Unknown pattern`;
  }
}

function formatTime(time: { hours: number; minutes: number }): string {
  const { hours, minutes } = time;
  const period = hours >= 12 ? "PM" : "AM";
  const displayHours = hours === 0 ? 12 : hours > 12 ? hours - 12 : hours;
  const displayMinutes =
    minutes > 0 ? `:${minutes.toString().padStart(2, "0")}` : "";
  return `${displayHours}${displayMinutes} ${period}`;
}

function getDayName(day: number): string {
  const names = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
  return names[day] ?? "Unknown";
}

function getOrdinal(n: number): string {
  const suffix =
    n === 11 || n === 12 || n === 13
      ? "th"
      : n % 10 === 1
        ? "st"
        : n % 10 === 2
          ? "nd"
          : n % 10 === 3
            ? "rd"
            : "th";
  return `${n}${suffix}`;
}

/**
 * Calculate the next occurrence of a recurring reminder
 */
export function calculateNextOccurrence(
  pattern: RecurrencePattern,
  fromDate: Date = new Date(),
): Date {
  const { time } = pattern;
  const result = new Date(fromDate);

  // Start from the next minute to avoid scheduling for the past
  result.setSeconds(0, 0);
  result.setMinutes(result.getMinutes() + 1);

  switch (pattern.type) {
    case "daily": {
      // Set the target time
      result.setHours(time.hours, time.minutes, 0, 0);

      // If this time has already passed today, go to tomorrow
      if (result <= fromDate) {
        result.setDate(result.getDate() + 1);
      }
      break;
    }

    case "weekdays": {
      const weekdays = [1, 2, 3, 4, 5]; // Mon-Fri
      result.setHours(time.hours, time.minutes, 0, 0);

      // Find next weekday
      while (!weekdays.includes(result.getDay()) || result <= fromDate) {
        result.setDate(result.getDate() + 1);
        result.setHours(time.hours, time.minutes, 0, 0);
      }
      break;
    }

    case "weekly": {
      if (!pattern.days || pattern.days.length === 0) {
        // Fallback to same day next week
        result.setHours(time.hours, time.minutes, 0, 0);
        result.setDate(result.getDate() + 7);
        break;
      }

      result.setHours(time.hours, time.minutes, 0, 0);

      // Find the next matching day
      const currentDay = result.getDay();
      let daysToAdd = 7; // Default to one week

      for (const targetDay of pattern.days) {
        let diff = targetDay - currentDay;
        if (diff < 0) diff += 7;
        if (diff === 0 && result <= fromDate) diff = 7;

        if (diff > 0 && diff < daysToAdd) {
          // Check if this day would be in the future
          const testDate = new Date(result);
          testDate.setDate(testDate.getDate() + diff);
          if (testDate > fromDate) {
            daysToAdd = diff;
          }
        }
      }

      result.setDate(result.getDate() + daysToAdd);
      break;
    }

    case "monthly": {
      result.setHours(time.hours, time.minutes, 0, 0);

      if (pattern.isLastDayOfMonth) {
        // Move to end of current month
        result.setMonth(result.getMonth() + 1, 0);
        result.setHours(time.hours, time.minutes, 0, 0);

        // If that's in the past, go to end of next month
        if (result <= fromDate) {
          result.setMonth(result.getMonth() + 2, 0);
          result.setHours(time.hours, time.minutes, 0, 0);
        }
      } else if (pattern.days && pattern.days.length > 0) {
        const targetDay = pattern.days[0]!;

        // Try current month first
        const daysInCurrentMonth = new Date(
          result.getFullYear(),
          result.getMonth() + 1,
          0,
        ).getDate();
        const actualDay = Math.min(targetDay, daysInCurrentMonth);

        result.setDate(actualDay);

        // If that's in the past, go to next month
        if (result <= fromDate) {
          result.setMonth(result.getMonth() + 1);
          const daysInNextMonth = new Date(
            result.getFullYear(),
            result.getMonth() + 1,
            0,
          ).getDate();
          result.setDate(Math.min(targetDay, daysInNextMonth));
        }
      }
      break;
    }
  }

  return result;
}

/**
 * Serialize recurrence pattern to string for storage
 */
export function serializePattern(pattern: RecurrencePattern): string {
  const timeStr = `${pattern.time.hours.toString().padStart(2, "0")}:${pattern.time.minutes.toString().padStart(2, "0")}`;

  switch (pattern.type) {
    case "daily":
      return `daily ${timeStr}`;

    case "weekdays":
      return `weekdays ${timeStr}`;

    case "weekly": {
      const dayNames = (pattern.days ?? []).map((d) =>
        getDayName(d).toLowerCase(),
      );
      return `weekly ${dayNames.join(",")} ${timeStr}`;
    }

    case "monthly": {
      if (pattern.isLastDayOfMonth) {
        return `monthly last ${timeStr}`;
      }
      const ordinal = pattern.days?.[0] ? getOrdinal(pattern.days[0]) : "1st";
      return `monthly ${ordinal} ${timeStr}`;
    }

    default:
      return `daily ${timeStr}`;
  }
}
