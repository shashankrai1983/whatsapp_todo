import dotenv from "dotenv";
import { z } from "zod";

dotenv.config();

const configSchema = z.object({
  nodeEnv: z.enum(["development", "production", "test"]).default("development"),
  port: z.coerce.number().default(3000),
  logLevel: z
    .enum(["fatal", "error", "warn", "info", "debug", "trace"])
    .default("info"),

  // Database
  databaseUrl: z.string().url(),

  // Redis
  redisUrl: z.string().url().default("redis://localhost:6379"),

  // Evolution API
  evolutionApiUrl: z.string().url().default("http://localhost:8080"),
  evolutionApiKey: z.string().min(1),
  evolutionInstance: z.string().default("todobot"),

  // Webhook
  webhookSecret: z.string().min(1),

  // OpenAI (optional for AI features)
  openaiApiKey: z.string().optional(),
});

const parseConfig = () => {
  const result = configSchema.safeParse({
    nodeEnv: process.env.NODE_ENV,
    port: process.env.PORT,
    logLevel: process.env.LOG_LEVEL,
    databaseUrl: process.env.DATABASE_URL,
    redisUrl: process.env.REDIS_URL,
    evolutionApiUrl: process.env.EVOLUTION_API_URL,
    evolutionApiKey: process.env.EVOLUTION_API_KEY,
    evolutionInstance: process.env.EVOLUTION_INSTANCE,
    webhookSecret: process.env.WEBHOOK_SECRET,
    openaiApiKey: process.env.OPENAI_API_KEY,
  });

  if (!result.success) {
    console.error("Invalid configuration:", result.error.format());
    throw new Error("Invalid configuration");
  }

  return result.data;
};

export const config = parseConfig();

export type Config = typeof config;
