import { mkdtemp, mkdir, writeFile, rm, access, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Writable, type Readable } from "node:stream";
import Dockerode from "dockerode";
import tarfs from "tar-fs";

const VERSION_RE = /version\s+v(\d+\.\d+\.\d+)/;
const CONTAINER_DIR = "/data";
const SCRIPT_NAME = "liquidsoap.liq";
const CONTAINER_PATH = `${CONTAINER_DIR}/${SCRIPT_NAME}`;
const DOCKER_TIMEOUT_MS = 5 * 60_000;
const STREAM_FLUSH_MS = 3_000;

// Daemon reports a missing/unpullable image with one of these phrases.
const IMAGE_MISSING_RE =
  /manifest unknown|not found: manifest unknown|repository .* not found|pull access denied|no such image/i;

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

export interface ContainerRun {
  stdout: string;
  stderr: string;
  exitCode: number;
  image: string;
  imageMissing: boolean;
}

let dockerInstance: Dockerode | null = null;

// Dockerode auto-detects the socket: /var/run/docker.sock on Linux/macOS,
// the //./pipe/docker_engine named pipe on Windows. Honor DOCKER_HOST when set.
function getDocker(): Dockerode {
  if (!dockerInstance) dockerInstance = new Dockerode();
  return dockerInstance;
}

export function extractVersion(content: string): string | null {
  const head = content.split("\n").slice(0, 30).join("\n");
  const m = head.match(VERSION_RE);
  return m ? m[1] : null;
}

export async function checkDockerAvailable(): Promise<DockerAvailability> {
  try {
    await getDocker().ping();
    return { ok: true };
  } catch (e: unknown) {
    const msg = (e as Error)?.message ?? String(e);
    return {
      ok: false,
      error:
        `Docker daemon unreachable: ${msg}. Start Docker Desktop, or — if the ` +
        `server runs in a container — mount the host socket ` +
        `(-v /var/run/docker.sock:/var/run/docker.sock), then retry.`,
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

function collector() {
  const chunks: Buffer[] = [];
  const w = new Writable({
    write(chunk, _enc, cb) {
      chunks.push(Buffer.from(chunk));
      cb();
    },
  });
  return { w, text: () => Buffer.concat(chunks).toString("utf8") };
}

function awaitStreamFlush(stream: Readable): Promise<void> {
  return new Promise<void>((resolve) => {
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      resolve();
    };
    stream.on("end", finish);
    stream.on("close", finish);
    // Fallback: don't hang if the attach stream already drained.
    setTimeout(finish, STREAM_FLUSH_MS);
  });
}

// Stage the script in a local temp dir, tar it (with its `data/` parent), and
// hand the tar stream to `fn` for upload via putArchive. No bind mount, so the
// host-vs-container path mismatch that breaks `-v` mounts cannot occur.
async function withScriptTar<T>(
  content: string,
  fn: (tar: Readable) => Promise<T>
): Promise<T> {
  const root = await mkdtemp(join(tmpdir(), "liquidsoap-mcp-"));
  const dataDir = join(root, "data");
  await mkdir(dataDir);
  await writeFile(join(dataDir, SCRIPT_NAME), content, "utf8");
  try {
    // Pack the root so the archive carries `data/liquidsoap.liq`; extracting at
    // "/" then creates /data and the script inside the container.
    //
    // Force explicit, world-readable modes. The savonet image runs liquidsoap
    // as a non-root user, and on Windows hosts file mode bits don't survive the
    // pack — without this the unpacked files land mode 000 and the container
    // user gets "Permission denied".
    const pack = tarfs.pack(root, {
      map: (header) => {
        header.uid = 0;
        header.gid = 0;
        header.mode = header.type === "directory" ? 0o755 : 0o644;
        return header;
      },
    });
    return await fn(pack as unknown as Readable);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

async function ensureImage(docker: Dockerode, image: string): Promise<void> {
  try {
    await docker.getImage(image).inspect();
    return; // already present locally
  } catch {
    // not present — pull below
  }
  const stream = (await docker.pull(image)) as Readable;
  await new Promise<void>((resolve, reject) => {
    docker.modem.followProgress(stream, (err) =>
      err ? reject(err) : resolve()
    );
  });
}

// Run `liquidsoap <command>` inside savonet/liquidsoap:v<version> via the Docker
// Engine API (dockerode). The script is uploaded into the container with
// putArchive — no docker CLI binary and no bind mount required.
export async function runLiquidsoapContainer(opts: {
  script: string;
  version: string;
  command: string[];
  network?: string;
}): Promise<ContainerRun> {
  const image = `savonet/liquidsoap:v${opts.version}`;
  const docker = getDocker();

  let stdout = "";
  let stderr = "";
  let exitCode = 0;
  let container: Dockerode.Container | undefined;

  try {
    await ensureImage(docker, image);

    container = await docker.createContainer({
      Image: image,
      Cmd: opts.command,
      WorkingDir: CONTAINER_DIR,
      Tty: false,
      HostConfig: opts.network ? { NetworkMode: opts.network } : {},
    });

    await withScriptTar(opts.script, (tar) =>
      container!.putArchive(tar, { path: "/" })
    );

    const stream = (await container.attach({
      stream: true,
      stdout: true,
      stderr: true,
    })) as unknown as Readable;
    const out = collector();
    const err = collector();
    container.modem.demuxStream(stream, out.w, err.w);

    const timer = setTimeout(() => {
      container?.kill().catch(() => {});
    }, DOCKER_TIMEOUT_MS);
    try {
      await container.start();
      const waitRes = await container.wait();
      exitCode = waitRes.StatusCode;
    } finally {
      clearTimeout(timer);
    }

    await awaitStreamFlush(stream);
    stdout = out.text();
    stderr = err.text();
  } catch (e: unknown) {
    stderr = (e as Error)?.message ?? String(e);
    exitCode = exitCode || 125;
  } finally {
    if (container) await container.remove({ force: true }).catch(() => {});
  }

  const combined = `${stderr}\n${stdout}`;
  return {
    stdout,
    stderr,
    exitCode,
    image,
    imageMissing: IMAGE_MISSING_RE.test(combined),
  };
}

export async function runDockerCheck(opts: {
  script: string;
  version: string;
  displayPath?: string;
}): Promise<ValidationResult> {
  const run = await runLiquidsoapContainer({
    script: opts.script,
    version: opts.version,
    // savonet/liquidsoap's ENTRYPOINT is `/usr/bin/liquidsoap`; Cmd is appended
    // to it, so the args here must NOT repeat `liquidsoap`.
    command: ["--check", CONTAINER_PATH],
  });

  const combined = `${run.stderr}\n${run.stdout}`;
  return {
    ok: run.exitCode === 0,
    exitCode: run.exitCode,
    version: opts.version,
    image: run.image,
    stdout: run.stdout,
    stderr: run.stderr,
    errors: parseLiquidsoapErrors(combined, opts.displayPath ?? CONTAINER_PATH),
    imageMissing: run.imageMissing,
  };
}

const ERROR_HEADER_RE =
  /At\s+(\S+),\s+line\s+(\d+),\s+char\s+([\d-]+):\s*\n?\s*((?:.|\n)*?)(?=\nAt\s+|\n\s*$|$)/g;

export function parseLiquidsoapErrors(
  output: string,
  displayPath: string
): ErrorBlock[] {
  const blocks: ErrorBlock[] = [];
  const seen = new Set<string>();
  for (const m of output.matchAll(ERROR_HEADER_RE)) {
    const file = m[1] === CONTAINER_PATH ? displayPath : m[1];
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

export { CONTAINER_PATH };
