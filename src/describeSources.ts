import {
  CONTAINER_PATH,
  parseLiquidsoapErrors,
  runLiquidsoapContainer,
  type ErrorBlock,
} from "./dockerValidator.js";

const DEFAULT_DUMP_DELAY = 0.1;

export interface SourceNode {
  id: string;
  name: string;
  kind: string;
  isBackRef: boolean;
  canonicalId?: string;
  children: SourceNode[];
}

export interface DescribeSourcesResult {
  ok: boolean;
  exitCode: number;
  image: string;
  version: string;
  stdout: string;
  stderr: string;
  roots: SourceNode[];
  errors: ErrorBlock[];
  imageMissing: boolean;
}

export async function runDescribeSources(opts: {
  script: string;
  version: string;
  dumpDelay?: number;
  displayPath?: string;
}): Promise<DescribeSourcesResult> {
  const { script, version } = opts;
  const dumpDelay = opts.dumpDelay ?? DEFAULT_DUMP_DELAY;

  const run = await runLiquidsoapContainer({
    script,
    version,
    network: "none",
    // ENTRYPOINT is `/usr/bin/liquidsoap`; do not repeat it in the command.
    command: [
      "--describe-sources",
      "--dump-delay",
      String(dumpDelay),
      CONTAINER_PATH,
    ],
  });

  const combined = `${run.stderr}\n${run.stdout}`;
  const errors = parseLiquidsoapErrors(combined, opts.displayPath ?? CONTAINER_PATH);
  const roots = errors.length === 0 ? parseDescribeTree(run.stdout) : [];

  return {
    ok: run.exitCode === 0 && errors.length === 0,
    exitCode: run.exitCode,
    image: run.image,
    version,
    stdout: run.stdout,
    stderr: run.stderr,
    roots,
    errors,
    imageMissing: run.imageMissing,
  };
}

const TREE_CHARS = new Set([" ", "│", "├", "└", "─", "·"]);

function nodeColumn(line: string): number {
  for (let i = 0; i < line.length; i++) {
    if (!TREE_CHARS.has(line[i])) return i;
  }
  return -1;
}

const NODE_RE = /^(?<name>[^[]+?)\s*\[(?<kind>[^\]]+)\]\s*(?<backref>\(\*\))?\s*$/;

const SECTION_HEADER_RE = /^(Outputs|Singletons):\s*$/;
const CLOCK_HEADER_RE = /^Clock\b/;
const STOP_RE = /^Shutting down/;

export function parseDescribeTree(stdout: string): SourceNode[] {
  const lines = stdout.split(/\r?\n/);

  const roots: SourceNode[] = [];
  const canonical = new Map<string, SourceNode>();
  let nextId = 0;
  let inSection = false;
  let stack: SourceNode[] = [];

  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i];
    const trimmed = raw.trim();

    if (STOP_RE.test(trimmed)) break;
    if (SECTION_HEADER_RE.test(trimmed)) {
      inSection = true;
      stack = [];
      continue;
    }
    if (CLOCK_HEADER_RE.test(trimmed)) {
      inSection = false;
      stack = [];
      continue;
    }
    if (!inSection || trimmed === "") continue;

    const col = nodeColumn(raw);
    if (col < 0) continue;

    const rest = raw.slice(col);
    const m = rest.match(NODE_RE);
    if (!m?.groups) continue;

    const name = m.groups.name.trim();
    const kind = m.groups.kind.trim();
    const isBackRef = !!m.groups.backref;
    const depth = Math.max(0, Math.floor((col - 2) / 4));

    const node: SourceNode = {
      id: `n${nextId++}`,
      name,
      kind,
      isBackRef,
      children: [],
    };

    const key = `${name}\x00${kind}`;
    if (isBackRef) {
      const canon = canonical.get(key);
      if (canon) node.canonicalId = canon.id;
    } else if (!canonical.has(key)) {
      canonical.set(key, node);
    }

    stack.length = depth;
    const parent = stack[depth - 1];
    if (parent) parent.children.push(node);
    else roots.push(node);
    stack[depth] = node;
  }

  return roots;
}

export interface MermaidOptions {
  direction?: "TD" | "LR";
}

export function toMermaid(roots: SourceNode[], opts: MermaidOptions = {}): string {
  const direction = opts.direction ?? "TD";
  const out: string[] = [`graph ${direction}`];

  const walk = (node: SourceNode) => {
    if (!node.isBackRef) {
      const label = `${escapeLabel(node.name)}<br/><i>${escapeLabel(node.kind)}</i>`;
      out.push(`  ${node.id}["${label}"]`);
    }
    for (const child of node.children) {
      const target = child.isBackRef && child.canonicalId ? child.canonicalId : child.id;
      const edge = child.isBackRef ? "-.->|ref|" : "-->";
      if (!child.isBackRef) walk(child);
      out.push(`  ${node.id} ${edge} ${target}`);
    }
  };

  for (const root of roots) walk(root);

  if (roots.length === 0) {
    out.push(`  empty["No sources parsed"]`);
  }

  return out.join("\n");
}

function escapeLabel(s: string): string {
  return s.replace(/"/g, "&quot;").replace(/\[/g, "&#91;").replace(/\]/g, "&#93;");
}

export function countNodes(roots: SourceNode[]): number {
  let n = 0;
  const walk = (node: SourceNode) => {
    if (!node.isBackRef) n++;
    for (const c of node.children) walk(c);
  };
  for (const r of roots) walk(r);
  return n;
}
