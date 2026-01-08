import { Router } from "express";
import { handleWebhook } from "../handlers/webhook.js";

const router = Router();

// Evolution API webhook endpoints - accepts all Evolution event types
// Evolution API sends webhooks to /webhook/evolution/:eventType
// No API key auth since Evolution doesn't support custom headers
// Security: Internal docker network only (backend:3000 not exposed to internet)
router.post("/evolution", handleWebhook);
router.post("/evolution/:eventType", handleWebhook);

export default router;
