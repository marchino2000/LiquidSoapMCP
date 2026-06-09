import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdtemp, writeFile, rm, access, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const execFileAsync = promisify(execFile);

const VERSION_RE = /version\s+v(\d+\.\d+\.\d+)/;
const CONTAINER_PATH = "/data/liquidsoap.liq";
const DOCKER_TIMEOUT_MS = 5 * 60_000;
const INFO_TIMEOUT_MS = 10_000;
const MAX_BUFFER = 10 * 1024 * 1024;

export interface ErrorBlock {
  file: string;
  line: number;
  column: string;
  message: string;
  raw: string;
}

export interface ValidationResult {
  ok: boolean;
  exitCode: number;
  version: string;
  image: string;
  stdout: string;
  stderr: string;
  errors: ErrorBlock[];
  imageMissing: boolean;
}

export interface DockerAvailability {
  ok: boolean;
  error?: string;
}

export function extractVersion(content: string): string | null {
  const head = content.split("\n").slice(0, 30).join("\n");
  const m = head.match(VERSION_RE);
  return m ? m[1] : null;
}

export async function checkDockerAvailable(): Promise<DockerAvailability> {
  try {
    await execFileAsync("docker", ["info"], { timeout: INFO_TIMEOUT_MS });
    return { ok: true };
  } catch (e: unknown) {
    const err = e as NodeJS.ErrnoException & { stderr?: string };
    if (err?.code === "ENOENT") {
      return {
        ok: false,
        error:
          "`docker` not found on PATH. Install Docker Desktop or add the docker CLI to PATH.",
      };
    }
    const detail = err?.stderr?.toString().trim() || err?.message || String(e);
    return {
      ok: false,
      error: `Docker daemon unreachable: ${detail}. Start Docker Desktop and retry.`,
    };
  }
}

export async function readScriptFile(path: string): Promise<string> {
  if (!path.endsWith(".liq")) {
    throw new Error(`Not a .liq file: ${path}`);
  }
  try {
    await access(path);
  } catch {
    throw new Error(`File not found: ${path}`);
  }
  return readFile(path, "utf8");
}

export async function runDockerCheck(opts: {
  hostPath: string;
  version: string;
}): Promise<ValidationResult> {
  const { hostPath, version } = opts;
  const image = `savonet/liquidsoap:v${version}`;
  const args = [
    "run",
    "--rm",
    "-v",
    `${hostPath}:${CONTAINER_PATH}:ro`,
    image,
    "liquidsoap",
    "--check",
    CONTAINER_PATH,
  ];

  let stdout = "";
  let stderr = "";
  let exitCode = 0;

  try {
    const res = await execFileAsync("docker", args, {
      env: { ...process.env, MSYS_NO_PATHCONV: "1" },
      maxBuffer: MAX_BUFFER,
      timeout: DOCKER_TIMEOUT_MS,
    });
    stdout = res.stdout;
    stderr = res.stderr;
  } catch (e: unknown) {
    const err = e as NodeJS.ErrnoException & {
      stdout?: string;
      stderr?: string;
    };
    stdout = err?.stdout?.toString() ?? "";
    stderr = err?.stderr?.toString() ?? err?.message ?? String(e);
    exitCode = typeof err?.code === "number" ? err.code : 1;
  }

  const combined = `${stderr}\n${stdout}`;
  const imageMissing =
    /manifest unknown|not found: manifest unknown|repository .* not found|pull access denied/i.test(
      combined
    );

  return {
    ok: exitCode === 0,
    exitCode,
    version,
    image,
    stdout,
    stderr,
    errors: parseLiquidsoapErrors(combined, hostPath),
    imageMissing,
  };
}

const ERROR_HEADER_RE =
  /At\s+(\S+),\s+line\s+(\d+),\s+char\s+([\d-]+):\s*\n?\s*((?:.|\n)*?)(?=\nAt\s+|\n\s*$|$)/g;

export function parseLiquidsoapErrors(
  output: string,
  hostPath: string
): ErrorBlock[] {
  const blocks: ErrorBlock[] = [];
  const seen = new Set<string>();
  for (const m of output.matchAll(ERROR_HEADER_RE)) {
    const file = m[1] === CONTAINER_PATH ? hostPath : m[1];
    const line = Number(m[2]);
    const column = m[3];
    const message = m[4].trim().split("\n").slice(0, 6).join("\n");
    // Compiler emits both `Error N:` and `Warning N:` blocks under the same
    // `At <file>, line ..., char ...:` header. Only treat real errors as
    // failures; warnings travel through the warnings channel instead.
    if (!/\bError\s+-?\d+:/.test(message)) continue;
    const key = `${file}:${line}:${column}:${message}`;
    if (seen.has(key)) continue;
    seen.add(key);
    blocks.push({ file, line, column, message, raw: m[0].trim() });
  }
  return blocks;
}

export async function withTempScript<T>(
  content: string,
  fn: (path: string) => Promise<T>
): Promise<T> {
  const dir = await mkdtemp(join(tmpdir(), "liquidsoap-mcp-"));
  const path = join(dir, "liquidsoap.liq");
  try {
    await writeFile(path, content, "utf8");
    return await fn(path);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

export interface DeprecationWarning {
  rule: string;
  message: string;
}

export function runDeprecationChecks(script: string): DeprecationWarning[] {
  const warnings: DeprecationWarning[] = [];

  if (/\bnull\s*\(\s*\)/.test(script)) {
    warnings.push({
      rule: "deprecated-null-call",
      message: "Use of deprecated `null()` call. Use `null` constant instead.",
    });
  }

  if (
    /\binsert_metadata\s*\(/.test(script) &&
    !/\.\s*insert_metadata\s*\(/.test(script)
  ) {
    warnings.push({
      rule: "deprecated-insert-metadata",
      message:
        "Deprecated `insert_metadata` operator. Use `source.insert_metadata()` method instead.",
    });
  }

  if (/\breplaygain\b/.test(script)) {
    warnings.push({
      rule: "deprecated-replaygain",
      message: "`replaygain` is deprecated. Use `normalize_track_gain` instead.",
    });
  }

  return warnings;
}
