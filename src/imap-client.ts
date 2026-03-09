import { ImapFlow, type FetchMessageObject, type ListResponse } from "imapflow";
import type { MailConfig } from "./config.js";

export interface MailSummary {
  uid: string;
  subject: string;
  from: string;
  date: string;
  seen: boolean;
  hasAttachments: boolean;
}

export interface MailDetail {
  uid: string;
  subject: string;
  from: string;
  to: string;
  date: string;
  textBody: string;
  htmlBody: string;
  attachments: string[];
}

export type SearchField = "subject" | "from" | "body" | "all";

function buildSearchQuery(query: string, field: SearchField): object {
  switch (field) {
    case "subject":
      return { subject: query };
    case "from":
      return { from: query };
    case "body":
      return { body: query };
    case "all":
      return { or: [{ subject: query }, { from: query }, { body: query }] };
  }
}

function createClient(cfg: MailConfig): ImapFlow {
  return new ImapFlow({
    host: cfg.host,
    port: cfg.port,
    secure: cfg.secure,
    auth: {
      user: cfg.username,
      pass: cfg.password,
    },
    logger: false,
  });
}

// ---------------------------------------------------------------------------
// Move email
// ---------------------------------------------------------------------------

export async function moveEmail(
  cfg: MailConfig,
  uid: string,
  targetFolder: string,
  sourceFolder?: string
): Promise<{ uid: string; from: string; to: string }> {
  const source = sourceFolder ?? cfg.inboxFolder;
  const client = createClient(cfg);
  await client.connect();
  try {
    await client.mailboxOpen(source);
    await client.messageMove(`${uid}`, targetFolder, { uid: true });
    return { uid, from: source, to: targetFolder };
  } finally {
    await client.logout();
  }
}

// ---------------------------------------------------------------------------
// Folder listing
// ---------------------------------------------------------------------------

export async function listFolders(cfg: MailConfig): Promise<string[]> {
  const client = createClient(cfg);
  await client.connect();
  try {
    const list: ListResponse[] = await client.list();
    return list.map((f) => f.path);
  } finally {
    await client.logout();
  }
}

// ---------------------------------------------------------------------------
// Email listing
// ---------------------------------------------------------------------------

export async function listEmails(
  cfg: MailConfig,
  folder?: string,
  onlyUnread = false,
  limit?: number
): Promise<MailSummary[]> {
  const targetFolder = folder ?? cfg.inboxFolder;
  const maxCount = limit ?? cfg.maxEmails;
  const client = createClient(cfg);
  await client.connect();
  try {
    const mailbox = await client.mailboxOpen(targetFolder, { readOnly: true });
    const totalMessages = mailbox.exists;
    if (totalMessages === 0) return [];

    // Fetch the newest `maxCount` messages
    const start = Math.max(1, totalMessages - maxCount + 1);
    const range = `${start}:${totalMessages}`;

    const query = onlyUnread ? { seen: false } : {};
    const summaries: MailSummary[] = [];

    for await (const msg of client.fetch(range, {
      uid: true,
      flags: true,
      envelope: true,
      bodyStructure: true,
    })) {
      if (onlyUnread && msg.flags?.has("\\Seen")) continue;

      const envelope = msg.envelope;
      const subject = envelope?.subject ?? "(kein Betreff)";
      const from = envelope?.from?.[0]
        ? formatAddress(envelope.from[0])
        : "(unbekannt)";
      const date = envelope?.date?.toISOString() ?? "";
      const seen = msg.flags?.has("\\Seen") ?? false;
      const hasAttachments = checkHasAttachments(msg);

      summaries.push({
        uid: String(msg.uid),
        subject,
        from,
        date,
        seen,
        hasAttachments,
      });
    }

    // Newest first
    return summaries.reverse();
  } finally {
    await client.logout();
  }
}

// ---------------------------------------------------------------------------
// Email detail
// ---------------------------------------------------------------------------

export async function getEmail(
  cfg: MailConfig,
  uid: string,
  folder?: string
): Promise<MailDetail | null> {
  const targetFolder = folder ?? cfg.inboxFolder;
  const client = createClient(cfg);
  await client.connect();
  try {
    await client.mailboxOpen(targetFolder, { readOnly: true });

    const messages = await client.fetchAll(`${uid}`, {
      uid: true,
      flags: true,
      envelope: true,
      source: true,
    }, { uid: true });

    if (!messages || messages.length === 0) return null;

    const msg = messages[0];
    const envelope = msg.envelope;
    const subject = envelope?.subject ?? "(kein Betreff)";
    const from = envelope?.from?.[0] ? formatAddress(envelope.from[0]) : "";
    const to = envelope?.to?.map(formatAddress).join(", ") ?? "";
    const date = envelope?.date?.toISOString() ?? "";

    // Parse body from raw source
    const { textBody, htmlBody, attachments } = await parseBody(
      client,
      uid,
      targetFolder
    );

    return { uid, subject, from, to, date, textBody, htmlBody, attachments };
  } finally {
    await client.logout();
  }
}

// ---------------------------------------------------------------------------
// Search
// ---------------------------------------------------------------------------

