import express from "express";
import compression from "compression";
import cors from "cors";
import helmet from "helmet";
import pinoHttp from "pino-http";
import { rateLimit } from "express-rate-limit";

import { config } from "./config/index.js";
import { logger } from "./utils/logger.js";
import { connectDatabase, disconnectDatabase } from "./utils/db.js";
import { evolutionApi } from "./services/evolution.js";

import webhookRoutes from "./routes/webhook.js";
import apiRoutes from "./routes/api.js";

const app = express();

// Middleware
app.use(helmet());
app.use(cors());
app.use(compression());
app.use(express.json({ limit: "50mb" }));
app.use(
  pinoHttp({
    logger,
    autoLogging: {
      ignore: (req) => req.url === "/health",
    },
  }),
);

// Rate limiting
const apiLimiter = rateLimit({
  windowMs: 60 * 1000, // 1 minute
  max: 100,
  standardHeaders: true,
  legacyHeaders: false,
  message: {
    error: {
      code: "RATE_LIMITED",
      message: "Too many requests, please try again later",
    },
  },
});

const webhookLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 1000, // Higher limit for webhooks
  standardHeaders: true,
  legacyHeaders: false,
});

// Routes
app.use("/webhook", webhookLimiter, webhookRoutes);
app.use("/api", apiLimiter, apiRoutes);

// Health check endpoint
app.get("/health", async (_req, res) => {
  try {
    const evolutionHealthy = await evolutionApi.healthCheck();

    res.json({
      status: "ok",
      timestamp: new Date().toISOString(),
      uptime: process.uptime(),
      services: {
        evolution: evolutionHealthy ? "connected" : "disconnected",
      },
    });
  } catch (error) {
    logger.error({ error }, "Health check failed");
    res.status(503).json({
      status: "unhealthy",
      timestamp: new Date().toISOString(),
    });
  }
});

// 404 handler
app.use((_req, res) => {
  res.status(404).json({
    error: {
      code: "NOT_FOUND",
      message: "Endpoint not found",
    },
  });
});

// Error handler
app.use(
  (
    err: Error,
    _req: express.Request,
    res: express.Response,
    _next: express.NextFunction,
  ) => {
    logger.error({ error: err }, "Unhandled error");
    res.status(500).json({
      error: {
        code: "INTERNAL_ERROR",
        message: "An unexpected error occurred",
      },
    });
  },
);

// Graceful shutdown
const shutdown = async (signal: string) => {
  logger.info({ signal }, "Received shutdown signal");

  const server = app.listen();
  server.close(async () => {
    await disconnectDatabase();
    logger.info("Server closed");
    process.exit(0);
  });

  // Force close after 30 seconds
  setTimeout(() => {
    logger.error("Forced shutdown after timeout");
    process.exit(1);
  }, 30000);
};

process.on("SIGTERM", () => shutdown("SIGTERM"));
process.on("SIGINT", () => shutdown("SIGINT"));

// Start server
const start = async () => {
  try {
    // Connect to database
    await connectDatabase();

    // Start HTTP server
    app.listen(config.port, () => {
      logger.info({ port: config.port, env: config.nodeEnv }, "Server started");
    });
  } catch (error) {
    logger.fatal({ error }, "Failed to start server");
    process.exit(1);
  }
};

start();
