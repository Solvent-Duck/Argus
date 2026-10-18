import type { IncomingMessage } from "node:http";
import { describe, expect, it } from "vitest";
import { parseConfig } from "../src/config.ts";
import { isTrustedRequest, safeRunName } from "../src/server.ts";
import { prompt } from "../src/stance.ts";

const req = (headers: Record<string, string>) => ({ headers }) as unknown as IncomingMessage;

describe("bridge guards", () => {
  it("accepts same-machine requests", () => {
    expect(isTrustedRequest(req({ host: "localhost:8787" }))).toBe(true);
    expect(isTrustedRequest(req({ host: "127.0.0.1:8787", origin: "http://localhost:5173" }))).toBe(true);
  });
  it("rejects other origins and rebinding hosts", () => {
    expect(isTrustedRequest(req({ host: "localhost:8787", origin: "https://evil.example" }))).toBe(false);
    expect(isTrustedRequest(req({ host: "evil.example:8787" }))).toBe(false);
  });
  it("only serves plain run file names", () => {
    expect(safeRunName("2026-10-14T18-00-00.jsonl")).toBe(true);
    expect(safeRunName("../secrets.jsonl")).toBe(false);
    expect(safeRunName("a/b.jsonl")).toBe(false);
  });
});

describe("config", () => {
  it("separates flags from the first prompt", () => {
    const c = parseConfig(["--port", "9000", "--allow-code", "is", "oil", "good?"], {});
    expect(c.port).toBe(9000);
    expect(c.allowCode).toBe(true);
    expect(c.firstPrompt).toBe("is oil good?");
    expect(c.stanceOn).toBe(false);
  });

  it("refuses to start when npm took a bridge flag as its own, rather than reading its value as a prompt", () => {
    // what `npm run start --workspace @argus/bridge --runs-dir X` hands the bridge
    expect(() => parseConfig(["X"], { npm_config_runs_dir: "true" })).toThrow(
      /npm read --runs-dir as its own option.*npm start -- --runs-dir/,
    );
    expect(() => parseConfig(["--fake"], { npm_config_no_distill: "true" })).toThrow(/--no-distill/);
    expect(parseConfig(["--runs-dir", "X"], {}).firstPrompt).toBe("");
  });
});

describe("stance prompt", () => {
  it("numbers claims so answers can reference them by index", () => {
    const p = prompt(["A rises", "B falls"], [{ url: "https://x.com", text: "body" }]);
    expect(p).toContain("1. A rises\n2. B falls");
    expect(p).toContain('<source url="https://x.com">');
  });
});
