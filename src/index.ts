#!/usr/bin/env node

import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
  Tool,
} from "@modelcontextprotocol/sdk/types.js";
import fetch from "node-fetch";
import {
  extractVersion,
  checkDockerAvailable,
  runDockerCheck,
  withTempScript,
  runDeprecationChecks,
  readScriptFile,
  type ValidationResult,
  type DeprecationWarning,
} from "./dockerValidator.js";

const DOC_HOST = "https://www.liquidsoap.info";

// Map of known Liquidsoap versions → documentation path under DOC_HOST.
// Add new versions here as Liquidsoap releases them.
const LIQUIDSOAP_VERSIONS: Record<string, { docPath: string }> = {
  "2.4.3": { docPath: "doc-2.4.3" },
  "2.4.2": { docPath: "doc-2.4.2" },
  "2.4.1": { docPath: "doc-2.4.1" },
  "2.4.0": { docPath: "doc-2.4.0" },
  "2.3.3": { docPath: "doc-2.3.3" },
  "2.3.2": { docPath: "doc-2.3.2" },
  "2.3.1": { docPath: "doc-2.3.1" },
  "2.3.0": { docPath: "doc-2.3.0" },
  "2.2.5": { docPath: "doc-2.2.5" },
  "2.2.4": { docPath: "doc-2.2.4" },
  "2.2.3": { docPath: "doc-2.2.3" },
  "2.2.2": { docPath: "doc-2.2.2" },
  "2.2.1": { docPath: "doc-2.2.1" },
  "2.2.0": { docPath: "doc-2.2.0" },
};

const KNOWN_VERSIONS = Object.keys(LIQUIDSOAP_VERSIONS);
// Default = newest known. Keep LIQUIDSOAP_VERSIONS ordered newest-first.
const DEFAULT_VERSION = KNOWN_VERSIONS[0];

const SECTION_DESCRIPTIONS: Record<string, string> = {
  language: "Complete language reference including syntax, types, functions, and modules",
  reference: "Core API reference with all built-in functions and operators",
  protocols: "Supported protocols (HTTP, Icecast, HLS, etc.)",
  settings: "Runtime configuration settings",
  ffmpeg: "FFmpeg integration and filters",
  quickstart: "Getting started tutorial",
  cookbook: "Common recipes and patterns",
  encoding_formats: "Audio and video encoding formats",
  migrating: "Migration notes and changelog between Liquidsoap versions",
};

const SECTION_PATHS: Record<string, string> = {
  language: "language.html",
  reference: "reference.html",
  protocols: "protocols.html",
  settings: "settings.html",
  ffmpeg: "ffmpeg.html",
  quickstart: "quick_start.html",
  cookbook: "cookbook.html",
  encoding_formats: "encoding_formats.html",
  migrating: "migrating.html",
};

const SECTION_NAMES = Object.keys(SECTION_DESCRIPTIONS);

function resolveVersion(input: unknown): string {
  if (input === undefined || input === null || input === "") {
    return DEFAULT_VERSION;
  }
  if (typeof input !== "string") {
    throw new Error(`\`version\` must be a string. Known: ${KNOWN_VERSIONS.join(", ")}.`);
  }
  if (!LIQUIDSOAP_VERSIONS[input]) {
    throw new Error(
      `Unknown Liquidsoap version: "${input}". Known versions: ${KNOWN_VERSIONS.join(", ")}. Call \`list_versions\` to enumerate.`
    );
  }
  return input;
}

function docBase(version: string): string {
  return `${DOC_HOST}/${LIQUIDSOAP_VERSIONS[version].docPath}`;
}

function sectionUrl(version: string, section: string): string {
  const path = SECTION_PATHS[section];
  if (!path) {
    throw new Error(
      `Unknown section: "${section}". Available: ${SECTION_NAMES.join(", ")}.`
    );
  }
  return `${docBase(version)}/${path}`;
}

function listSectionsForVersion(version: string) {
  return SECTION_NAMES.map((name) => ({
    name,
    description: SECTION_DESCRIPTIONS[name],
    url: sectionUrl(version, name),
  }));
}

// Cache for fetched documentation
const docCache = new Map<string, { content: string; timestamp: number }>();
const CACHE_TTL = 1000 * 60 * 60; // 1 hour

