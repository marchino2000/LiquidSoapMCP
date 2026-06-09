import {
  extractVersion,
  checkDockerAvailable,
  runDockerCheck,
  withTempScript,
  runDeprecationChecks,
} from "../build/dockerValidator.js";

const GOOD = `# This Liquidsoap script is created for version v2.4.2
log.level.set(4)
s = sine()
output.dummy(s)
`;

const BAD = `# This Liquidsoap script is created for version v2.4.2
log.level.set(4)
s = sine(
output.dummy(s)
`;

const DEPRECATED = `# This Liquidsoap script is created for version v2.4.2
x = null()
s = sine()
output.dummy(s)
`;

function dump(label, r) {
  console.log(`\n=== ${label} ===`);
  console.log({ ok: r.ok, exitCode: r.exitCode, image: r.image, errors: r.errors });
  if (!r.ok) console.log("stderr (first 400):", r.stderr.slice(0, 400));
}

console.log("extractVersion GOOD:", extractVersion(GOOD));
console.log("extractVersion none:", extractVersion("no header here"));
console.log("deprecation DEPRECATED:", runDeprecationChecks(DEPRECATED));

const docker = await checkDockerAvailable();
console.log("\ndocker available:", docker);
if (!docker.ok) process.exit(1);

const r1 = await withTempScript(GOOD, (p) =>
  runDockerCheck({ hostPath: p, version: "2.4.2" })
);
dump("GOOD", r1);

const r2 = await withTempScript(BAD, (p) =>
  runDockerCheck({ hostPath: p, version: "2.4.2" })
);
dump("BAD (parse error expected)", r2);
