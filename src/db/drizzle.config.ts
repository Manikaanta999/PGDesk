import { defineConfig } from 'drizzle-kit';
import * as dotenv from 'dotenv';
import { getMigrationDatabaseCredentials } from './connection.ts';

dotenv.config();

const dbCredentials = getMigrationDatabaseCredentials(process.env);

export default defineConfig({
  schema: './src/db/schema.ts',
  out: './drizzle',
  dialect: 'postgresql',
  schemaFilter: ['public'],
  dbCredentials,
  verbose: true,
});
