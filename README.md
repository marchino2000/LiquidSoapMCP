[![MseeP.ai Security Assessment Badge](https://mseep.net/pr/splinesreticulating-liquidsoapmcp-badge.png)](https://mseep.ai/app/splinesreticulating-liquidsoapmcp)

[![Verified on MseeP](https://mseep.ai/badge.svg)](https://mseep.ai/app/73aaa99a-1f95-4a39-bcce-9c6a56e7dc52)

<!-- SEO META TAGS -->
<meta name="description" content="Liquidsoap MCP Server: AI-powered, multi-version Liquidsoap documentation (2.2.x – 2.4.x) and real `liquidsoap --check` script validation via Docker, for Claude, ChatGPT, Cursor, and other MCP clients.">
<meta name="keywords" content="Liquidsoap, LiquidSoapMCP, MCP Server, AI streaming, web radio, Icecast, HLS, Claude, ChatGPT, LLM, Model Context Protocol, streaming automation, radio automation, .liq scripts, audio pipelines, multi-version">
<meta property="og:title" content="LiquidSoap MCP Server">
<meta property="og:description" content="Give your AI assistant accurate multi-version Liquidsoap documentation, examples, and real Docker-backed `liquidsoap --check` validation via the Model Context Protocol.">
<meta property="og:type" content="software">
<meta property="og:image" content="https://raw.githubusercontent.com/splinesreticulating/LiquidSoapMCP/main/assets/og-image.png">
<meta name="twitter:card" content="summary_large_image">
<!-- END SEO TAGS -->

# LiquidSoap MCP Server  
### *Version-accurate Liquidsoap scripting across 2.2.x – 2.4.x, with real Docker-backed `liquidsoap --check` validation.*

LLMs get Liquidsoap wrong a lot. Mixing 1.x docs, outdated blog posts, and half-remembered API examples.

**This MCP server fixes that.**

It gives your AI assistant (Claude, ChatGPT, Cursor, Windsurf, etc.) **real Liquidsoap documentation pinned to a specific version**, plus **real script validation** by shelling out to `liquidsoap --check` inside the official `savonet/liquidsoap` Docker image. That makes it finally possible to:

- Understand `.liq` scripts against the exact version you target  
- Generate correct code for 2.2.x, 2.3.x, or 2.4.x  
- Catch real parser and type errors before deploying  
- Fix deprecated usage and 1.x leftovers  
- Explore operators, functions, transitions, and patterns  
- Build web radio pipelines with confidence  

No hallucinations. No version drift. No mystery errors.

---

# Why this exists

Liquidsoap is incredibly powerful, but:

- Documentation varies heavily between versions  
- 1.x and 2.x syntax differs in subtle ways  
- LLMs blend outdated examples into their answers  
- Even the official docs are spread across sections, pages, and changelogs  

**This MCP server gives your AI one job:**  
*Stick to the exact Liquidsoap version you target — and verify with the real compiler.*

It exposes a clean, structured API around the official docs (per version) plus a Docker-backed validator that runs `liquidsoap --check`, so your assistant becomes a reliable Liquidsoap expert.

---

# Features

## Multi-Version Documentation
- Known versions: `2.4.3`, `2.4.2`, `2.4.1`, `2.4.0`, `2.3.3`, `2.3.2`, `2.3.1`, `2.3.0`, `2.2.5` – `2.2.0`.
- Default = newest known version (currently `2.4.3`). Every doc tool accepts an optional `version` arg.  
- Full language reference, core API, protocols, settings, FFmpeg, encoders, cookbook, quickstart, migrating notes — per version.

## Smart Search
- Search functions/operators by name or keyword inside any known version's reference page  
- Search through examples, patterns, and cookbook items  
- Pull per-version changelog / migration notes via `get_changelog`

## Script Assistance
- **Real `liquidsoap --check` validation** via the official `savonet/liquidsoap` Docker image — full parser + type check, not regex.  
- Resolves the image tag from a `# ... version v<X.Y.Z>` script header (overridable via `version` arg).  
- Returns structured `file:line` errors with the host path, not the in-container path.  
- Preflight deprecation warnings (`null()`, `insert_metadata` operator, `replaygain`, …).

## Example Library
Ready-to-use snippets:

- Crossfading  
- Fallback chains  
- Harbor live input  
- HLS output  
- Cron scheduling (`cron.add`, `cron.parse`)  
- Metadata rewriting  
- LUFS normalization  
- Blank detection  
- Multi-output pipelines  

## Fast & Local  
- Docs cached and indexed for instant responses  
- No web requests needed once running  

---

# Demo (example)

Ask:

- “Explain what this Liquidsoap script does.”  
- “Add a fallback before the HLS output.”  
- “Show the docs for `crossfade` in 2.3.3.”  
- “Fix deprecated functions in this script.”  
- “Validate this `.liq` file against Liquidsoap 2.4.3.”  
- “What changed between 2.3.3 and 2.4.3? Use `get_changelog`.”  

Your AI responds using *only* the docs for the version you ask for, and can verify the script with the real compiler.

---

# Installation

## Prerequisites
- Node.js ≥ 18  
- Any MCP-compatible client
- **Docker** with the daemon running, if you want to use `validate_script_syntax`. The first run pulls `savonet/liquidsoap:v<X.Y.Z>` from Docker Hub; subsequent runs are cached.

## Install via npm (recommended)

```bash
npm install -g liquidsoap-mcp-server
```

## Or run from source

```bash
git clone https://github.com/splinesreticulating/LiquidSoapMCP.git
cd LiquidSoapMCP
npm install
npm run build
```

---

# Usage

## Claude Desktop Example

**macOS:**  
`~/Library/Application Support/Claude/claude_desktop_config.json`

**Windows:**  
`%APPDATA%/Claude/claude_desktop_config.json`

```json
{
  "mcpServers": {
    "liquidsoap": {
      "command": "npx",
      "args": ["-y", "liquidsoap-mcp-server"]
    }
  }
}
```

## From source:

```json
{
  "mcpServers": {
    "liquidsoap": {
      "command": "node",
      "args": ["/absolute/path/to/LiquidSoapMCP/build/index.js"]
    }
  }
}
```

## Docker:

```json
{
  "mcpServers": {
    "liquidsoap": {
      "command": "docker",
      "args": [
        "run",
        "-i",
        "--rm",
        "-v",
        "/var/run/docker.sock:/var/run/docker.sock",
        "liquidsoap-mcp-server"
      ]
    }
  }
}
```

The `-v /var/run/docker.sock:/var/run/docker.sock` mount lets the server reach the host Docker daemon (via `dockerode`) to run `liquidsoap --check`. Without it, documentation tools still work but `validate_script_syntax` fails — no daemon to talk to.

> **Security note:** mounting the Docker socket grants the container root-equivalent control of the host Docker daemon. Mount it only when you trust the image and need validation.

On Windows hosts, use the named pipe instead:
```
-v //./pipe/docker_engine://./pipe/docker_engine
```

**Build the image:**
```bash
docker build -t liquidsoap-mcp-server .
```

---

# Supported Tools

## Core Tools

All documentation tools accept an optional `version` argument. Omit it to use the server default, which is always the newest version known to this server (currently `2.4.3`). Call `list_versions` to enumerate known versions and identify the default.

- `get_version` — returns default version, doc base, and list of known versions.
- `list_versions` — full map of known versions to their documentation paths and URLs, with the default marked.
- `list_sections({ version? })` — sections with their resolved URLs for the requested version.
- `get_documentation({ section, version?, max_length? })`
- `search_functions({ query, version? })`
- `get_changelog({ version? })` — fetches `migrating.html` for the version.
- `get_examples({ task })` — version-independent snippets.
- `validate_script_syntax({ script | script_path, version? })` — runs `liquidsoap --check` inside the official `savonet/liquidsoap` Docker image. The image tag is resolved from the script's `# ... version v<X.Y.Z>` header (or via the `version` argument). Requires Docker installed and the daemon running.
- `visualize_script_sources({ script | script_path, version?, direction?, dump_delay? })` — runs `liquidsoap --describe-sources` inside the official Docker image and returns a Mermaid diagram of the resolved operator graph. Surfaces internal operators the source code never names (e.g. `safe_blank`, `track_audio_amplify`, the inner `switch` of a `fallback`). Script must type-check and be non-fallible (wrap with `mksafe`). See [docs/source-graph.md](docs/source-graph.md) for how to read the output.

## Documentation Sections
- `language`
- `reference`
- `protocols`
- `settings`
- `encoding_formats`
- `ffmpeg`
- `quickstart`
- `cookbook`
- `migrating` — migration notes / changelog (also used by `get_changelog`)

## Known Versions
`2.4.3` (default), `2.4.2`, `2.4.1`, `2.4.0`, `2.3.3`, `2.3.2`, `2.3.1`, `2.3.0`, `2.2.5`, `2.2.4`, `2.2.3`, `2.2.2`, `2.2.1`, `2.2.0`. Adding a new release is a one-line change to `KNOWN_VERSIONS` in `src/index.ts`; the newest entry automatically becomes the default.

---

# Roadmap

- [x] Liquidsoap script graph visualization (Mermaid, via `--describe-sources`)  
- [x] Integrate `liquidsoap --check` for full type validation  
- [x] Multi-version switching (2.2.x, 2.3.x, 2.4.x)  
- [ ] Fuzzy search & semantic function lookup  
- [ ] “Explain this error log” tool  
- [ ] Pattern/snippet library  

---

# Contributing

PRs welcome. Especially:

- More examples  
- Better search  
- Doc parsing improvements  
- Additional validation rules  
- MCP integration templates  

---

# Resources

- https://www.liquidsoap.info/doc-2.4.3/ (default version docs)  
- https://hub.docker.com/r/savonet/liquidsoap (official image used for validation)  
- https://modelcontextprotocol.io/  
- https://github.com/modelcontextprotocol/typescript-sdk  

---

# Acknowledgments

Built for the Liquidsoap community, and for the DJs, webradio operators, self-hosters, and audio nerds who want Liquidsoap to be easier, safer, and more fun with AI assistance.

---

## Want to support the project?

**Please star the repo!**  
It helps others discover it and tells me this niche was worth carving out.
