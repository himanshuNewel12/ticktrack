// Builds the client release package (findings R-05, T-03).
//
//   node scripts/release/build-release.js [--require-tag]
//
// 1. copies the sources into a clean workspace (release/work), installs the locked
//    dependencies there with `npm ci` and a clean environment, and stops if any developer
//    tool has hooked into Node or into the installed packages (for example an editor
//    extension that patches node_modules); then compiles dist/ and runs the test suite
//    there; any failure stops the release
// 2. generates the Prisma client for Linux (prepare-prisma-client.js)
// 3. writes a production-only package.json / package-lock.json (production-lockfile.js)
// 4. stages everything in release/application-api/ with BUILD-INFO.json (git commit and
//    tag, whether the tree had uncommitted changes, a fingerprint of the sources, tool
//    versions, test summary) and SHA256SUMS.txt for every file in the package
//
// With --require-tag (used by CI) the build stops unless the sources are committed and
// HEAD carries a tag. Zip release/application-api/ afterwards and publish the zip's
// checksum separately from the zip.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { execFileSync, execSync } = require('child_process');

const repo = path.resolve(__dirname, '../..');
const work = path.join(repo, 'release', 'work');
const stage = path.join(repo, 'release', 'application-api');
const requireTag = process.argv.includes('--require-tag');

const sha256 = (file) => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
function walk(dir, filter = () => true) {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const full = path.join(dir, e.name);
    return e.isDirectory() ? walk(full, filter) : filter(full) ? [full] : [];
  });
}
const rel = (file, base) => path.relative(base, file).split(path.sep).join('/');
const fail = (message) => {
  console.error(`Release stopped: ${message}`);
  process.exit(1);
};

// Developer tooling must not take part in a release build: no preloaded modules, no editor
// variables. Only what the build needs is passed on.
const env = { ...process.env, CI: 'true' };
for (const key of Object.keys(env)) {
  if (/^(NODE_OPTIONS|NODE_PATH|NODE_ENV|VSCODE_|CONSOLE_NINJA|WALLABY|ELECTRON_RUN_AS_NODE)/i.test(key)) delete env[key];
}
const run = (cmd, cwd = work) => execSync(cmd, { cwd, stdio: 'inherit', env, shell: true });
const capture = (cmd, cwd = repo) => {
  try {
    return execSync(cmd, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], env }).trim();
  } catch {
    return null;
  }
};

// Git state of the sources (finding T-03).
const commit = capture('git rev-parse HEAD');
const tag = capture('git describe --tags --exact-match');
const tracked = capture('git ls-files --error-unmatch package.json') !== null;
const dirty = capture('git status --porcelain --untracked-files=all -- .');
const uncommitted = !tracked || Boolean(dirty);
if (requireTag && (uncommitted || !tag)) {
  fail(uncommitted ? 'the sources have uncommitted changes' : 'HEAD has no tag');
}

// 1. clean workspace: only the inputs of the build, no node_modules, dist or editor state
const INPUTS = [
  'src', 'scripts', 'prisma/schema.prisma', 'package.json', 'package-lock.json',
  'tsconfig.json', 'tsconfig.build.json', 'nest-cli.json', '.env.example', 'README.md', 'DEPLOY.md',
];
fs.rmSync(work, { recursive: true, force: true });
for (const input of INPUTS) {
  const from = path.join(repo, input);
  if (!fs.existsSync(from)) fail(`missing ${input}`);
  fs.mkdirSync(path.dirname(path.join(work, input)), { recursive: true });
  fs.cpSync(from, path.join(work, input), { recursive: true });
}
run('npm ci --no-audit --no-fund');

// Patched packages: editor extensions such as Console Ninja rewrite files in node_modules.
const HOOK_MARKERS = ['console-ninja', 'wallabyjs', '.vscode/extensions/', '.vscode\\extensions\\', '.cursor/extensions/'];
const hooked = walk(path.join(work, 'node_modules'), (f) => /\.(c|m)?js$/.test(f)).filter((f) => {
  const text = fs.readFileSync(f, 'utf8');
  return HOOK_MARKERS.some((marker) => text.includes(marker));
});
if (hooked.length > 0) fail(`installed packages were modified by developer tooling:\n  ${hooked.slice(0, 10).join('\n  ')}`);

