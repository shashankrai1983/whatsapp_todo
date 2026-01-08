import { prisma } from "../utils/db.js";
import { createChildLogger } from "../utils/logger.js";

const logger = createChildLogger("team-service");

interface CreateTeamResult {
  id: string;
  name: string;
  joinCode: string;
}

interface JoinTeamResult {
  teamId: string;
  teamName: string;
  role: string;
}

class TeamService {
  async create(name: string, createdById: string): Promise<CreateTeamResult> {
    const joinCode = this.generateJoinCode();

    const team = await prisma.team.create({
      data: {
        name,
        joinCode,
        members: {
          create: {
            userId: createdById,
            role: "admin",
          },
        },
      },
    });

    logger.info(
      { teamId: team.id, name, createdBy: createdById },
      "Team created",
    );

    return {
      id: team.id,
      name: team.name,
      joinCode: team.joinCode,
    };
  }

  async joinByCode(
    joinCode: string,
    userId: string,
  ): Promise<JoinTeamResult | null> {
    const team = await prisma.team.findUnique({
      where: { joinCode: joinCode.toUpperCase() },
    });

    if (!team) {
      return null;
    }

    // Check if already a member
    const existingMember = await prisma.teamMember.findUnique({
      where: {
        teamId_userId: {
          teamId: team.id,
          userId,
        },
      },
    });

    if (existingMember) {
      logger.debug({ teamId: team.id, userId }, "User already in team");
      return {
        teamId: team.id,
        teamName: team.name,
        role: existingMember.role,
      };
    }

    // Add as member
    const membership = await prisma.teamMember.create({
      data: {
        teamId: team.id,
        userId,
        role: "member",
      },
    });

    logger.info({ teamId: team.id, userId }, "User joined team");

    return {
      teamId: team.id,
      teamName: team.name,
      role: membership.role,
    };
  }

  async getById(teamId: string) {
    return prisma.team.findUnique({
      where: { id: teamId },
      include: {
        members: {
          include: {
            user: true,
          },
        },
      },
    });
  }

  async getTeamMembers(teamId: string) {
    const members = await prisma.teamMember.findMany({
      where: { teamId },
      include: {
        user: true,
      },
    });

    return members.map((m) => ({
      userId: m.userId,
      name: m.user.name,
      phoneNumber: m.user.phoneNumber,
      role: m.role,
      joinedAt: m.joinedAt,
    }));
  }

  async getUserTeams(userId: string) {
    const memberships = await prisma.teamMember.findMany({
      where: { userId },
      include: {
        team: true,
      },
    });

    return memberships.map((m) => ({
      teamId: m.teamId,
      teamName: m.team.name,
      joinCode: m.team.joinCode,
      role: m.role,
      joinedAt: m.joinedAt,
    }));
  }

  async isAdmin(teamId: string, userId: string): Promise<boolean> {
    const membership = await prisma.teamMember.findUnique({
      where: {
        teamId_userId: {
          teamId,
          userId,
        },
      },
    });

    return membership?.role === "admin";
  }

  async removeMember(teamId: string, userId: string): Promise<boolean> {
    try {
      await prisma.teamMember.delete({
        where: {
          teamId_userId: {
            teamId,
            userId,
          },
        },
      });

      logger.info({ teamId, userId }, "Member removed from team");
      return true;
    } catch {
      return false;
    }
  }

  async updateJoinCode(teamId: string): Promise<string> {
    const newCode = this.generateJoinCode();

    await prisma.team.update({
      where: { id: teamId },
      data: { joinCode: newCode },
    });

    return newCode;
  }

  private generateJoinCode(): string {
    const chars = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
    let code = "";
    for (let i = 0; i < 6; i++) {
      code += chars[Math.floor(Math.random() * chars.length)];
    }
    return code;
  }

  /**
   * Find a team member by phone number
   */
  async findMemberByPhone(teamId: string, phoneNumber: string) {
    // Normalize phone number - remove +, spaces, and leading zeros
    const normalizedPhone = phoneNumber
      .replace(/[\s+\-]/g, "")
      .replace(/^0+/, "");

    const members = await this.getTeamMembers(teamId);
    return members.find((m) => {
      const memberPhone = m.phoneNumber
        .replace(/[\s+\-]/g, "")
        .replace(/^0+/, "");
      return (
        memberPhone === normalizedPhone || memberPhone.endsWith(normalizedPhone)
      );
    });
  }

  /**
   * Find team members by partial name match
   * Returns array as there could be multiple matches
   */
  async findMembersByName(teamId: string, namePart: string) {
    const members = await this.getTeamMembers(teamId);
    const lowerSearch = namePart.toLowerCase();

    return members.filter((m) => {
      if (!m.name) return false;
      return m.name.toLowerCase().includes(lowerSearch);
    });
  }

  /**
   * Check if a user is a member of the team
   */
  async isMember(teamId: string, userId: string): Promise<boolean> {
    const membership = await prisma.teamMember.findUnique({
      where: {
        teamId_userId: {
          teamId,
          userId,
        },
      },
    });
    return !!membership;
  }
}

export const teamService = new TeamService();
