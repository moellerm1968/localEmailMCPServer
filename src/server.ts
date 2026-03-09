import http from "http";
import { randomUUID, timingSafeEqual } from "crypto";
import express from "express";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
} from "@modelcontextprotocol/sdk/types.js";
import fs from "fs/promises";
import path from "path";
import { lookup as mimeLookup } from "mime-types";
import { loadConfig, loadSmtpConfig, validateConfig, loadAuthToken } from "./config.js";
import {
  listFolders,
  listEmails,
  getEmail,
  searchEmails,
  moveEmail,
  type SearchField,
} from "./imap-client.js";
import { sendEmail } from "./smtp-client.js";

const config = loadConfig();
validateConfig(config);
const smtpConfig = loadSmtpConfig();

function createMcpServer(): Server {
const server = new Server(
  { name: "mailmcp", version: "1.0.0" },
  { capabilities: { tools: {} } }
);

// ---------------------------------------------------------------------------
// Tool definitions
// ---------------------------------------------------------------------------

server.setRequestHandler(ListToolsRequestSchema, async () => ({
  tools: [
    {
      name: "list_folders",
      description:
        "Listet alle verfügbaren E-Mail-Ordner auf dem IMAP-Server auf.",
      inputSchema: {
        type: "object",
        properties: {},
        required: [],
      },
    },
    {
      name: "list_emails",
      description:
        "Listet E-Mails in einem Ordner auf (neuste zuerst). " +
        "Gibt UID, Betreff, Absender, Datum, Lesestatus und Anhänge zurück. " +
        "Standardmäßig wird der konfigurierte INBOX-Ordner verwendet.",
      inputSchema: {
        type: "object",
        properties: {
          folder: {
            type: "string",
            description: "Ordnername (optional, Standard: konfiguriertes INBOX)",
          },
          limit: {
            type: "number",
            description:
              "Maximale Anzahl zurückgegebener E-Mails (Standard: 50, Max: 200)",
            minimum: 1,
            maximum: 200,
          },
          only_unread: {
            type: "boolean",
            description: "Nur ungelesene E-Mails zurückgeben (Standard: false)",
          },
        },
        required: [],
      },
    },
    {
      name: "get_email",
      description:
        "Liest den vollständigen Inhalt einer E-Mail anhand ihrer UID. " +
        "Gibt Betreff, Absender, Empfänger, Datum, Text-Body, HTML-Body und Dateianhänge zurück.",
      inputSchema: {
        type: "object",
        properties: {
          uid: {
            type: "string",
            description: "Die UID der E-Mail (aus list_emails / search_emails).",
          },
          folder: {
            type: "string",
            description:
              "Ordner, in dem sich die E-Mail befindet (optional, Standard: INBOX).",
          },
        },
        required: ["uid"],
      },
    },
    {
      name: "search_emails",
      description:
        "Durchsucht einen Ordner nach E-Mails anhand eines Suchbegriffs.",
      inputSchema: {
        type: "object",
        properties: {
          query: {
            type: "string",
            description: "Suchbegriff",
          },
          folder: {
            type: "string",
            description:
              "Ordner, in dem gesucht werden soll (optional, Standard: INBOX).",
          },
          limit: {
            type: "number",
            description: "Maximale Anzahl zurückgegebener Ergebnisse (Standard: 20)",
            minimum: 1,
            maximum: 100,
          },
          search_in: {
            type: "string",
            enum: ["subject", "from", "body", "all"],
            description:
              "Suchfeld: subject, from, body oder all (Standard: all).",
          },
        },
        required: ["query"],
      },
    },
    {
      name: "send_email",
      description: "Sendet eine E-Mail via SMTP.",
      inputSchema: {
        type: "object",
        properties: {
          to: {
            type: "string",
            description: "Empf\u00e4nger-Adresse(n), kommagetrennt bei mehreren.",
          },
          subject: {
            type: "string",
            description: "Betreff der E-Mail.",
          },
          text: {
            type: "string",
            description: "Reiner Text-Inhalt der E-Mail.",
          },
          html: {
            type: "string",
            description: "HTML-Inhalt der E-Mail (optional, erg\u00e4nzt text).",
          },
          cc: {
            type: "string",
            description: "CC-Empf\u00e4nger (optional, kommagetrennt).",
          },
          bcc: {
            type: "string",
            description: "BCC-Empf\u00e4nger (optional, kommagetrennt).",
          },
          reply_to: {
            type: "string",
            description: "Reply-To Adresse (optional).",
          },
          attachments: {
            type: "array",
            description: "Dateianhänge (optional).",
            items: {
              type: "object",
              properties: {
                filename: {
                  type: "string",
                  description: "Dateiname inkl. Endung, z.B. \"bericht.pdf\".",
                },
                content: {
                  type: "string",
                  description: "Dateiinhalt als Base64-kodierter String.",
                },
                contentType: {
                  type: "string",
                  description: "MIME-Typ, z.B. \"application/pdf\" (optional).",
                },
              },
              required: ["filename", "content"],
            },
          },
        },
        required: ["to", "subject", "text"],
      },
    },
    {
      name: "move_email",
      description:
        "Verschiebt eine E-Mail anhand ihrer UID in einen anderen Ordner.",
      inputSchema: {
        type: "object",
        properties: {
          uid: {
            type: "string",
            description: "Die UID der zu verschiebenden E-Mail.",
          },
          target_folder: {
            type: "string",
            description: "Zielordner, z.B. \"INBOX.Archiv\" oder \"INBOX.Spam\".",
          },
          source_folder: {
            type: "string",
            description:
              "Quellordner (optional, Standard: konfiguriertes INBOX).",
          },
        },
        required: ["uid", "target_folder"],
      },
    },
    {
      name: "send_local_file",
      description:
        "Liest eine lokale Datei vom Server-Dateisystem und verschickt sie als E-Mail-Anhang via SMTP. " +
        "Betreff und Text-Body sind optional und werden aus dem Dateinamen abgeleitet, wenn nicht angegeben.",
      inputSchema: {
        type: "object",
        properties: {
          from: {
            type: "string",
            description: "Absender-Adresse (optional, Standard: konfigurierter SMTP-Absender).",
          },
          to: {
            type: "string",
            description: "Empfänger-Adresse(n), kommagetrennt bei mehreren.",
          },
          file_path: {
            type: "string",
            description: "Absoluter oder relativer Pfad zur Datei auf dem Server-Dateisystem.",
          },
          subject: {
            type: "string",
            description: "Betreff (optional, Standard: Dateiname).",
          },
          text: {
            type: "string",
            description: "Text-Body der E-Mail (optional).",
          },
          cc: {
            type: "string",
            description: "CC-Empfänger (optional, kommagetrennt).",
          },
          bcc: {
            type: "string",
            description: "BCC-Empfänger (optional, kommagetrennt).",
          },
        },
        required: ["to", "file_path"],
      },
    },
    {
      name: "get_inbox_config",
      description:
        "Zeigt die aktuelle Serverkonfiguration an (Host, User, INBOX-Ordner). Passwort wird nicht zurückgegeben.",
      inputSchema: {
        type: "object",
        properties: {},
        required: [],
      },
    },
  ],
}));

// ---------------------------------------------------------------------------
// Tool call handler
// ---------------------------------------------------------------------------

server.setRequestHandler(CallToolRequestSchema, async (request) => {
  const { name, arguments: args = {} } = request.params;

  try {
    switch (name) {
      case "list_folders": {
        const folders = await listFolders(config);
        return text({ folders, count: folders.length });
      }

      case "list_emails": {
        const folder = stringArg(args, "folder");
        const limit = numberArg(args, "limit");
        const onlyUnread = boolArg(args, "only_unread");
        const emails = await listEmails(config, folder, onlyUnread, limit);
        return text({
          folder: folder ?? config.inboxFolder,
          count: emails.length,
          emails,
        });
      }

      case "get_email": {
        const uid = stringArg(args, "uid");
        if (!uid) return errorText("'uid' ist erforderlich.");
        const folder = stringArg(args, "folder");
        const detail = await getEmail(config, uid, folder);
        if (!detail) return errorText(`E-Mail mit UID ${uid} nicht gefunden.`);
        return text(detail);
      }

      case "search_emails": {
        const query = stringArg(args, "query");
        if (!query) return errorText("'query' ist erforderlich.");
        const folder = stringArg(args, "folder");
        const limit = numberArg(args, "limit");
        const searchIn = (stringArg(args, "search_in") ?? "all") as SearchField;
        const emails = await searchEmails(config, query, searchIn, folder, limit);
        return text({
          folder: folder ?? config.inboxFolder,
          query,
          searchIn,
          count: emails.length,
          emails,
        });
      }

      case "send_email": {
        const to = stringArg(args, "to");
        if (!to) return errorText("'to' ist erforderlich.");
        const subject = stringArg(args, "subject");
        if (!subject) return errorText("'subject' ist erforderlich.");
        const bodyText = stringArg(args, "text");
        if (!bodyText) return errorText("'text' ist erforderlich.");
        const html = stringArg(args, "html");
        const cc = stringArg(args, "cc");
        const bcc = stringArg(args, "bcc");
        const replyTo = stringArg(args, "reply_to");
        const attachments = Array.isArray(args.attachments)
          ? (args.attachments as Array<{ filename: string; content: string; contentType?: string }>)
          : undefined;
        const result = await sendEmail(smtpConfig, { to, subject, text: bodyText, html, cc, bcc, replyTo, attachments });
        return text(result);
      }

      case "send_local_file": {
        const to = stringArg(args, "to");
        if (!to) return errorText("'to' ist erforderlich.");
        const filePath = stringArg(args, "file_path");
        if (!filePath) return errorText("'file_path' ist erforderlich.");
        const resolvedPath = path.resolve(filePath);
        let fileBuffer: Buffer;
        try {
          fileBuffer = await fs.readFile(resolvedPath);
        } catch (e) {
          const msg = e instanceof Error ? e.message : String(e);
          return errorText(`Datei konnte nicht gelesen werden: ${msg}`);
        }
        const filename = path.basename(resolvedPath);
        const contentType = (mimeLookup(filename) || "application/octet-stream") as string;
        const from = stringArg(args, "from");
        const subject = stringArg(args, "subject") ?? filename;
        const bodyText = stringArg(args, "text") ?? `Siehe Anhang: ${filename}`;
        const cc = stringArg(args, "cc");
        const bcc = stringArg(args, "bcc");
        const result = await sendEmail(smtpConfig, {
          from,
          to,
          subject,
          text: bodyText,
          cc,
          bcc,
          attachments: [{ filename, content: fileBuffer.toString("base64"), contentType }],
        });
        return text(result);
      }

      case "move_email": {
        const uid = stringArg(args, "uid");
        if (!uid) return errorText("'uid' ist erforderlich.");
        const targetFolder = stringArg(args, "target_folder");
        if (!targetFolder) return errorText("'target_folder' ist erforderlich.");
        const sourceFolder = stringArg(args, "source_folder");
        const result = await moveEmail(config, uid, targetFolder, sourceFolder);
        return text({
          success: true,
          message: `E-Mail ${result.uid} wurde von "${result.from}" nach "${result.to}" verschoben.`,
          ...result,
        });
      }

      case "get_inbox_config": {
        return text({
          host: config.host,
          port: config.port,
          username: config.username,
          secure: config.secure,
          inboxFolder: config.inboxFolder,
          maxEmails: config.maxEmails,
        });
      }

      default:
        return errorText(`Unbekanntes Tool: ${name}`);
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return errorText(`Fehler: ${msg}`);
  }
});

  return server;
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function text(data: unknown) {
  return {
    content: [
      {
        type: "text" as const,
        text: JSON.stringify(data, null, 2),
      },
    ],
  };
}

function errorText(msg: string) {
  return { content: [{ type: "text" as const, text: msg }], isError: true };
}

function stringArg(args: Record<string, unknown>, key: string): string | undefined {
  const v = args[key];
  return typeof v === "string" && v.trim() ? v.trim() : undefined;
}

function numberArg(args: Record<string, unknown>, key: string): number | undefined {
  const v = args[key];
  return typeof v === "number" ? v : undefined;
}

function boolArg(args: Record<string, unknown>, key: string): boolean {
  return args[key] === true;
}

// ---------------------------------------------------------------------------
// Start – stdio (lokal) oder HTTP/SSE (Docker / remote)
// ---------------------------------------------------------------------------

const HTTP_PORT = parseInt(process.env.PORT ?? "3272", 10);
const useHttp = process.env.TRANSPORT === "http" || process.env.PORT !== undefined;

if (useHttp) {
  // -------------------------------------------------------------------------
  // Streamable HTTP Transport (MCP spec, SDK ≥ 1.x)
  // One StreamableHTTPServerTransport + Server per client session.
  // -------------------------------------------------------------------------
  const app = express();
  app.use(express.json());

  const transports = new Map<string, StreamableHTTPServerTransport>();

  // Bearer-Token Auth für den /mcp Endpunkt
  const configuredToken = loadAuthToken();
  if (!configuredToken) {
    console.warn("[WARN] MCP_AUTH_TOKEN nicht gesetzt – /mcp Endpunkt ist ungeschützt!");
  }

  app.use("/mcp", (req, res, next) => {
    if (!configuredToken) { next(); return; }
    const authHeader = req.headers["authorization"] ?? "";
    const prefix = "Bearer ";
    if (!authHeader.startsWith(prefix)) {
      res.status(401).json({ error: "Unauthorized" });
      return;
    }
    const incoming = authHeader.slice(prefix.length);
    try {
      const a = Buffer.from(incoming);
      const b = Buffer.from(configuredToken);
      if (a.length !== b.length || !timingSafeEqual(a, b)) {
        res.status(401).json({ error: "Unauthorized" });
        return;
      }
    } catch {
      res.status(401).json({ error: "Unauthorized" });
      return;
    }
    next();
  });

  // Single /mcp endpoint handles initialization (POST), streaming (GET) and
  // notifications (DELETE) for all sessions.
  app.all("/mcp", async (req, res) => {
    const sessionId = req.headers["mcp-session-id"] as string | undefined;

    if (sessionId) {
      // Existing session – route to its transport
      const transport = transports.get(sessionId);
      if (!transport) {
        res.status(404).json({ error: "Session nicht gefunden." });
        return;
      }
      await transport.handleRequest(req, res, req.body);
    } else {
      // New session – create transport + server
      const transport = new StreamableHTTPServerTransport({
        sessionIdGenerator: () => randomUUID(),
        onsessioninitialized: (sid: string) => { transports.set(sid, transport); },
      });
      transport.onclose = () => {
        if (transport.sessionId) transports.delete(transport.sessionId);
      };
      const mcpServer = createMcpServer();
      await mcpServer.connect(transport);
      await transport.handleRequest(req, res, req.body);
    }
  });

  // Health check
  app.get("/health", (_req, res) => {
    res.json({ status: "ok", server: "mailmcp", transport: "streamable-http" });
  });

  const httpServer = http.createServer(app);
  httpServer.listen(HTTP_PORT, () => {
    console.log(`MailMCP Streamable-HTTP Server läuft auf http://0.0.0.0:${HTTP_PORT}`);
    console.log(`  MCP:    ALL  /mcp`);
    console.log(`  Health: GET  /health`);
  });
} else {
  // -------------------------------------------------------------------------
  // Stdio Transport (standard für lokale MCP-Clients)
  // -------------------------------------------------------------------------
  const transport = new StdioServerTransport();
  const server = createMcpServer();
  await server.connect(transport);
}
