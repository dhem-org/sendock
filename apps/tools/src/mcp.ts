import { readFileSync } from "node:fs";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";

// Load the fixed public snapshot once. Tool inputs never reach the filesystem.
const read = (name: string) => JSON.parse(readFileSync(new URL(name, import.meta.url), "utf8"));
const guides = new Map(Object.entries<string>(read("guides.json")));
const sections = [...guides].flatMap(([guide, body]) =>
  body.split(/\n(?=## )/).map((section) => ({ guide, section: section.trim() })),
);
interface Operation {
  operationId: string;
  description: string;
}
const spec: {
  paths: Record<string, Record<string, Operation>>;
  components: { schemas: Record<string, unknown> };
} = read("openapi.json");
const operations = Object.entries(spec.paths).flatMap(([path, methods]) =>
  Object.entries(methods).map(([method, operation]) => ({
    method: method.toUpperCase(),
    path,
    operation,
  })),
);
const server = new McpServer({ name: "sendock-docs", version: "0.1.0" });
const annotations = { readOnlyHint: true, openWorldHint: false };
function result(value: unknown, isError = false) {
  return {
    content: [
      { type: "text" as const, text: typeof value === "string" ? value : JSON.stringify(value) },
    ],
    isError,
  };
}
const name = z.string().trim().min(1).max(100);
server.registerTool(
  "search_docs",
  {
    description:
      "Find Sendock guide sections by keywords. Returns source names and excerpts for read_guide.",
    annotations,
    inputSchema: { query: z.string().trim().min(1).max(200) },
  },
  ({ query }) => {
    const terms = [...new Set(query.toLowerCase().match(/[\p{L}\p{N}_]+/gu))];
    const hits = sections
      .map(({ guide, section }) => {
        const heading = section.split("\n", 1)[0] ?? "";
        const title = `${guide} ${heading}`.toLowerCase();
        const body = section.toLowerCase();
        let score = 0,
          first = body.length;
        for (const term of terms) {
          if (title.includes(term)) score += 3;
          const index = body.indexOf(term);
          if (index !== -1) {
            score++;
            first = Math.min(first, index);
          }
        }
        const start = first === body.length ? 0 : Math.max(0, first - 120);
        return { guide, heading, score, excerpt: section.slice(start, start + 650) };
      })
      .filter((hit) => hit.score > 0)
      .sort((a, b) => b.score - a.score)
      .slice(0, 6);
    return result(hits);
  },
);
server.registerTool(
  "read_guide",
  {
    description: `Read a complete Markdown guide, including SDK examples and troubleshooting. Names: ${[...guides.keys()].join(", ")}.`,
    annotations,
    inputSchema: { guide: name },
  },
  ({ guide }) => {
    const body = guides.get(guide);
    return body ? result(body) : result({ available: [...guides.keys()] }, true);
  },
);
server.registerTool(
  "discover_api",
  {
    description:
      "Omit name to list public methods, paths, operation IDs and schemas. Supply an exact operationId or schema name for the OpenAPI definition, e.g. marketingQuery or MarketingChange. Documentation only; never submit contact data.",
    annotations,
    inputSchema: { name: name.optional() },
  },
  ({ name }) => {
    const schemas = spec.components.schemas;
    if (!name)
      return result({
        operations: operations.map(({ method, path, operation: { operationId, description } }) => ({
          method,
          path,
          operationId,
          description,
        })),
        schemas: Object.keys(schemas),
      });
    const match = operations.find(({ operation }) => operation.operationId === name);
    if (match) return result(match);
    if (Object.hasOwn(schemas, name)) return result(schemas[name]);
    return result("Unknown public operation or schema. Omit name for the index.", true);
  },
);
await server.connect(new StdioServerTransport());
