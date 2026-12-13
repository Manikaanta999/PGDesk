import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from 'pg';
import { getLocalAuthTestDatabasePoolConfig } from '../src/db/authTestConnection.ts';
import { parseAuthTestDatabaseUrl } from '../src/db/authTestDatabase.ts';
import {
  classifyNotificationCommerceMigrationBoundary,
  compareNotificationCommerceSchema,
  getExpectedNotificationCommerceSchema,
  isMigrationHistoryPrefix,
  isNotificationCommerceSchemaCompatible,
  NOTIFICATION_COMMERCE_MIGRATION_COLUMNS,
  NOTIFICATION_COMMERCE_MIGRATION_TABLES,
  type NotificationCommerceMigrationBoundary,
} from './notification-commerce-migration-boundary.ts';
import { resolveApprovedMigrationTarget } from './auth-test-migration-verification.mjs';

const expectedDb='pgmantra_auth_test';const expectedUser='pgmantra_test_user';const expectedHost='127.0.0.1';const expectedPort=5432;
let failed=false;
function report(name:string,ok:boolean,detail=''){console.log(`${ok?'PASS':'FAIL'}: ${name}${detail?`; ${detail}`:''}`);if(!ok)failed=true;}
function reportUnknown(name:string,detail:string){console.log(`UNKNOWN: ${name}; ${detail}`);failed=true;}
let approvedTarget: ReturnType<typeof resolveApprovedMigrationTarget> | undefined;
try {
  approvedTarget = resolveApprovedMigrationTarget({
    argv: process.argv.slice(2),
    environment: process.env,
    envVarName: 'PGDESK_AUTH_TEST_MIGRATION_TARGET',
  });
  report('approved migration target is explicitly specified', true, approvedTarget.tag);
} catch (error) {
  report(
    'approved migration target is explicitly specified',
    false,
    error instanceof Error ? error.message : 'invalid migration target'
  );
}
const url=process.env.PGDESK_AUTH_TEST_DATABASE_URL;
if(process.env.NODE_ENV?.trim()==='production')report('non-production process',false);
if(!url)reportUnknown('connection','PGDESK_AUTH_TEST_DATABASE_URL is not set in the process environment; no connection attempted');
else if(approvedTarget){
 let target;
 try{target=parseAuthTestDatabaseUrl(url);}catch{target=undefined;}
 const exact=target?.host===expectedHost&&target.port===expectedPort&&target.databaseName===expectedDb&&target.username===expectedUser;
 report('target is exactly the approved local fixture',Boolean(exact),`host=${target?.host??'invalid'}; port=${target?.port??'default'}; database=${target?.databaseName??'invalid'}; role=${target?.username??'invalid'}`);
 if(exact&&target){
  let client:Client|undefined;let connected=false;let readonly=false;
  try{
   const config=getLocalAuthTestDatabasePoolConfig();client=new Client({...config,connectionTimeoutMillis:5000});await client.connect();connected=true;
   await client.query('BEGIN READ ONLY');readonly=true;
   const identity=await client.query<{database:string;username:string;server_address:string|null;port:number|null}>(`select current_database() as database,current_user as username,host(inet_server_addr()) as server_address,inet_server_port() as port`);
   const row=identity.rows[0];const identityOk=row?.database===expectedDb&&row.username===expectedUser&&row.server_address===expectedHost&&Number(row.port)===expectedPort;
   report('connected PostgreSQL identity matches approved loopback target',identityOk,`server=${row?.server_address??'unknown'}:${row?.port??'unknown'}`);
   if(identityOk){
    let appliedCount=-1;let migrationPrefixMatches=false;let migrationBoundary:NotificationCommerceMigrationBoundary='unsupported';
    const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');const journal=JSON.parse(await readFile(path.join(root,'drizzle','meta','_journal.json'),'utf8')) as {entries:Array<{tag:string;when:number}>};
    const allHashes=await Promise.all(journal.entries.map(async entry=>({tag:entry.tag,when:entry.when,hash:createHash('sha256').update(await readFile(path.join(root,'drizzle',`${entry.tag}.sql`))).digest('hex')})));
    const targetHashes=allHashes.slice(0,approvedTarget.entryCount);
    const historyExists=await client.query<{exists:boolean}>(`select to_regclass('drizzle.__drizzle_migrations') is not null as exists`);
    if(!historyExists.rows[0]?.exists){reportUnknown('migration history','drizzle.__drizzle_migrations is absent; schema state is not trusted');}
    else{
     const history=await client.query<{hash:string;created_at:number|string}>(`select hash,created_at from drizzle.__drizzle_migrations order by created_at,id`);appliedCount=history.rows.length;
     migrationPrefixMatches=isMigrationHistoryPrefix(targetHashes,history.rows);
     migrationBoundary=classifyNotificationCommerceMigrationBoundary(appliedCount,migrationPrefixMatches,approvedTarget.entryCount);
     const ready=['clean','through0025','through0026','through0027','through0028','through0029','complete'].includes(migrationBoundary);
     const last=migrationPrefixMatches?targetHashes[history.rows.length-1]?.tag??'none':'unknown/mismatched';
     report(`migration history is a supported clean prefix for ${approvedTarget.tag}`,ready,`applied=${history.rows.length}; last=${last}`);
     if(migrationBoundary==='partial')reportUnknown('migration state','part of the authorized 0021–0025 range is already applied; stop for manual review');
     if(migrationBoundary==='earlier')reportUnknown('migration state','earlier migrations are pending; this preflight will not apply them');
     if(appliedCount>approvedTarget.entryCount)reportUnknown('migration state',`database has ${appliedCount} migrations applied, exceeding approved target ${approvedTarget.tag} (${approvedTarget.entryCount})`);
    }
    const tables=await client.query<{table_name:string;exists:boolean}>(`select name as table_name,to_regclass(format('public.%I',name)) is not null as exists from unnest($1::text[]) as t(name)`,[NOTIFICATION_COMMERCE_MIGRATION_TABLES]);
    const columns=await client.query<{column_key:string;exists:boolean}>(`select expected.table_name || '.' || expected.column_name as column_key,attribute.attname is not null as exists from unnest($1::text[],$2::text[]) as expected(table_name,column_name) left join pg_namespace namespace on namespace.nspname='public' left join pg_class relation on relation.relnamespace=namespace.oid and relation.relname=expected.table_name left join pg_attribute attribute on attribute.attrelid=relation.oid and attribute.attname=expected.column_name and attribute.attnum>0 and not attribute.attisdropped`,[NOTIFICATION_COMMERCE_MIGRATION_COLUMNS.map((column)=>column.table),NOTIFICATION_COMMERCE_MIGRATION_COLUMNS.map((column)=>column.column)]);
    const expectedSchema=migrationPrefixMatches?getExpectedNotificationCommerceSchema(appliedCount,approvedTarget.entryCount):undefined;
    const schemaComparison=expectedSchema?compareNotificationCommerceSchema({expected:expectedSchema,actualTables:tables.rows.filter((table)=>table.exists).map((table)=>table.table_name),actualColumns:columns.rows.filter((column)=>column.exists).map((column)=>column.column_key)}):undefined;
    const schemaReady=schemaComparison!==undefined&&isNotificationCommerceSchemaCompatible(schemaComparison);
    const columnDetail=(items:string[])=>items.length?items.map((column)=>`${column} (${column.startsWith('uploaded_files.encryption_')?'introduced by 0021_smooth_moonstone':column.startsWith('organizations.')?'introduced by 0027_early_sphinx':column.startsWith('notification_outbox.')?'introduced by 0030_organization_whatsapp_configs':'introduced by 0023_notification_delivery_reservations'})`).join(','):'none';
    const schemaDetail=schemaComparison?`missing_tables=${schemaComparison.missingTables.join(',')||'none'}; unexpected_tables=${schemaComparison.unexpectedTables.join(',')||'none'}; missing_columns=${columnDetail(schemaComparison.missingColumns)}; unexpected_columns=${columnDetail(schemaComparison.unexpectedColumns)}`:'migration history is not a supported prefix';
    report('schema objects match the recorded migration prefix',schemaReady,`boundary=${migrationBoundary}; ${schemaDetail}`);
    const duplicates=await client.query<{count:string}>(`select count(*)::text as count from (select outbox_id,user_id from public.in_app_notifications where outbox_id is not null group by outbox_id,user_id having count(*)>1) d`);
    report('in-app outbox/user unique index has no duplicate rows',duplicates.rows[0]?.count==='0',`duplicate_groups=${duplicates.rows[0]?.count??'unknown'}`);
    const badTypes=await client.query<{count:string}>(`select count(*)::text as count from public.notification_outbox where notification_type not in ('RENT_REMINDER','INVOICE_ISSUED','PAYMENT_RECEIPT','COMPLAINT_UPDATE','NOTICE_BROADCAST','OWNER_INVITATION','TENANT_INVITATION','TENANT_ADMISSION','AUTH_OTP','PASSWORD_RESET','SUBSCRIPTION_ALERT')`);
    report('outbox values satisfy the 0022 notification type constraint',badTypes.rows[0]?.count==='0',`invalid_rows=${badTypes.rows[0]?.count??'unknown'}`);
    const encryptionColumnsPresent=columns.rows.filter((column)=>column.exists).some((column)=>column.column_key==='uploaded_files.encryption_version')&&columns.rows.some((column)=>column.exists&&column.column_key==='uploaded_files.encryption_key_version');
    if(appliedCount===21)console.log('INFO: uploaded_files encryption value check is not applicable before 0021_smooth_moonstone; both encryption columns are introduced by that migration');
    else if(appliedCount>=22&&encryptionColumnsPresent){const badEncryption=await client.query<{count:string}>(`select count(*)::text as count from public.uploaded_files where encryption_version not in (0,1) or not ((encryption_version=0 and encryption_key_version is null) or (encryption_version>=1 and encryption_key_version>=1))`);report('uploaded file values satisfy the 0021 encryption constraints',badEncryption.rows[0]?.count==='0',`invalid_rows=${badEncryption.rows[0]?.count??'unknown'}`);}
    else console.log('NOT RUNNING: uploaded_files encryption value check requires both columns introduced by 0021_smooth_moonstone; schema comparison reports their presence or absence');
   }
  }catch(error){const e=error as {code?:string};console.error(`FAIL: read-only preflight query failed; postgres_code=${e.code??'unavailable'}`);failed=true;}
  finally{if(client){if(readonly){try{await client.query('ROLLBACK');}catch{failed=true;console.error('FAIL: read-only preflight rollback failed');}}if(connected)try{await client.end();}catch{failed=true;console.error('FAIL: preflight connection close failed');}}}
 }
}
console.log(failed?'PREFLIGHT NOT CLEAR. Do not migrate.':'PREFLIGHT CLEAR. This command did not run migrations; review the approved migration wrapper range and obtain the required explicit migration authorization before execution.');
if(failed)process.exitCode=1;
