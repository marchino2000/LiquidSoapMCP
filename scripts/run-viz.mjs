import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const transport = new StdioClientTransport({
  command: process.execPath,
  args: ["build/index.js"],
});
const client = new Client({ name: "run-viz", version: "0.0.1" }, { capabilities: {} });
await client.connect(transport);

const res = await client.callTool({
  name: "visualize_script_sources",
  arguments: { script_path: "C:/temp/lsviz/radio.liq", direction: "TD" },
});

console.log("isError:", res.isError ?? false);
console.log(res.content[0].text);

await client.close();
