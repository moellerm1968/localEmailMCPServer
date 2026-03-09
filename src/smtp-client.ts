import nodemailer from "nodemailer";
import type { SmtpConfig } from "./config.js";

export interface Attachment {
  /** Dateiname, der im E-Mail-Client angezeigt wird */
  filename: string;
  /** Dateiinhalt als Base64-kodierter String */
  content: string;
  /** MIME-Typ, z.B. "application/pdf" (optional, wird automatisch erkannt) */
  contentType?: string;
}

export interface SendMailOptions {
  from?: string;
  to: string;
  subject: string;
  text: string;
  html?: string;
  cc?: string;
  bcc?: string;
  replyTo?: string;
  attachments?: Attachment[];
}

export interface SendMailResult {
  success: boolean;
  messageId: string;
  from: string;
  to: string;
  subject: string;
  attachments: number;
}

export async function sendEmail(
  cfg: SmtpConfig,
  opts: SendMailOptions
): Promise<SendMailResult> {
  const from = opts.from
    ? opts.from
    : cfg.fromName
    ? `${cfg.fromName} <${cfg.username}>`
    : cfg.username;

  const transporter = nodemailer.createTransport({
    host: cfg.host,
    port: cfg.port,
    secure: cfg.secure,
    auth: {
      user: cfg.username,
      pass: cfg.password,
    },
    tls: { rejectUnauthorized: false },
  });

  const info = await transporter.sendMail({
    from,
    to: opts.to,
    cc: opts.cc,
    bcc: opts.bcc,
    replyTo: opts.replyTo,
    subject: opts.subject,
    text: opts.text,
    html: opts.html,
    attachments: opts.attachments?.map((a) => ({
      filename: a.filename,
      content: Buffer.from(a.content, "base64"),
      contentType: a.contentType,
    })),
  });

  return {
    success: true,
    messageId: info.messageId,
    from,
    to: opts.to,
    subject: opts.subject,
    attachments: opts.attachments?.length ?? 0,
  };
}
