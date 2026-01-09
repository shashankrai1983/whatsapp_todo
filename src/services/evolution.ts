import axios, { AxiosInstance } from "axios";
import { config } from "../config/index.js";
import { createChildLogger } from "../utils/logger.js";

const logger = createChildLogger("evolution-api");

export interface SendTextOptions {
  to: string;
  text: string;
  quotedMessageId?: string;
}

export interface SendButtonsOptions {
  to: string;
  text: string;
  buttons: Array<{
    buttonId: string;
    buttonText: string;
  }>;
  footer?: string;
}

export interface SendListOptions {
  to: string;
  title: string;
  description: string;
  buttonText: string;
  sections: Array<{
    title: string;
    rows: Array<{
      rowId: string;
      title: string;
      description?: string;
    }>;
  }>;
  footer?: string;
}

export interface SendMediaOptions {
  to: string;
  mediaUrl: string;
  mediaType: "image" | "video" | "audio" | "document";
  caption?: string;
  filename?: string;
}

class EvolutionApiService {
  private client: AxiosInstance;
  private instanceName: string;

  constructor() {
    this.instanceName = config.evolutionInstance;
    this.client = axios.create({
      baseURL: config.evolutionApiUrl,
      headers: {
        apikey: config.evolutionApiKey,
        "Content-Type": "application/json",
      },
      timeout: 30000,
    });

    this.client.interceptors.response.use(
      (response) => response,
      (error) => {
        logger.error(
          {
            status: error.response?.status,
            data: error.response?.data,
            url: error.config?.url,
          },
          "Evolution API request failed",
        );
        throw error;
      },
    );
  }

  async sendText({
    to,
    text,
    quotedMessageId,
  }: SendTextOptions): Promise<void> {
    const payload: Record<string, unknown> = {
      number: to,
      text,
    };

    if (quotedMessageId) {
      payload.quoted = { key: { id: quotedMessageId } };
    }

    logger.debug({ to, textLength: text.length }, "Sending text message");

    await this.client.post(`/message/sendText/${this.instanceName}`, payload);
  }

  async sendButtons({
    to,
    text,
    buttons,
    footer,
  }: SendButtonsOptions): Promise<void> {
    const payload = {
      number: to,
      title: "",
      description: text,
      footer: footer ?? "",
      buttons: buttons.slice(0, 3).map((btn) => ({
        type: "reply",
        buttonId: btn.buttonId,
        buttonText: { displayText: btn.buttonText },
      })),
    };

    logger.debug({ to, buttonCount: buttons.length }, "Sending button message");

    try {
      await this.client.post(
        `/message/sendButtons/${this.instanceName}`,
        payload,
      );
    } catch (error) {
      // Fallback to text message for WhatsApp Business compatibility
      logger.warn({ to, error }, "Button message failed, falling back to text");
      const buttonList = buttons
        .slice(0, 3)
        .map((btn) => `• ${btn.buttonText}`)
        .join("\n");
      const fallbackText = `${text}${footer ? `\n\n${footer}` : ""}\n\n*Options:*\n${buttonList}`;
      await this.sendText({ to, text: fallbackText });
    }
  }

  async sendList({
    to,
    title,
    description,
    buttonText,
    sections,
    footer,
  }: SendListOptions): Promise<void> {
    const payload = {
      number: to,
      title,
      description,
      buttonText,
      footerText: footer ?? "",
      sections: sections.map((section) => ({
        title: section.title,
        rows: section.rows.slice(0, 10).map((row) => ({
          rowId: row.rowId,
          title: row.title,
          description: row.description ?? "",
        })),
      })),
    };

    logger.debug({ to, sectionCount: sections.length }, "Sending list message");

    try {
      await this.client.post(`/message/sendList/${this.instanceName}`, payload);
    } catch (error) {
      // Fallback to text message for WhatsApp Business compatibility
      logger.warn({ to, error }, "List message failed, falling back to text");
      const listItems = sections
        .flatMap((section) =>
          section.rows.slice(0, 10).map((row) => {
            const desc = row.description ? ` - ${row.description}` : "";
            return `• ${row.title}${desc}`;
          }),
        )
        .join("\n");
      const fallbackText = `*${title}*\n\n${description}\n\n${listItems}${footer ? `\n\n${footer}` : ""}`;
      await this.sendText({ to, text: fallbackText });
    }
  }

  async sendMedia({
    to,
    mediaUrl,
    mediaType,
    caption,
    filename,
  }: SendMediaOptions): Promise<void> {
    const endpoint =
      mediaType === "document"
        ? `/message/sendDocument/${this.instanceName}`
        : `/message/sendMedia/${this.instanceName}`;

    const payload: Record<string, unknown> = {
      number: to,
      mediatype: mediaType,
      media: mediaUrl,
    };

    if (caption) payload.caption = caption;
    if (filename) payload.fileName = filename;

    logger.debug({ to, mediaType }, "Sending media message");

    await this.client.post(endpoint, payload);
  }

  async sendReaction(
    to: string,
    messageId: string,
    emoji: string,
  ): Promise<void> {
    await this.client.post(`/message/sendReaction/${this.instanceName}`, {
      key: {
        remoteJid: to,
        id: messageId,
      },
      reaction: emoji,
    });
  }

  async getInstanceStatus(): Promise<{
    state: string;
    connected: boolean;
  }> {
    const response = await this.client.get(
      `/instance/connectionState/${this.instanceName}`,
    );
    return {
      state: response.data?.instance?.state ?? "unknown",
      connected: response.data?.instance?.state === "open",
    };
  }

  async createInstance(): Promise<void> {
    await this.client.post("/instance/create", {
      instanceName: this.instanceName,
      integration: "WHATSAPP-BAILEYS",
      qrcode: true,
      webhook: `${config.evolutionApiUrl}/webhook/evolution`,
      webhookByEvents: true,
      webhookBase64: false,
    });
    logger.info({ instance: this.instanceName }, "Evolution instance created");
  }

  async getQrCode(): Promise<{ base64: string; code: string } | null> {
    try {
      const response = await this.client.get(
        `/instance/connect/${this.instanceName}`,
      );
      return {
        base64: response.data?.base64,
        code: response.data?.code,
      };
    } catch {
      return null;
    }
  }

  async healthCheck(): Promise<boolean> {
    try {
      // Evolution API v2 doesn't have /health endpoint, use root
      const response = await this.client.get("/");
      return response.status === 200;
    } catch {
      return false;
    }
  }
}

export const evolutionApi = new EvolutionApiService();
