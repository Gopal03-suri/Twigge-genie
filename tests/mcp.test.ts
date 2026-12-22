import { describe, expect, it } from "vitest";
import { createTwiggyMcpHandler } from "@/mcp/server";
import { createAuthService } from "@/server/auth";
import { createMemoryAuthRepository } from "./helpers/memory-auth-repo";

function mcpPost(
  body: Record<string, unknown>,
  token?: string
): Request {
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    Accept: "application/json, text/event-stream",
  };
  if (token !== undefined) {
    headers.Authorization = `Bearer ${token}`;
  }
  return new Request("http://localhost:3000/mcp", {
    method: "POST",
    headers,
    body: JSON.stringify(body),
  });
}

async function parseMcpResponse(response: Response): Promise<unknown> {
  const text = await response.text();
  const contentType = response.headers.get("content-type") ?? "";
  if (contentType.includes("text/event-stream")) {
    const dataLine = text
      .split(/\r?\n/)
      .find((line) => line.startsWith("data:"));
    if (!dataLine) {
      throw new Error(`No SSE data line found in response: ${text}`);
    }
    return JSON.parse(dataLine.slice(5).trim());
  }
  return JSON.parse(text);
}

describe("MCP /mcp endpoint", () => {
  it("returns 401 when bearer token is missing, invalid, or expired", async () => {
    let nowMs = Date.UTC(2026, 11, 21, 10, 0, 0);
    const { repo } = createMemoryAuthRepository();
    const auth = createAuthService(repo, () => new Date(nowMs));
    const handler = createTwiggyMcpHandler(auth);

    const noTokenRes = await handler(
      mcpPost({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/list",
      })
    );
    expect(noTokenRes.status).toBe(401);
    expect(noTokenRes.headers.get("www-authenticate")).toContain("Bearer");

    const badTokenRes = await handler(
      mcpPost(
        {
          jsonrpc: "2.0",
          id: 2,
          method: "tools/list",
        },
        "tg_not_a_real_token"
      )
    );
    expect(badTokenRes.status).toBe(401);

    const { token } = await auth.issueEvalToken({
      diet: "veg",
      allergens: [],
      city: "Bengaluru",
      budget: 300,
    });
    // Advance past 24h eval token expiry.
    nowMs += 24 * 60 * 60 * 1000 + 1000;
    const expiredRes = await handler(
      mcpPost(
        {
          jsonrpc: "2.0",
          id: 3,
          method: "tools/list",
        },
        token
      )
    );
    expect(expiredRes.status).toBe(401);
  });

  it("lists whoami and returns only the authenticated user's diet and city", async () => {
    const { repo } = createMemoryAuthRepository();
    const auth = createAuthService(repo);
    const handler = createTwiggyMcpHandler(auth);

    const userA = await auth.issueEvalToken({
      diet: "jain",
      allergens: ["gluten"],
      city: "Mumbai",
      budget: 400,
    });
    const userB = await auth.issueEvalToken({
      diet: "nonveg",
      allergens: ["shellfish"],
      city: "Chennai",
      budget: 500,
    });

    const listRes = await handler(
      mcpPost(
        {
          jsonrpc: "2.0",
          id: 1,
          method: "tools/list",
          params: {},
        },
        userA.token
      )
    );
    expect(listRes.status).toBe(200);
    const listBody = (await parseMcpResponse(listRes)) as {
      result: { tools: Array<{ name: string }> };
    };
    expect(listBody.result.tools.map((t) => t.name)).toContain("whoami");

    const callARes = await handler(
      mcpPost(
        {
          jsonrpc: "2.0",
          id: 2,
          method: "tools/call",
          params: {
            name: "whoami",
            arguments: {},
          },
        },
        userA.token
      )
    );
    expect(callARes.status).toBe(200);
    const callABody = (await parseMcpResponse(callARes)) as {
      result: {
        content: Array<{ type: string; text: string }>;
        structuredContent?: { diet: string; city: string };
      };
    };
    expect(JSON.parse(callABody.result.content[0]!.text)).toEqual({
      diet: "jain",
      city: "Mumbai",
    });

    const callBRes = await handler(
      mcpPost(
        {
          jsonrpc: "2.0",
          id: 3,
          method: "tools/call",
          params: {
            name: "whoami",
            arguments: {},
          },
        },
        userB.token
      )
    );
    expect(callBRes.status).toBe(200);
    const callBBody = (await parseMcpResponse(callBRes)) as {
      result: { content: Array<{ type: string; text: string }> };
    };
    expect(JSON.parse(callBBody.result.content[0]!.text)).toEqual({
      diet: "nonveg",
      city: "Chennai",
    });
  });
});