/**
 * Fetch documentation with caching
 */
async function fetchDocumentation(url: string): Promise<string> {
  const cached = docCache.get(url);
  if (cached && Date.now() - cached.timestamp < CACHE_TTL) {
    return cached.content;
  }

  try {
    const response = await fetch(url);
    if (!response.ok) {
      throw new Error(`HTTP ${response.status}: ${response.statusText}`);
    }
    const content = await response.text();
    docCache.set(url, { content, timestamp: Date.now() });
    return content;
  } catch (error) {
    throw new Error(`Failed to fetch documentation: ${error}`);
  }
}

/**
 * Extract text content from HTML
 */
function extractTextFromHtml(html: string): string {
  // Remove script and style elements
  let text = html.replace(/<script\b[^<]*(?:(?!<\/script>)<[^<]*)*<\/script>/gi, "");
  text = text.replace(/<style\b[^<]*(?:(?!<\/style>)<[^<]*)*<\/style>/gi, "");

  // Remove HTML tags but preserve line breaks
  text = text.replace(/<br\s*\/?>/gi, "\n");
  text = text.replace(/<\/p>/gi, "\n\n");
  text = text.replace(/<\/div>/gi, "\n");
  text = text.replace(/<\/li>/gi, "\n");
  text = text.replace(/<[^>]+>/g, "");

  // Decode HTML entities
  text = text
    .replace(/&nbsp;/g, " ")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&");

  // Clean up whitespace
  text = text.replace(/\n\s*\n\s*\n/g, "\n\n");
  text = text.trim();

  return text;
}

/**
 * Search for functions in the documentation
 */
async function searchFunctions(query: string, version: string): Promise<string> {
  const referenceUrl = sectionUrl(version, "reference");
  const html = await fetchDocumentation(referenceUrl);

  // Extract function definitions (this is a simplified search)
  const lines = html.split("\n");
  const results: string[] = [];
  const queryLower = query.toLowerCase();

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (line.toLowerCase().includes(queryLower)) {
      // Get context around the match
      const start = Math.max(0, i - 2);
      const end = Math.min(lines.length, i + 3);
      const context = lines.slice(start, end).join("\n");
      results.push(extractTextFromHtml(context));
    }
  }

  if (results.length === 0) {
    return `No functions found matching "${query}" in Liquidsoap ${version}. Try a different search term.`;
  }

  return `Found ${results.length} matches for "${query}" (Liquidsoap ${version}):\n\n${results.slice(0, 10).join("\n---\n")}`;
}

/**
 * Get examples for common tasks
 */
function getExamples(task: string): string {
  const examples: Record<string, string> = {
    "basic-stream": `# Basic radio stream from a playlist
playlist = playlist("/path/to/playlist.m3u")
output.icecast(%mp3, host="localhost", port=8000, password="hackme", mount="radio", playlist)`,

    "crossfade": `# Crossfade between tracks
playlist = playlist("/path/to/playlist.m3u")
playlist = crossfade(playlist)
output.icecast(%mp3, host="localhost", port=8000, password="hackme", mount="radio", playlist)`,

    "fallback": `# Fallback to another source when primary fails
primary = input.http("http://primary-stream.com/live")
backup = playlist("/path/to/backup.m3u")
radio = fallback(track_sensitive=false, [primary, backup])
output.icecast(%mp3, host="localhost", port=8000, password="hackme", mount="radio", radio)`,

    "metadata": `# Add custom metadata
s = playlist("/path/to/playlist.m3u")
s = insert_metadata(s)
s.insert_metadata([("artist", "Custom Artist"), ("title", "Custom Title")])
output.icecast(%mp3, host="localhost", port=8000, password="hackme", mount="radio", s)`,

    "normalize": `# Normalize audio levels using LUFS
playlist = playlist("/path/to/playlist.m3u")
playlist = normalize_track_gain(playlist)
output.icecast(%mp3, host="localhost", port=8000, password="hackme", mount="radio", playlist)`,

    "blank-detection": `# Detect and skip blank audio
playlist = playlist("/path/to/playlist.m3u")
playlist = blank.strip(playlist)
output.icecast(%mp3, host="localhost", port=8000, password="hackme", mount="radio", playlist)`,

    "hls-output": `# Output as HLS stream
radio = playlist("/path/to/playlist.m3u")
output.file.hls(
  playlist="live.m3u8",
  "/path/to/output/",
  radio
)`,

    "harbor": `# Accept input via HTTP (Harbor)
live = input.harbor("live", port=8080, password="hackme")
playlist = playlist("/path/to/playlist.m3u")
radio = fallback(track_sensitive=false, [live, playlist])
output.icecast(%mp3, host="localhost", port=8000, password="hackme", mount="radio", radio)`,

    "cron": `# Schedule tasks with cron
# Play a jingle every hour at minute 0
jingle = single("/path/to/jingle.mp3")
cron.add(predicate="0 * * * *", fun() begin
  jingle.seek(0.0)
end)`,

    "encoding-formats": `# Different encoding formats

# MP3
%mp3(bitrate=128)

# AAC
%fdkaac(bitrate=64, afterburner=true, aot="mpeg4_aac_lc")

# Opus
%opus(bitrate=96, application="audio", signal="music")

# Vorbis
%vorbis(quality=0.5)

# FLAC
%flac(compression=5)`,
  };

  const taskLower = task.toLowerCase();
  for (const [key, example] of Object.entries(examples)) {
    if (key.includes(taskLower) || taskLower.includes(key)) {
      return `Example for "${task}":\n\n${example}`;
    }
  }

  // Return all available examples
  const availableExamples = Object.keys(examples).join(", ");
  return `No specific example found for "${task}". Available examples: ${availableExamples}`;
}

