// Release step (finding R-05): writes a package.json and package-lock.json for the release
// package that contain production dependencies only. npm keeps the prisma CLI in a
// production install because @prisma/client lists it as an optional peer, even when it
// is only a dev dependency; the release ships a pre-generated client instead, so the
// lockfile is pruned to what production code needs. Versions are not re-resolved: every
// kept entry is copied unchanged from the project lockfile.
//
//   node scripts/release/production-lockfile.js <output-dir>
const fs = require('fs');
const path = require('path');

const root = path.resolve(__dirname, '../..');
const outDir = path.resolve(process.argv[2] || path.join(root, 'release'));
const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
const lock = JSON.parse(fs.readFileSync(path.join(root, 'package-lock.json'), 'utf8'));
const packages = lock.packages;

// Find where a dependency of the package at `from` resolves, the way Node does.
function resolve(from, name) {
  let dir = from;
  for (;;) {
    const candidate = (dir ? `${dir}/` : '') + `node_modules/${name}`;
    if (packages[candidate]) return candidate;
    if (!dir) return null;
    const idx = dir.lastIndexOf('/node_modules/');
    dir = idx === -1 ? '' : dir.slice(0, idx);
  }
}

const keep = new Set(['']);
const queue = [['', Object.keys(pkg.dependencies || {})]];
while (queue.length) {
  const [from, names] = queue.shift();
  for (const name of names) {
    const at = resolve(from, name);
    if (!at || keep.has(at)) continue;
    keep.add(at);
    const entry = packages[at];
    const optionalPeers = entry.peerDependenciesMeta || {};
    const next = [
      ...Object.keys(entry.dependencies || {}),
      ...Object.keys(entry.optionalDependencies || {}),
      ...Object.keys(entry.peerDependencies || {}).filter((p) => !optionalPeers[p]?.optional),
    ];
    queue.push([at, next]);
  }
}

const releasePkg = { ...pkg };
delete releasePkg.devDependencies;
releasePkg.scripts = { postinstall: pkg.scripts.postinstall };

const prunedPackages = {};
for (const [key, value] of Object.entries(packages)) {
  if (!keep.has(key)) continue;
  if (key === '') {
    const rootEntry = { ...value };
    delete rootEntry.devDependencies;
    prunedPackages[key] = rootEntry;
  } else {
    prunedPackages[key] = value;
  }
}
const releaseLock = { ...lock, packages: prunedPackages };

fs.mkdirSync(outDir, { recursive: true });
fs.writeFileSync(path.join(outDir, 'package.json'), JSON.stringify(releasePkg, null, 2) + '\n');
fs.writeFileSync(path.join(outDir, 'package-lock.json'), JSON.stringify(releaseLock, null, 2) + '\n');
const dropped = Object.keys(packages).filter((k) => k && !keep.has(k) && !packages[k].dev);
console.log(`Kept ${keep.size - 1} packages; dropped non-dev: ${dropped.map((k) => k.replace(/.*node_modules\//, '')).join(', ') || 'none'}`);
