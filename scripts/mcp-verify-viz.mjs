import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const GOOD = `# This Liquidsoap script is created for version v2.4.3
music = playlist("/tmp/music")
jingles = playlist("/tmp/jingles")
radio = fallback(track_sensitive=false, [music, jingles])
radio = mksafe(radio)
radio = normalize_track_gain(radio)
output.dummy(radio)
`;

const FALLIBLE = `# This Liquidsoap script is created for version v2.4.3
music = playlist("/tmp/music")
output.dummy(music)
`;

const BAD = `# This Liquidsoap script is created for version v2.4.3
s = sine(
output.dummy(s)
`;

const transport = new StdioClientTransport({
  command: process.execPath,
  args: ["build/index.js"],
});
const client = new Client({ name: "verify", version: "0.0.1" }, { capabilities: {} });
await client.connect(transport);

const list = (await client.listTools()).tools.map((t) => t.name).sort();
console.log("tools:", list);

async function call(label, args) {
  const r = await client.callTool({ name: "visualize_script_sources", arguments: args });
  console.log(`\n=== ${label} ===`);
  console.log("isError:", r.isError ?? false);
  const t = r.content[0].text;
  console.log(t.length > 1600 ? t.slice(0, 1600) + "\n…[truncated]" : t);
}

await call("GOOD inline TD", { script: GOOD });
await call("GOOD inline LR", { script: GOOD, direction: "LR" });
await call("FALLIBLE (should fail with hint)", { script: FALLIBLE });
await call("BAD parse error", { script: BAD });

await client.close();
