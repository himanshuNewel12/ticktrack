// postinstall (finding R-05). In a release package the Prisma client is pre-generated in
// prisma-client/ and copied into node_modules/.prisma/client, so production installs
// (npm ci --omit=dev) need no prisma CLI. In a development checkout, where there is no
// prisma-client/ folder, the client is generated with the prisma CLI (a dev dependency).
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const root = path.resolve(__dirname, '..');
const shipped = path.join(root, 'prisma-client');
const target = path.join(root, 'node_modules', '.prisma', 'client');

if (fs.existsSync(path.join(shipped, 'index.js'))) {
  fs.rmSync(target, { recursive: true, force: true });
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.cpSync(shipped, target, { recursive: true });
  console.log('Installed the pre-generated Prisma client');
} else {
  let cli;
  try {
    cli = require.resolve('prisma/build/index.js', { paths: [root] });
  } catch {
    console.error('No pre-generated Prisma client (prisma-client/) and no prisma CLI installed.');
    process.exit(1);
  }
  execFileSync(process.execPath, [cli, 'generate'], { stdio: 'inherit', cwd: root });
}