run('npx nest build');
const testLog = path.join(work, 'test-report.txt');
let testReport;
try {
  // jest writes its report to stderr
  testReport = execSync('npx jest --ci --verbose 2>&1', { cwd: work, encoding: 'utf8', shell: true, env });
} catch (e) {
  fs.writeFileSync(testLog, String(e.stdout ?? ''));
  fail(`tests failed; see ${testLog}`);
}
if (HOOK_MARKERS.concat('Console Ninja').some((marker) => testReport.includes(marker))) {
  fail('a developer tool attached to the test run');
}
fs.writeFileSync(testLog, testReport);
const summary = (testReport.match(/^Tests:.*$/m) || ['unknown'])[0];

// 2. and 3.
execFileSync(process.execPath, [path.join(work, 'scripts', 'release', 'prepare-prisma-client.js')], { cwd: work, stdio: 'inherit', env });
fs.rmSync(stage, { recursive: true, force: true });
fs.mkdirSync(stage, { recursive: true });
execFileSync(process.execPath, [path.join(work, 'scripts', 'release', 'production-lockfile.js'), stage], { cwd: work, stdio: 'inherit', env });

// 4. stage
const copy = (from, to = from) => {
  const src = path.join(work, from);
  const dst = path.join(stage, to);
  fs.mkdirSync(path.dirname(dst), { recursive: true });
  fs.cpSync(src, dst, { recursive: true });
};
copy('dist');
fs.rmSync(path.join(stage, 'dist', 'tsconfig.build.tsbuildinfo'), { force: true });
copy('release/prisma-client', 'prisma-client');
copy('prisma/schema.prisma');
copy('scripts/install-prisma-client.js');
for (const f of walk(path.join(work, 'scripts', 'security'))) copy(rel(f, work));
for (const f of ['.env.example', 'README.md', 'DEPLOY.md']) copy(f);
for (const f of walk(path.join(work, 'src', 'security'), (p) => p.endsWith('.spec.ts') || p.endsWith('.fixture.ts'))) {
  copy(rel(f, work), `tests/${rel(f, work).replace(/^src\//, '')}`);
}
copy('test-report.txt', 'tests/test-report.txt');
fs.mkdirSync(path.join(stage, 'uploads'), { recursive: true });
fs.writeFileSync(path.join(stage, 'uploads', '.gitkeep'), '');

// Fingerprint of everything the build is made from.
const sources = [
  ...walk(path.join(work, 'src')),
  ...walk(path.join(work, 'scripts')),
  ...['package.json', 'package-lock.json', 'tsconfig.json', 'tsconfig.build.json', 'nest-cli.json', 'prisma/schema.prisma']
    .map((f) => path.join(work, f)),
].sort();
const sourceHash = crypto.createHash('sha256');
for (const f of sources) sourceHash.update(`${rel(f, work)}\0${sha256(f)}\n`);

const info = {
  name: 'application-api',
  builtAt: new Date().toISOString(),
  gitCommit: commit,
  gitTag: tag || null,
  sourcesInGit: tracked,
  uncommittedChanges: uncommitted,
  builtBy: process.env.GITHUB_ACTIONS === 'true'
    ? `GitHub Actions run ${process.env.GITHUB_RUN_ID ?? ''} (${process.env.GITHUB_WORKFLOW ?? ''})`.trim()
    : 'local machine, clean workspace (release/work)',
  sourceFingerprint: sourceHash.digest('hex'),
  sourceFiles: sources.length,
  node: process.version,
  npm: capture('npm --version', work),
  tests: summary,
  prismaEngines: fs.readdirSync(path.join(stage, 'prisma-client')).filter((n) => n.endsWith('.node')),
};
fs.writeFileSync(path.join(stage, 'BUILD-INFO.json'), JSON.stringify(info, null, 2) + '\n');

const files = walk(stage).filter((f) => path.basename(f) !== 'SHA256SUMS.txt').sort();
fs.writeFileSync(
  path.join(stage, 'SHA256SUMS.txt'),
  files.map((f) => `${sha256(f)}  ${rel(f, stage)}`).join('\n') + '\n',
);
console.log(`Release staged in ${stage} (${files.length + 1} files). ${summary}`);
