import IORedis from "ioredis";
import { config } from "../config/index.js";
import { createChildLogger } from "./logger.js";

const logger = createChildLogger("redis");

// Create Redis client with reconnection handling
export const redis = new IORedis(config.redisUrl, {
  maxRetriesPerRequest: null,
  retryStrategy: (times) => {
    if (times > 10) {
      logger.error("Redis connection failed after 10 retries");
      return null; // Stop retrying
    }
    const delay = Math.min(times * 100, 3000);
    logger.warn({ attempt: times, delay }, "Retrying Redis connection");
    return delay;
  },
  lazyConnect: true,
});

redis.on("connect", () => {
  logger.info("Redis connected");
});

redis.on("error", (error) => {
  logger.error({ error }, "Redis error");
});

redis.on("close", () => {
  logger.warn("Redis connection closed");
});

/**
 * Connect to Redis
 */
export async function connectRedis(): Promise<void> {
  try {
    await redis.connect();
    logger.info("Redis connection established");
  } catch (error) {
    logger.error({ error }, "Failed to connect to Redis");
    throw error;
  }
}

/**
 * Disconnect from Redis
 */
export async function disconnectRedis(): Promise<void> {
  await redis.quit();
  logger.info("Redis disconnected");
}

/**
 * Check if message has been processed (for deduplication)
 * @param messageId - WhatsApp message ID
 * @returns true if already processed
 */
export async function isMessageProcessed(messageId: string): Promise<boolean> {
  const key = `msg:${messageId}`;
  const exists = await redis.exists(key);
  return exists === 1;
}

/**
 * Mark message as processed
 * @param messageId - WhatsApp message ID
 * @param ttlSeconds - TTL in seconds (default: 1 hour)
 */
export async function markMessageProcessed(
  messageId: string,
  ttlSeconds: number = 3600,
): Promise<void> {
  const key = `msg:${messageId}`;
  await redis.setex(key, ttlSeconds, "1");
}

/**
 * Atomically check and mark message as processed (race-condition safe)
 * Uses SETNX to ensure only one processor handles each message
 * @param messageId - WhatsApp message ID
 * @param ttlSeconds - TTL in seconds (default: 1 hour)
 * @returns true if this is the first processor (message was NOT previously processed)
 */
export async function tryMarkMessageProcessed(
  messageId: string,
  ttlSeconds: number = 3600,
): Promise<boolean> {
  const key = `msg:${messageId}`;
  // SET key value EX ttl NX - sets only if key doesn't exist, returns "OK" if set, null if already exists
  const result = await redis.set(key, "1", "EX", ttlSeconds, "NX");
  return result === "OK";
}

/**
 * Cache helper for general use
 */
export const cache = {
  async get<T>(key: string): Promise<T | null> {
    const value = await redis.get(key);
    if (!value) return null;
    try {
      return JSON.parse(value) as T;
    } catch {
      return value as unknown as T;
    }
  },

  async set(key: string, value: unknown, ttlSeconds?: number): Promise<void> {
    const serialized =
      typeof value === "string" ? value : JSON.stringify(value);
    if (ttlSeconds) {
      await redis.setex(key, ttlSeconds, serialized);
    } else {
      await redis.set(key, serialized);
    }
  },

  async delete(key: string): Promise<void> {
    await redis.del(key);
  },

  async exists(key: string): Promise<boolean> {
    return (await redis.exists(key)) === 1;
  },
};
