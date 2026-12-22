// Argus's own tools for an agent that runs in a process of its own (an ACP agent), where the in-process server the
// Agent SDK takes cannot reach: the same server, over MCP's streamable HTTP on a loopback port that lives as long as
// the agent. The address is given only to that agent, with a token made for it, so nothing else on the machine can
// put things on its canvas.

import { randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { createServer, type IncomingMessage } from "node:http";
import type { AddressInfo } from "node:net";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import type { Transport } from "@modelcontextprotocol/sdk/shared/transport.js";
import { type ArgusHooks, createArgusServer } from "./argus-server.ts";

export interface ArgusHttp {
  url: string;
  token: string;
  close(): void;
}

export async function serveArgus(hooks: ArgusHooks): Promise<ArgusHttp> {
  const token = randomBytes(32).toString("base64url");
  const want = Buffer.from(`Bearer ${token}`);
  const allowed = (req: IncomingMessage): boolean => {
    const given = Buffer.from(String(req.headers.authorization ?? ""));
    return given.length === want.length && timingSafeEqual(given, want);
  };
  // an agent may connect more than once (it reconnects, or its sub-agents do): a server for each connection
  const open = new Map<string, StreamableHTTPServerTransport>();
  const server = createServer(async (req, res) => {
    try {
      if (!allowed(req)) return void res.writeHead(401).end();
      const id = String(req.headers["mcp-session-id"] ?? "");
      const known = open.get(id);
      if (known) return await known.handleRequest(req, res);
      if (id) return void res.writeHead(404).end();
      const transport = new StreamableHTTPServerTransport({
        sessionIdGenerator: randomUUID,
        onsessioninitialized: (sid) => void open.set(sid, transport),
        onsessionclosed: (sid) => void open.delete(sid),
      });
      await createArgusServer(hooks).instance.connect(transport as Transport);
      await transport.handleRequest(req, res);
    } catch {
      if (!res.headersSent) res.writeHead(500).end();
    }
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/mcp`,
    token,
    close: () => {
      for (const t of open.values()) void t.close();
      server.close();
      server.closeAllConnections();
    },
  };
}
