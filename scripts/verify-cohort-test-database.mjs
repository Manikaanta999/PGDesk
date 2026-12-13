import { pathToFileURL } from 'node:url';
import { resolve } from 'node:path';
import { runReadOnlyCohortTestVerification } from './verify-auth-test-database.mjs';

const isDirectExecution = process.argv[1] &&
  pathToFileURL(resolve(process.argv[1])).href === import.meta.url;

if (isDirectExecution) {
  runReadOnlyCohortTestVerification({ argv: process.argv.slice(2) }).then((status) => {
    process.exitCode = status;
  }).catch(() => {
    console.error('FAIL: cohort test database verification could not complete.');
    process.exitCode = 1;
  });
}
