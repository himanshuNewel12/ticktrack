// Copies backend/prisma/schema.prisma into application-api so both services share one table definition.
// The backend owns migrations; never run `prisma migrate` from application-api.
const fs = require('fs');
const path = require('path');

const source = path.resolve(__dirname, '../../backend/prisma/schema.prisma');
const target = path.resolve(__dirname, '../prisma/schema.prisma');
const header =
  '// COPY of backend/prisma/schema.prisma - the backend owns all migrations.\n' +
  '// Do NOT run `prisma migrate` from application-api. After a backend migration run `npm run prisma:sync`.\n\n';

fs.writeFileSync(target, header + fs.readFileSync(source, 'utf8'));
console.log(`Synced ${source} -> ${target}`);
