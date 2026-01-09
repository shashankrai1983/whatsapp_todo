import { prisma } from "../utils/db.js";
import { createChildLogger } from "../utils/logger.js";
import { normalizePhoneNumber } from "../utils/phone.js";

const logger = createChildLogger("user-service");

interface UserWithTeams {
  id: string;
  phoneNumber: string;
  name: string | null;
  timezone: string;
  onboarded: boolean;
  teams: Array<{
    teamId: string;
    teamName: string;
    joinCode: string;
    role: string;
  }>;
}

class UserService {
  async findOrCreate(phoneNumber: string): Promise<UserWithTeams> {
    // Normalize phone number for consistent lookup
    const normalizedPhone = normalizePhoneNumber(phoneNumber);

    let user = await prisma.user.findUnique({
      where: { phoneNumber: normalizedPhone },
      include: {
        teamMemberships: {
          include: {
            team: true,
          },
        },
      },
    });

    if (!user) {
      logger.info({ phoneNumber: normalizedPhone }, "Creating new user");
      user = await prisma.user.create({
        data: { phoneNumber: normalizedPhone },
        include: {
          teamMemberships: {
            include: {
              team: true,
            },
          },
        },
      });
    }

    return {
      id: user.id,
      phoneNumber: user.phoneNumber,
      name: user.name,
      timezone: user.timezone,
      onboarded: user.onboarded,
      teams: user.teamMemberships.map((m) => ({
        teamId: m.teamId,
        teamName: m.team.name,
        joinCode: m.team.joinCode,
        role: m.role,
      })),
    };
  }

  async getById(userId: string): Promise<UserWithTeams | null> {
    const user = await prisma.user.findUnique({
      where: { id: userId },
      include: {
        teamMemberships: {
          include: {
            team: true,
          },
        },
      },
    });

    if (!user) return null;

    return {
      id: user.id,
      phoneNumber: user.phoneNumber,
      name: user.name,
      timezone: user.timezone,
      onboarded: user.onboarded,
      teams: user.teamMemberships.map((m) => ({
        teamId: m.teamId,
        teamName: m.team.name,
        joinCode: m.team.joinCode,
        role: m.role,
      })),
    };
  }

  async updateName(phoneNumber: string, name: string): Promise<void> {
    const normalizedPhone = normalizePhoneNumber(phoneNumber);
    await prisma.user.update({
      where: { phoneNumber: normalizedPhone },
      data: { name },
    });
  }

  async updateTimezone(phoneNumber: string, timezone: string): Promise<void> {
    const normalizedPhone = normalizePhoneNumber(phoneNumber);
    await prisma.user.update({
      where: { phoneNumber: normalizedPhone },
      data: { timezone },
    });
  }

  async markOnboarded(phoneNumber: string): Promise<void> {
    const normalizedPhone = normalizePhoneNumber(phoneNumber);
    await prisma.user.update({
      where: { phoneNumber: normalizedPhone },
      data: { onboarded: true },
    });
  }

  async updateLastMessageTime(phoneNumber: string): Promise<void> {
    const normalizedPhone = normalizePhoneNumber(phoneNumber);
    try {
      await prisma.user.upsert({
        where: { phoneNumber: normalizedPhone },
        update: { lastMessageAt: new Date() },
        create: { phoneNumber: normalizedPhone, lastMessageAt: new Date() },
      });
    } catch (error) {
      logger.error(
        { error, phoneNumber: normalizedPhone },
        "Failed to update last message time",
      );
    }
  }

  async getLastMessageTime(phoneNumber: string): Promise<Date | null> {
    const normalizedPhone = normalizePhoneNumber(phoneNumber);
    const user = await prisma.user.findUnique({
      where: { phoneNumber: normalizedPhone },
      select: { lastMessageAt: true },
    });
    return user?.lastMessageAt ?? null;
  }

  async isWithin24Hours(phoneNumber: string): Promise<boolean> {
    const lastMessage = await this.getLastMessageTime(phoneNumber);
    if (!lastMessage) return false;

    const hoursDiff = (Date.now() - lastMessage.getTime()) / (1000 * 60 * 60);
    return hoursDiff <= 24;
  }
}

export const userService = new UserService();
