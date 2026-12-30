// Release step (finding R-05): generates the Prisma database client at build time so the
// server does not need the prisma CLI. The schema is copied with Linux engine targets
// added; prisma/schema.prisma itself is left as synced from backend.
//
//   node scripts/release/prepare-prisma-client.js [targets...]
//
// Output: release/prisma-client/. The release package ships it as prisma-client/, which
// scripts/install-prisma-client.js copies into node_modules/.prisma/client on install.
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const root = path.resolve(__dirname, '../..');
const out = path.join(root, 'release', 'prisma-client');
const targets = process.argv.slice(2).length
  ? process.argv.slice(2)
  : ['native', 'debian-openssl-3.0.x', 'rhel-openssl-3.0.x', 'linux-musl-openssl-3.0.x'];

const schema = fs.readFileSync(path.join(root, 'prisma/schema.prisma'), 'utf8');
const generator = /generator\s+client\s*\{[^}]*\}/;
if (!generator.test(schema)) throw new Error('generator client block not found in prisma/schema.prisma');
const release = schema.replace(
  generator,
  `generator client {\n  provider      = "prisma-client-js"\n  output        = ${JSON.stringify(out.replace(/\\/g, '/'))}\n  binaryTargets = ${JSON.stringify(targets)}\n}`,
);

// Inside the project, so prisma finds package.json and installs nothing.
fs.mkdirSync(path.join(root, 'release'), { recursive: true });
const tmp = fs.mkdtempSync(path.join(root, 'release', '.schema-'));
const tmpSchema = path.join(tmp, 'schema.prisma');
fs.writeFileSync(tmpSchema, release);
fs.rmSync(out, { recursive: true, force: true });
try {
  const cli = require.resolve('prisma/build/index.js', { paths: [root] });
  execFileSync(process.execPath, [cli, 'generate', '--schema', tmpSchema], { stdio: 'inherit', cwd: root });
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}
// Keep only the Node.js client and the Linux engines; type definitions are not needed at
// run time.
for (const name of fs.readdirSync(out)) {
  if (/^query_engine-windows|^libquery_engine-darwin|\.tmp|^index\.d\.ts$/.test(name)) {
    fs.rmSync(path.join(out, name), { force: true });
  }
}
// Do not ship this machine's folder names inside the client.
const local = [root, root.replace(/\\/g, '/'), root.replace(/\\/g, '\\\\')];
for (const name of fs.readdirSync(out).filter((n) => n.endsWith('.js') || n.endsWith('.prisma'))) {
  const file = path.join(out, name);
  let text = fs.readFileSync(file, 'utf8');
  for (const p of local) text = text.split(p).join('/app');
  fs.writeFileSync(file, text);
}
console.log(`Prisma client for ${targets.join(', ')} written to ${out}`);
