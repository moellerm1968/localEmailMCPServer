import { config as dotenvConfig } from "dotenv";
import { fileURLToPath } from "url";
import path from "path";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
dotenvConfig({ path: path.resolve(__dirname, "../.env") });

export interface MailConfig {
  host: string;
  port: number;
  username: string;
  password: string;
  secure: boolean;
  inboxFolder: string;
  maxEmails: number;
}

export interface SmtpConfig {
  host: string;
  port: number;
  username: string;
  password: string;
  secure: boolean;
  fromName: string;
}

export function loadConfig(): MailConfig {
  return {
    host: process.env.MAIL_HOST ?? "",
    port: parseInt(process.env.MAIL_PORT ?? "993", 10),
    username: process.env.MAIL_USER ?? "",
    password: process.env.MAIL_PASSWORD ?? "",
    secure: (process.env.MAIL_SSL ?? "true").toLowerCase() === "true",
    inboxFolder: process.env.MAIL_INBOX ?? "INBOX",
    maxEmails: parseInt(process.env.MAIL_MAX_EMAILS ?? "50", 10),
  };
}

export function loadSmtpConfig(): SmtpConfig {
  return {
    host: process.env.SMTP_HOST || process.env.MAIL_HOST || "",
    port: parseInt(process.env.SMTP_PORT ?? "587", 10),
    username: process.env.SMTP_USER || process.env.MAIL_USER || "",
    password: process.env.SMTP_PASSWORD || process.env.MAIL_PASSWORD || "",
    secure: (process.env.SMTP_SSL ?? "false").toLowerCase() === "true",
    fromName: process.env.SMTP_FROM_NAME ?? "",
  };
}

export function validateConfig(cfg: MailConfig): void {
  if (!cfg.host) throw new Error("MAIL_HOST ist nicht gesetzt.");
  if (!cfg.username) throw new Error("MAIL_USER ist nicht gesetzt.");
  if (!cfg.password) throw new Error("MAIL_PASSWORD ist nicht gesetzt.");
}

/** Bearer-Token für den HTTP-Transport. Leer = kein Auth (nur mit Warnung). */
export function loadAuthToken(): string {
  return process.env.MCP_AUTH_TOKEN ?? "";
}