function formatValidationReport(
  result: ValidationResult,
  warnings: DeprecationWarning[],
  label: string
): string {
  const lines: string[] = [];
  lines.push(`# Liquidsoap validation: ${label}`);
  lines.push(`Image: \`${result.image}\` | exit code: ${result.exitCode}`);
  lines.push("");

  if (result.ok) {
    lines.push(`✅ Passes \`liquidsoap --check\` against ${result.image}.`);
  } else {
    lines.push(`❌ Validation failed.`);
    if (result.imageMissing) {
      lines.push("");
      lines.push(
        `Image tag \`${result.image}\` was not found on Docker Hub. The version header in the script likely does not match a real Liquidsoap release.`
      );
    }
    if (result.errors.length > 0) {
      lines.push("");
      lines.push("## Errors");
      for (const err of result.errors) {
        lines.push(
          `- ${err.file}:${err.line} (char ${err.column}) — ${err.message.replace(/\n/g, " ")}`
        );
      }
    } else {
      const blob = (result.stderr || result.stdout).trim();
      if (blob) {
        lines.push("");
        lines.push("## Compiler output");
        lines.push("```");
        lines.push(blob.slice(0, 4000));
        lines.push("```");
      }
    }
  }

  if (warnings.length > 0) {
    lines.push("");
    lines.push("## Deprecation warnings (preflight regex)");
    for (const w of warnings) {
      lines.push(`- ${w.message}`);
    }
  }

  return lines.join("\n");
}

/**
 * Main server
 */
const server = new Server(
  {
    name: "liquidsoap-mcp-server",
    version: "1.0.0",
  },
  {
    capabilities: {
      tools: {},
    },
  }
);