export async function searchEmails(
  cfg: MailConfig,
  query: string,
  field: SearchField = "all",
  folder?: string,
  limit?: number
): Promise<MailSummary[]> {
  const targetFolder = folder ?? cfg.inboxFolder;
  const maxCount = limit ?? 20;
  const client = createClient(cfg);
  await client.connect();
  try {
    await client.mailboxOpen(targetFolder, { readOnly: true });

    const searchQuery = buildSearchQuery(query, field);
    const uids = await client.search(searchQuery, { uid: true });

    if (!uids || uids.length === 0) return [];

    // Newest first via slice
    const recentUids = uids.slice(-maxCount).reverse();
    const uidRange = recentUids.join(",");

    const summaries: MailSummary[] = [];
    for await (const msg of client.fetch(uidRange, {
      uid: true,
      flags: true,
      envelope: true,
      bodyStructure: true,
    }, { uid: true })) {
      const envelope = msg.envelope;
      summaries.push({
        uid: String(msg.uid),
        subject: envelope?.subject ?? "(kein Betreff)",
        from: envelope?.from?.[0] ? formatAddress(envelope.from[0]) : "",
        date: envelope?.date?.toISOString() ?? "",
        seen: msg.flags?.has("\\Seen") ?? false,
        hasAttachments: checkHasAttachments(msg),
      });
    }

    return summaries;
  } finally {
    await client.logout();
  }
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function formatAddress(addr: { name?: string; address?: string }): string {
  if (addr.name && addr.address) return `${addr.name} <${addr.address}>`;
  return addr.address ?? addr.name ?? "(unbekannt)";
}

function checkHasAttachments(msg: FetchMessageObject): boolean {
  const structure = msg.bodyStructure;
  if (!structure) return false;
  const check = (part: typeof structure): boolean => {
    if (part.disposition?.toLowerCase() === "attachment") return true;
    if (part.childNodes) return part.childNodes.some(check);
    return false;
  };
  return check(structure);
}

async function parseBody(
  client: ImapFlow,
  uid: string,
  _folder: string
): Promise<{ textBody: string; htmlBody: string; attachments: string[] }> {
  let textBody = "";
  let htmlBody = "";
  const attachments: string[] = [];

  // Download full message and parse with built-in capability of imapflow
  const download = await client.download(`${uid}`, undefined, { uid: true });
  if (!download) return { textBody, htmlBody, attachments };

  const chunks: Buffer[] = [];
  for await (const chunk of download.content) {
    chunks.push(chunk);
  }
  const raw = Buffer.concat(chunks).toString("utf-8");

  // Simple MIME boundary parser
  const { text, html, files } = parseMimeText(raw);
  textBody = text;
  htmlBody = html;
  attachments.push(...files);

  return { textBody, htmlBody, attachments };
}

function parseMimeText(raw: string): {
  text: string;
  html: string;
  files: string[];
} {
  let text = "";
  let html = "";
  const files: string[] = [];

  // Extract Content-Type from top-level headers
  const boundaryMatch = raw.match(/Content-Type:.*?boundary="?([^"\r\n;]+)"?/i);
  if (!boundaryMatch) {
    // Not multipart – check if the whole body is text/plain or text/html
    const ctMatch = raw.match(/Content-Type:\s*(text\/\w+)/i);
    const bodyStart = raw.indexOf("\r\n\r\n");
    const body = bodyStart >= 0 ? raw.slice(bodyStart + 4) : raw;
    if (ctMatch?.[1]?.toLowerCase() === "text/html") {
      html = decodeTransferEncoding(raw, body);
    } else {
      text = decodeTransferEncoding(raw, body);
    }
    return { text, html, files };
  }

  const boundary = boundaryMatch[1].trim();
  const parts = raw.split(`--${boundary}`);

  for (const part of parts) {
    if (part.startsWith("--") || part.trim() === "") continue;
    const headerEnd = part.indexOf("\r\n\r\n");
    if (headerEnd < 0) continue;

    const headers = part.slice(0, headerEnd);
    const body = part.slice(headerEnd + 4);

    const ctMatch = headers.match(/Content-Type:\s*([^;\r\n]+)/i);
    const contentType = ctMatch?.[1]?.trim().toLowerCase() ?? "";
    const dispositionMatch = headers.match(/Content-Disposition:\s*([^;\r\n]*)/i);
    const disposition = dispositionMatch?.[1]?.trim().toLowerCase() ?? "";
    const filenameMatch = headers.match(/filename[*]?=["']?([^"'\r\n;]+)/i);

    if (filenameMatch || disposition.startsWith("attachment")) {
      files.push(filenameMatch?.[1]?.trim() ?? "(unbekannte Datei)");
      continue;
    }

    if (contentType === "text/plain" && !text) {
      text = decodeTransferEncoding(headers, body);
    } else if (contentType === "text/html" && !html) {
      html = decodeTransferEncoding(headers, body);
    }
  }

  return { text, html, files };
}

function decodeTransferEncoding(headers: string, body: string): string {
  const encMatch = headers.match(/Content-Transfer-Encoding:\s*([^\r\n]+)/i);
  const encoding = encMatch?.[1]?.trim().toLowerCase() ?? "7bit";

  if (encoding === "base64") {
    try {
      return Buffer.from(body.replace(/\s/g, ""), "base64").toString("utf-8");
    } catch {
      return body;
    }
  }
  if (encoding === "quoted-printable") {
    return body
      .replace(/=\r?\n/g, "")
      .replace(/=([0-9A-Fa-f]{2})/g, (_, hex) =>
        String.fromCharCode(parseInt(hex, 16))
      );
  }
  return body;
}
