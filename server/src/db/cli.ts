import { env } from '../config/env.ts';
import { migrate, openDb } from './client.ts';
const db = await openDb({ url: env.databaseUrl, dataDir: env.dataDir });
const applied = await migrate(db);
console.log(applied.length ? `Applied: ${applied.join(', ')}` : 'Database is up to date.');
await db.close();