// Define available tools
const tools: Tool[] = [
  {
    name: "get_version",
    description: `Get this server's default Liquidsoap version (${DEFAULT_VERSION}) and the list of versions it knows about.`,
    inputSchema: {
      type: "object",
      properties: {},
    },
  },
  {
    name: "list_versions",
    description: "List all Liquidsoap versions this server knows documentation paths for, with their doc URLs and a marker for the default.",
    inputSchema: {
      type: "object",
      properties: {},
    },
  },
  {
    name: "get_documentation",
    description: `Fetch a specific section of the Liquidsoap documentation for the requested version (default ${DEFAULT_VERSION}). Use \`list_versions\` to see known versions.`,
    inputSchema: {
      type: "object",
      properties: {
        section: {
          type: "string",
          description: `Documentation section to fetch. Available: ${SECTION_NAMES.join(", ")}`,
          enum: SECTION_NAMES,
        },
        version: {
          type: "string",
          description: `Liquidsoap version to fetch docs for. Default: ${DEFAULT_VERSION}. Known: ${KNOWN_VERSIONS.join(", ")}.`,
          enum: KNOWN_VERSIONS,
        },
        max_length: {
          type: "number",
          description: "Maximum length of returned content in characters (default: 50000)",
        },
      },
      required: ["section"],
    },
  },
  {
    name: "search_functions",
    description: `Search for functions or operators in the Liquidsoap API reference for the requested version (default ${DEFAULT_VERSION}).`,
    inputSchema: {
      type: "object",
      properties: {
        query: {
          type: "string",
          description: "Search term (function name, keyword, or description)",
        },
        version: {
          type: "string",
          description: `Liquidsoap version to search in. Default: ${DEFAULT_VERSION}.`,
          enum: KNOWN_VERSIONS,
        },
      },
      required: ["query"],
    },
  },
  {
    name: "get_changelog",
    description: `Get the changelog / migration notes for the requested Liquidsoap version (default ${DEFAULT_VERSION}). Fetches the live migrating.html page for the version.`,
    inputSchema: {
      type: "object",
      properties: {
        version: {
          type: "string",
          description: `Liquidsoap version. Default: ${DEFAULT_VERSION}.`,
          enum: KNOWN_VERSIONS,
        },
      },
    },
  },
  {
    name: "get_examples",
    description: "Get code examples for common LiquidSoap tasks",
    inputSchema: {
      type: "object",
      properties: {
        task: {
          type: "string",
          description: "Task to get an example for (e.g., 'crossfade', 'fallback', 'normalize', 'hls-output', 'harbor', 'cron', 'blank-detection', 'metadata', 'encoding-formats')",
        },
      },
      required: ["task"],
    },
  },
  {
    name: "list_sections",
    description: `List all documentation sections with their URL for the requested version (default ${DEFAULT_VERSION}).`,
    inputSchema: {
      type: "object",
      properties: {
        version: {
          type: "string",
          description: `Liquidsoap version. Default: ${DEFAULT_VERSION}.`,
          enum: KNOWN_VERSIONS,
        },
      },
    },
  },
  {
    name: "validate_script_syntax",
    description:
      "Validate a LiquidSoap script by running `liquidsoap --check` inside the official savonet/liquidsoap Docker image. Detects parser and type errors. Resolves the image tag from the script header (`# ... version v<X.Y.Z>`) unless overridden by the `version` arg. Requires Docker to be installed and the daemon running.",
    inputSchema: {
      type: "object",
      properties: {
        script: {
          type: "string",
          description:
            "LiquidSoap script content. Written to a temp file before validation. Provide either `script` or `script_path`, not both.",
        },
        script_path: {
          type: "string",
          description:
            "Absolute host path to an existing .liq file. Mounted read-only into the container. Provide either `script` or `script_path`, not both.",
        },
        version: {
          type: "string",
          description:
            "Override the Liquidsoap version tag (e.g. '2.4.2'). Falls back to the version header inside the script.",
        },
      },
    },
  },
];

// List tools handler
server.setRequestHandler(ListToolsRequestSchema, async () => {
  return { tools };
});

