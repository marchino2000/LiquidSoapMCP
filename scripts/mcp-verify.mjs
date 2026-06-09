import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const transport = new StdioClientTransport({
  command: process.execPath,
  args: ["build/index.js"],
});
const client = new Client({ name: "verify", version: "0.0.1" }, { capabilities: {} });
await client.connect(transport);

const tools = (await client.listTools()).tools.map((t) => t.name).sort();
console.log("tools:", tools);

async function call(label, name, args) {
  const r = await client.callTool({ name, arguments: args });
  console.log(`\n=== ${label} ===`);
  console.log("isError:", r.isError ?? false);
  const txt = r.content[0].text;
  console.log(txt.length > 800 ? txt.slice(0, 800) + "\n…[truncated]" : txt);
}

await call("get_version", "get_version", {});
await call("list_versions", "list_versions", {});
await call("list_sections default", "list_sections", {});
await call("list_sections v2.3.0", "list_sections", { version: "2.3.0" });
await call("list_sections bogus", "list_sections", { version: "9.9.9" });
await call("get_documentation reference v2.4.2", "get_documentation", { section: "reference", version: "2.4.2", max_length: 400 });
await call("search_functions crossfade default", "search_functions", { query: "crossfade" });
await call("get_changelog v2.4.0", "get_changelog", { version: "2.4.0" });

await client.close();