// Call tool handler
server.setRequestHandler(CallToolRequestSchema, async (request) => {
  const { name, arguments: args } = request.params;

  try {
    switch (name) {
      case "get_version": {
        return {
          content: [
            {
              type: "text",
              text: JSON.stringify({
                default_version: DEFAULT_VERSION,
                default_documentation_base: docBase(DEFAULT_VERSION),
                known_versions: KNOWN_VERSIONS,
                server_version: "1.0.0",
              }, null, 2),
            },
          ],
        };
      }

      case "list_versions": {
        const payload = {
          default: DEFAULT_VERSION,
          versions: KNOWN_VERSIONS.map((v) => ({
            version: v,
            doc_path: LIQUIDSOAP_VERSIONS[v].docPath,
            documentation_base: docBase(v),
            is_default: v === DEFAULT_VERSION,
          })),
        };
        return {
          content: [{ type: "text", text: JSON.stringify(payload, null, 2) }],
        };
      }

      case "list_sections": {
        const version = resolveVersion(args?.version);
        const sections = listSectionsForVersion(version);
        return {
          content: [
            {
              type: "text",
              text: JSON.stringify({ version, sections }, null, 2),
            },
          ],
        };
      }

      case "get_documentation": {
        if (!args) {
          throw new Error("Missing arguments");
        }
        const section = args.section as string;
        const version = resolveVersion(args.version);
        const maxLength = (args.max_length as number) || 50000;

        if (!SECTION_PATHS[section]) {
          throw new Error(`Unknown section: ${section}. Available: ${SECTION_NAMES.join(", ")}`);
        }

        const url = sectionUrl(version, section);
        const html = await fetchDocumentation(url);
        let text = extractTextFromHtml(html);

        if (text.length > maxLength) {
          text = text.substring(0, maxLength) + "\n\n[Content truncated. Use max_length parameter to adjust.]";
        }

        return {
          content: [
            {
              type: "text",
              text: `# Liquidsoap ${version} — ${section}\n\nSource: ${url}\n\n${text}`,
            },
          ],
        };
      }

      case "search_functions": {
        if (!args) {
          throw new Error("Missing arguments");
        }
        const query = args.query as string;
        const version = resolveVersion(args.version);
        const results = await searchFunctions(query, version);

        return {
          content: [
            {
              type: "text",
              text: results,
            },
          ],
        };
      }

      case "get_changelog": {
        const version = resolveVersion(args?.version);
        const url = sectionUrl(version, "migrating");
        let body: string;
        try {
          const html = await fetchDocumentation(url);
          body = extractTextFromHtml(html);
        } catch (e) {
          body = `Could not fetch migrating.html: ${e instanceof Error ? e.message : String(e)}`;
        }
        const header = `# Liquidsoap ${version} — changelog / migration notes\n\nSource: ${url}\n`;
        return {
          content: [
            {
              type: "text",
              text: `${header}\n${body}`,
            },
          ],
        };
      }

      case "get_examples": {
        if (!args) {
          throw new Error("Missing arguments");
        }
        const task = args.task as string;
        const example = getExamples(task);

        return {
          content: [
            {
              type: "text",
              text: example,
            },
          ],
        };
      }

      case "validate_script_syntax": {
        if (!args) {
          throw new Error("Missing arguments");
        }
        const script = args.script as string | undefined;
        const scriptPath = args.script_path as string | undefined;
        const versionOverride = args.version as string | undefined;

        if (!script && !scriptPath) {
          throw new Error(
            "Provide either `script` (content) or `script_path` (absolute file path)."
          );
        }
        if (script && scriptPath) {
          throw new Error(
            "Provide only one of `script` or `script_path`, not both."
          );
        }

        const content = scriptPath ? await readScriptFile(scriptPath) : script!;
        const label = scriptPath ?? "<inline script>";

        const version = versionOverride ?? extractVersion(content);
        if (!version) {
          return {
            content: [
              {
                type: "text",
                text:
                  "No version header detected in script. Expected a line like:\n" +
                  "  # This Liquidsoap script is created for version v2.4.2\n\n" +
                  "Provide a `version` argument (e.g. \"2.4.2\") or add the header, then retry.",
              },
            ],
            isError: true,
          };
        }

        const docker = await checkDockerAvailable();
        if (!docker.ok) {
          return {
            content: [{ type: "text", text: `Docker unavailable: ${docker.error}` }],
            isError: true,
          };
        }

        const warnings = runDeprecationChecks(content);

        const result: ValidationResult = scriptPath
          ? await runDockerCheck({ hostPath: scriptPath, version })
          : await withTempScript(content, (p) =>
              runDockerCheck({ hostPath: p, version })
            );

        return {
          content: [
            {
              type: "text",
              text: formatValidationReport(result, warnings, label),
            },
          ],
          isError: !result.ok,
        };
      }

      default:
        throw new Error(`Unknown tool: ${name}`);
    }
  } catch (error) {
    const errorMessage = error instanceof Error ? error.message : String(error);
    return {
      content: [
        {
          type: "text",
          text: `Error: ${errorMessage}`,
        },
      ],
      isError: true,
    };
  }
});

/**
 * Start the server
 */
async function main() {
  const transport = new StdioServerTransport();
  await server.connect(transport);
  console.error("LiquidSoap MCP Server running on stdio");
}

main().catch((error) => {
  console.error("Server error:", error);
  process.exit(1);
});
