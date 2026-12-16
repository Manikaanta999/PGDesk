const EXPECTED_DATABASE = 'pgmantra_auth_test';
const EXPECTED_ROLE = 'pgmantra_test_user';
const EXPECTED_HOST = '127.0.0.1';
const EXPECTED_PORT = 5432;

export const APPROVED_MIGRATION_TARGETS = Object.freeze({
  '0028_razorpay_notification_wallet_provider': Object.freeze({
    tag: '0028_razorpay_notification_wallet_provider',
    entryCount: 29,
    finalSnapshot: '0028_snapshot.json',
    expectedIndexCount: 170,
    allowedPreMigrationCounts: Object.freeze([21, 26, 27, 28]),
    pendingTags: Object.freeze([
      '0021_smooth_moonstone',
      '0022_skinny_shadow_king',
      '0023_notification_delivery_reservations',
      '0024_notification_reconciliation_audit',
      '0025_notification_capture_link_reconciliation',
      '0026_paytm_subscription_gateway',
      '0027_early_sphinx',
      '0028_razorpay_notification_wallet_provider',
    ]),
  }),
  '0029_uploaded_files_delete_pending': Object.freeze({
    tag: '0029_uploaded_files_delete_pending',
    entryCount: 30,
    finalSnapshot: '0029_snapshot.json',
    expectedIndexCount: 171,
    allowedPreMigrationCounts: Object.freeze([21, 26, 27, 28, 29]),
    pendingTags: Object.freeze([
      '0021_smooth_moonstone',
      '0022_skinny_shadow_king',
      '0023_notification_delivery_reservations',
      '0024_notification_reconciliation_audit',
      '0025_notification_capture_link_reconciliation',
      '0026_paytm_subscription_gateway',
      '0027_early_sphinx',
      '0028_razorpay_notification_wallet_provider',
      '0029_uploaded_files_delete_pending',
    ]),
  }),
  '0030_organization_whatsapp_configs': Object.freeze({
    tag: '0030_organization_whatsapp_configs',
    entryCount: 31,
    finalSnapshot: '0030_snapshot.json',
    expectedIndexCount: 174,
    allowedPreMigrationCounts: Object.freeze([21, 26, 27, 28, 29, 30]),
    pendingTags: Object.freeze([
      '0021_smooth_moonstone',
      '0022_skinny_shadow_king',
      '0023_notification_delivery_reservations',
      '0024_notification_reconciliation_audit',
      '0025_notification_capture_link_reconciliation',
      '0026_paytm_subscription_gateway',
      '0027_early_sphinx',
      '0028_razorpay_notification_wallet_provider',
      '0029_uploaded_files_delete_pending',
      '0030_organization_whatsapp_configs',
    ]),
  }),
  '0031_historical_logbook_records': Object.freeze({
    tag: '0031_historical_logbook_records',
    entryCount: 32,
    finalSnapshot: '0031_snapshot.json',
    expectedIndexCount: 176,
    allowedPreMigrationCounts: Object.freeze([21, 26, 27, 28, 29, 30, 31]),
    pendingTags: Object.freeze([
      '0021_smooth_moonstone',
      '0022_skinny_shadow_king',
      '0023_notification_delivery_reservations',
      '0024_notification_reconciliation_audit',
      '0025_notification_capture_link_reconciliation',
      '0026_paytm_subscription_gateway',
      '0027_early_sphinx',
      '0028_razorpay_notification_wallet_provider',
      '0029_uploaded_files_delete_pending',
      '0030_organization_whatsapp_configs',
      '0031_historical_logbook_records',
    ]),
  }),
});

/**
 * @param {readonly string[]} [argv]
 * @returns {string | undefined}
 */
export function extractTargetCliArgument(argv = []) {
  let cliTarget;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--target') {
      const next = argv[i + 1];
      if (!next || next.startsWith('--')) {
        fail('Invalid --target CLI flag: a migration target tag is required.');
      }
      if (cliTarget !== undefined && cliTarget !== next.trim()) {
        fail('Conflicting --target CLI arguments were supplied.');
      }
      cliTarget = next.trim();
      i += 1;
    } else if (typeof arg === 'string' && arg.startsWith('--target=')) {
      const val = arg.slice('--target='.length).trim();
      if (!val) {
        fail('Invalid --target CLI flag: a non-empty migration target tag is required.');
      }
      if (cliTarget !== undefined && cliTarget !== val) {
        fail('Conflicting --target CLI arguments were supplied.');
      }
      cliTarget = val;
    }
  }
  return cliTarget;
}

/**
 * @param {{
 *   argv?: readonly string[];
 *   environment?: Record<string, string | undefined>;
 *   envVarName?: string;
 *   explicitTarget?: string;
 * }} [options]
 */
export function resolveApprovedMigrationTarget({
  argv = [],
  environment = process.env,
  envVarName = 'PGDESK_AUTH_TEST_MIGRATION_TARGET',
  explicitTarget,
} = {}) {
  const cliTarget = extractTargetCliArgument(argv);
  const rawEnvTarget = environment?.[envVarName];
  const envTarget = typeof rawEnvTarget === 'string' && rawEnvTarget.trim() ? rawEnvTarget.trim() : undefined;
  if (typeof rawEnvTarget === 'string' && !rawEnvTarget.trim() && rawEnvTarget.length > 0) {
    fail(`Invalid ${envVarName}: value cannot be blank.`);
  }
  const resolvedExplicit =
    typeof explicitTarget === 'string' && explicitTarget.trim()
      ? explicitTarget.trim()
      : explicitTarget !== undefined
        ? fail('Invalid migrationTarget argument: a non-empty migration target tag is required.')
        : undefined;

  if (cliTarget !== undefined && envTarget !== undefined && cliTarget !== envTarget) {
    fail(`Conflicting migration target between CLI --target (${cliTarget}) and ${envVarName} (${envTarget}).`);
  }
  if (resolvedExplicit !== undefined && cliTarget !== undefined && resolvedExplicit !== cliTarget) {
    fail(`Conflicting migration target between explicit target (${resolvedExplicit}) and CLI --target (${cliTarget}).`);
  }
  if (resolvedExplicit !== undefined && envTarget !== undefined && resolvedExplicit !== envTarget) {
    fail(`Conflicting migration target between explicit target (${resolvedExplicit}) and ${envVarName} (${envTarget}).`);
  }

  const candidate = resolvedExplicit ?? cliTarget ?? envTarget;
  if (!candidate) {
    const approvedList = Object.keys(APPROVED_MIGRATION_TARGETS).join(', ');
    fail(
      `Explicit migration target is required (--target=<tag> or ${envVarName}=<tag>). Approved targets: ${approvedList}.`
    );
  }
  if (!Object.hasOwn(APPROVED_MIGRATION_TARGETS, candidate)) {
    const approvedList = Object.keys(APPROVED_MIGRATION_TARGETS).join(', ');
    fail(`Unsupported migration target "${candidate}". Approved targets: ${approvedList}.`);
  }
  return APPROVED_MIGRATION_TARGETS[candidate];
}

function fail(message) {
  throw new Error(message);
}

export function assertApprovedDatabaseIdentity(row) {
  if (row?.database !== EXPECTED_DATABASE || row.role !== EXPECTED_ROLE ||
      row.server_address !== EXPECTED_HOST || Number(row.port) !== EXPECTED_PORT) {
    fail('Connected PostgreSQL identity is not the exact approved fixture.');
  }
  return true;
}

function identifier(value) {
  return typeof value === 'string' && /^[A-Za-z_][A-Za-z0-9_$]*$/.test(value) ? value : undefined;
}

function normalizeType(value) {
  const aliases = {
    serial: 'integer',
    bigserial: 'bigint',
    timestamp: 'timestamp without time zone',
    timestamptz: 'timestamp with time zone',
    time: 'time without time zone',
    timetz: 'time with time zone',
  };
  return aliases[value] ?? value;
}

function normalizeDefinition(value) {
  return String(value ?? '')
    .replace(/^\s*CHECK\s*/i, '')
    .replace(/\bIN\s*\(([^()]*)\)/gi, '=ANY(ARRAY[$1])')
    .replace(/::(?:text|character varying|varchar|integer|bigint)\b/gi, '')
    .replace(/"/g, '')
    .replace(/\s+/g, '')
    .replace(/[();]/g, '');
}

function safeConstraintExpression(value) {
  if (typeof value !== 'string') return '<missing>';
  const safe = value
    .replace(/postgres(?:ql)?:\/\/[^\s"'<>]+/gi, '[redacted URL]')
    .replace(/\b(password|passwd|secret|token|api[_-]?key)\b\s*([=:])\s*(?:'[^']*'|"[^"]*"|[^\s,;]+)/gi, '$1$2[redacted]')
    .replace(/[\r\n\t]+/g, ' ')
    .slice(0, 600);
  return JSON.stringify(`${safe}${value.length > 600 ? '…' : ''}`);
}

const INDEX_OWNING_CONSTRAINT_TYPES = Object.freeze(['p', 'u', 'x']);
const POSTGRES_IDENTIFIER_MAX_BYTES = 63;

export function normalizePostgresIdentifier(name) {
  if (typeof name !== 'string') fail('A PostgreSQL constraint identifier must be a string.');
  let result = '';
  let bytes = 0;
  for (const character of name) {
    const characterBytes = Buffer.byteLength(character, 'utf8');
    if (bytes + characterBytes > POSTGRES_IDENTIFIER_MAX_BYTES) break;
    result += character;
    bytes += characterBytes;
  }
  return result;
}

export function normalizePostgresTextArray(value, label = 'PostgreSQL text array') {
  if (Array.isArray(value)) {
    if (!value.every((item) => typeof item === 'string')) {
      fail(`${label} must contain only non-null strings.`);
    }
    return value;
  }
  if (typeof value !== 'string' || value.length < 2 || value[0] !== '{' || value.at(-1) !== '}') {
    fail(`${label} must be a JavaScript string array or a valid PostgreSQL array literal.`);
  }
  if (value === '{}') return [];

  const result = [];
  const end = value.length - 1;
  let index = 1;
  while (index < end) {
    let item = '';
    const quoted = value[index] === '"';
    if (quoted) {
      index += 1;
      let closed = false;
      while (index < end) {
        if (value[index] === '\\') {
          index += 1;
          if (index >= end) fail(`${label} contains an incomplete escape.`);
          item += value[index++];
        } else if (value[index] === '"') {
          index += 1;
          closed = true;
          break;
        } else {
          item += value[index++];
        }
      }
      if (!closed) fail(`${label} contains an unterminated quoted item.`);
      if (index < end && value[index] !== ',') fail(`${label} contains an invalid quoted item boundary.`);
    } else {
      while (index < end && value[index] !== ',') {
        if (value[index] === '"' || value[index] === '{' || value[index] === '}') {
          fail(`${label} contains an invalid unquoted item.`);
        }
        if (value[index] === '\\') {
          index += 1;
          if (index >= end) fail(`${label} contains an incomplete escape.`);
        }
        item += value[index++];
      }
      if (!item) fail(`${label} contains an empty unquoted item.`);
      if (item === 'NULL') fail(`${label} contains an unsupported NULL item.`);
    }
    result.push(item);
    if (index === end) break;
    if (value[index] !== ',') fail(`${label} contains an invalid item separator.`);
    index += 1;
    if (index === end) fail(`${label} contains a trailing separator.`);
  }
  if (index !== end) fail(`${label} contains malformed trailing data.`);
  return result;
}

export function isIndexOwningConstraintType(constraintType) {
  return INDEX_OWNING_CONSTRAINT_TYPES.includes(constraintType);
}

function predicateTokens(source) {
  const tokens = [];
  for (let index = 0; index < source.length;) {
    const char = source[index];
    if (/\s/.test(char)) { index += 1; continue; }
    if (char === '"' || char === "'") {
      const quote = char;
      let value = '';
      index += 1;
      while (index < source.length) {
        if (source[index] === quote && source[index + 1] === quote) {
          value += quote;
          index += 2;
        } else if (source[index] === quote) {
          index += 1;
          break;
        } else {
          value += source[index++];
        }
      }
      tokens.push({ kind: quote === '"' ? 'identifier' : 'literal', value,
        quoted: quote === '"' });
      continue;
    }
    const number = source.slice(index).match(/^[0-9]+(?:\.[0-9]+)?(?:[eE][+-]?[0-9]+)?/)?.[0];
    if (number) {
      tokens.push({ kind: 'number', value: number });
      index += number.length;
      continue;
    }
    const word = source.slice(index).match(/^[A-Za-z_][A-Za-z0-9_$]*/)?.[0];
    if (word) {
      tokens.push({ kind: 'word', value: word.toLowerCase() });
      index += word.length;
      continue;
    }
    const operator = ['::', '<=', '>=', '<>', '!='].find((candidate) => source.startsWith(candidate, index));
    if (operator) {
      tokens.push({ kind: 'operator', value: operator });
      index += operator.length;
      continue;
    }
    tokens.push({ kind: 'punctuation', value: char });
    index += 1;
  }
  return tokens;
}

function unqualifyPredicateColumns(tokens, tableName) {
  const result = [];
  for (let index = 0; index < tokens.length; index += 1) {
    const current = tokens[index];
    const next = tokens[index + 1];
    const afterNext = tokens[index + 2];
    const qualifier = current.kind === 'identifier' || current.kind === 'word'
      ? current.value.toLowerCase() : '';
    if (qualifier === tableName.toLowerCase() && next?.value === '.' &&
        (afterNext?.kind === 'identifier' || afterNext?.kind === 'word')) {
      result.push({ kind: 'word', value: afterNext.value.toLowerCase() });
      index += 2;
    } else {
      result.push(current);
    }
  }
  return result;
}

function normalizeInList(tokens) {
  const result = [];
  for (let index = 0; index < tokens.length; index += 1) {
    const left = tokens[index];
    if ((left.kind === 'word' || left.kind === 'identifier') &&
        tokens[index + 1]?.value === 'in' && tokens[index + 2]?.value === '(') {
      let depth = 0;
      let end = -1;
      for (let cursor = index + 2; cursor < tokens.length; cursor += 1) {
        if (tokens[cursor].value === '(') depth += 1;
        if (tokens[cursor].value === ')' && --depth === 0) { end = cursor; break; }
      }
      let cursor = index + 3;
      let validLiteralList = end > cursor;
      while (validLiteralList && cursor < end) {
        if (tokens[cursor]?.kind !== 'literal') { validLiteralList = false; break; }
        cursor += 1;
        if (tokens[cursor]?.value === '::') {
          cursor += 1;
          if (!['word', 'identifier'].includes(tokens[cursor]?.kind)) { validLiteralList = false; break; }
          cursor += 1;
        }
        if (cursor === end) break;
        if (tokens[cursor]?.value !== ',') { validLiteralList = false; break; }
        cursor += 1;
      }
      if (validLiteralList && cursor === end) {
        result.push(left, { kind: 'operator', value: '=' }, { kind: 'word', value: 'any' },
          { kind: 'punctuation', value: '(' }, { kind: 'word', value: 'array' },
          { kind: 'punctuation', value: '[' }, ...tokens.slice(index + 3, end),
          { kind: 'punctuation', value: ']' }, { kind: 'punctuation', value: ')' });
        index = end;
        continue;
      }
    }
    result.push(left);
  }
  return result;
}

function removeContextualLiteralCasts(tokens, columnTypes) {
  const omitted = new Set();
  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index];
    if (token.kind !== 'operator' || token.value !== '::' || tokens[index - 1]?.kind !== 'literal') continue;
    const cast = tokens[index + 1];
    if (!cast || !['word', 'identifier'].includes(cast.kind)) continue;
    let comparison = -1;
    for (let cursor = index - 2; cursor >= 0; cursor -= 1) {
      if (tokens[cursor].value === '=' && tokens.slice(cursor + 1, index).some((item) => item.value === 'any')) {
        comparison = cursor;
        break;
      }
      if (tokens[cursor].value === '=' && cursor === index - 2) { comparison = cursor; break; }
      if (tokens[cursor].value === 'and' || tokens[cursor].value === 'or') break;
    }
    const column = comparison >= 1 ? tokens[comparison - 1] : undefined;
    const expectedType = column && ['word', 'identifier'].includes(column.kind)
      ? columnTypes[column.value.toLowerCase()] : undefined;
    const castName = cast.value.toLowerCase();
    const harmless = expectedType === castName ||
      (expectedType === 'text' && ['text', 'varchar', 'character varying'].includes(castName));
    if (harmless) omitted.add(index), omitted.add(index + 1);
  }
  return tokens.filter((_, index) => !omitted.has(index));
}

function stripOuterPredicateParens(tokens) {
  let current = tokens;
  while (current[0]?.value === '(' && current.at(-1)?.value === ')') {
    let depth = 0;
    let wrapsWhole = true;
    for (let index = 0; index < current.length; index += 1) {
      if (current[index].value === '(') depth += 1;
      if (current[index].value === ')' && --depth === 0 && index !== current.length - 1) {
        wrapsWhole = false;
        break;
      }
    }
    if (!wrapsWhole) break;
    current = current.slice(1, -1);
  }
  return current;
}

function canonicalBooleanPredicate(tokens) {
  const current = stripOuterPredicateParens(tokens);
  for (const operator of ['or', 'and']) {
    const parts = [];
    let depth = 0;
    let start = 0;
    for (let index = 0; index < current.length; index += 1) {
      if (current[index].value === '(') depth += 1;
      if (current[index].value === ')') depth -= 1;
      if (depth === 0 && current[index].value === operator) {
        parts.push(current.slice(start, index));
        start = index + 1;
      }
    }
    if (parts.length) {
      parts.push(current.slice(start));
      return `${operator.toUpperCase()}(${parts.map(canonicalBooleanPredicate).join(',')})`;
    }
  }
  return current.map((token) => {
    if (token.kind === 'literal') return `'${token.value.replace(/'/g, "''")}'`;
    return token.value.toLowerCase();
  }).join('');
}

export function canonicalizeIndexPredicate(predicate, tableName, tableColumns = {}) {
  if (predicate === null || predicate === undefined || predicate === '') return '';
  const columnTypes = Object.fromEntries(Object.entries(tableColumns).map(([name, type]) => [name.toLowerCase(), String(type).toLowerCase()]));
  let tokens = predicateTokens(String(predicate));
  tokens = unqualifyPredicateColumns(tokens, tableName);
  tokens = normalizeInList(tokens);
  tokens = removeContextualLiteralCasts(tokens, columnTypes);
  return canonicalBooleanPredicate(tokens);
}

function isPredicatePunctuation(token, value) {
  return token?.kind === 'punctuation' && token.value === value;
}

function stripCheckWrapper(tokens) {
  if (tokens[0]?.kind !== 'word' || tokens[0].value !== 'check') return tokens;
  if (!isPredicatePunctuation(tokens[1], '(') || !isPredicatePunctuation(tokens.at(-1), ')')) {
    fail('Check constraint definition has an invalid CHECK wrapper.');
  }
  let depth = 0;
  for (let index = 1; index < tokens.length; index += 1) {
    if (isPredicatePunctuation(tokens[index], '(')) depth += 1;
    if (isPredicatePunctuation(tokens[index], ')')) {
      depth -= 1;
      if (depth === 0 && index !== tokens.length - 1) {
        fail('Check constraint definition has trailing data after its CHECK expression.');
      }
      if (depth < 0) fail('Check constraint definition has unbalanced parentheses.');
    }
  }
  if (depth !== 0) fail('Check constraint definition has unbalanced parentheses.');
  return tokens.slice(2, -1);
}

function unqualifyCheckTableColumns(tokens, tableName) {
  const result = [];
  for (let index = 0; index < tokens.length; index += 1) {
    const qualifier = tokens[index];
    const matchesTable = qualifier?.kind === 'word'
      ? qualifier.value === tableName.toLowerCase()
      : qualifier?.kind === 'identifier' && qualifier.value === tableName;
    if (matchesTable && tokens[index + 1]?.value === '.' &&
        ['word', 'identifier'].includes(tokens[index + 2]?.kind)) {
      result.push(tokens[index + 2]);
      index += 2;
    } else {
      result.push(qualifier);
    }
  }
  return result;
}

function stripCheckPrimaryParens(tokens) {
  const current = [...tokens];
  let changed = true;
  while (changed) {
    changed = false;
    for (let index = 0; index + 2 < current.length; index += 1) {
      const primary = current[index + 1];
      if (isPredicatePunctuation(current[index], '(') && isPredicatePunctuation(current[index + 2], ')') &&
          ['literal', 'number', 'word', 'identifier'].includes(primary.kind)) {
        current.splice(index, 3, primary);
        changed = true;
        break;
      }
    }
  }
  return current;
}

function stripCheckExpressionParens(tokens) {
  let current = tokens;
  while (isPredicatePunctuation(current[0], '(') && isPredicatePunctuation(current.at(-1), ')')) {
    let depth = 0;
    let enclosesWholeExpression = true;
    for (let index = 0; index < current.length; index += 1) {
      if (isPredicatePunctuation(current[index], '(')) depth += 1;
      if (isPredicatePunctuation(current[index], ')')) {
        depth -= 1;
        if (depth === 0 && index !== current.length - 1) {
          enclosesWholeExpression = false;
          break;
        }
      }
    }
    if (!enclosesWholeExpression) break;
    current = current.slice(1, -1);
  }
  return current;
}

function canonicalBooleanCheck(tokens) {
  const current = stripCheckExpressionParens(tokens);
  for (const operator of ['or', 'and']) {
    const parts = [];
    let depth = 0;
    let start = 0;
    for (let index = 0; index < current.length; index += 1) {
      if (isPredicatePunctuation(current[index], '(')) depth += 1;
      if (isPredicatePunctuation(current[index], ')')) depth -= 1;
      if (depth === 0 && current[index].kind === 'word' && current[index].value === operator) {
        parts.push(current.slice(start, index));
        start = index + 1;
      }
    }
    if (parts.length) {
      parts.push(current.slice(start));
      return `${operator.toUpperCase()}(${parts.map(canonicalBooleanCheck).join(',')})`;
    }
  }
  return current.map((token) => {
    if (token.kind === 'check-in-any') return `IN_ANY(${JSON.stringify(token.value)})`;
    if (token.kind === 'literal') return `'${token.value.replace(/'/g, "''")}'`;
    if (token.kind === 'identifier' && token.value !== token.value.toLowerCase()) {
      return `quoted:${JSON.stringify(token.value)}`;
    }
    return token.value.toLowerCase();
  }).join('');
}

function canonicalCheckColumnName(token) {
  if (token?.kind === 'word') return token.value.toLowerCase();
  if (token?.kind === 'identifier') {
    return token.value === token.value.toLowerCase() ? token.value.toLowerCase() : `quoted:${JSON.stringify(token.value)}`;
  }
  return undefined;
}

function canonicalCheckType(type) {
  const normalized = String(type ?? '').toLowerCase();
  if (normalized === 'text' || normalized === 'varchar' || normalized === 'character varying') return 'text';
  if (['integer', 'int', 'int4', 'serial'].includes(normalized)) return 'integer';
  if (['bigint', 'int8', 'bigserial'].includes(normalized)) return 'bigint';
  return normalized || undefined;
}

function checkLiteralList(tokens, start, end, expectedType, allowCasts) {
  const values = [];
  let cursor = start;
  while (cursor < end) {
    let value = tokens[cursor];
    if (isPredicatePunctuation(value, '(')) {
      const numericLiteral = tokens[cursor + 1];
      if (numericLiteral?.kind !== 'number' || !isPredicatePunctuation(tokens[cursor + 2], ')')) return undefined;
      value = numericLiteral;
      cursor += 3;
    } else {
      cursor += 1;
    }
    const type = canonicalCheckType(expectedType);
    const allowedValueKind = value?.kind === 'literal'
      ? type === 'text' || !['integer', 'bigint', 'boolean', 'date', 'timestamp', 'timestamp without time zone', 'timestamp with time zone'].includes(type)
      : value?.kind === 'number' && ['integer', 'bigint'].includes(type);
    if (!allowedValueKind) return undefined;
    if (tokens[cursor]?.value === '::') {
      if (!allowCasts) return undefined;
      const cast = tokens[cursor + 1];
      if (!['word', 'identifier'].includes(cast?.kind)) return undefined;
      let castName = cast.value;
      let castLength = 1;
      if (cast.kind === 'word' && cast.value === 'character' &&
          tokens[cursor + 2]?.kind === 'word' && tokens[cursor + 2].value === 'varying') {
        castName = 'character varying';
        castLength = 2;
      }
      const castType = canonicalCheckType(castName);
      const compatible = value.kind === 'literal'
        ? castType === type || (type === 'text' && castType === 'text')
        : castType === type;
      if (!compatible) return undefined;
      cursor += 1 + castLength;
    }
    values.push({ kind: value.kind, value: value.value });
    if (cursor === end) break;
    if (tokens[cursor]?.value !== ',') return undefined;
    cursor += 1;
  }
  return values.length ? values : undefined;
}

function normalizeCheckContextualLiteralCasts(tokens, columnTypes) {
  const result = [];
  for (let index = 0; index < tokens.length; index += 1) {
    const column = tokens[index];
    const columnName = canonicalCheckColumnName(column);
    const operator = tokens[index + 1];
    const literal = tokens[index + 2];
    if (!columnName || !['=', '<>', '!=', '<', '<=', '>', '>='].includes(operator?.value) ||
        !['literal', 'number'].includes(literal?.kind) ||
        tokens[index + 3]?.value !== '::') {
      result.push(column);
      continue;
    }
    const cast = tokens[index + 4];
    if (!['word', 'identifier'].includes(cast?.kind)) {
      result.push(column);
      continue;
    }
    let castName = cast.value;
    let castLength = 1;
    if (cast.kind === 'word' && cast.value === 'character' &&
        tokens[index + 5]?.kind === 'word' && tokens[index + 5].value === 'varying') {
      castName = 'character varying';
      castLength = 2;
    }
    const expectedType = canonicalCheckType(columnTypes[columnName]);
    const castType = canonicalCheckType(castName);
    const compatible = literal.kind === 'literal'
      ? expectedType === 'text' && castType === 'text' ||
        expectedType === castType && !['integer', 'bigint', 'boolean', 'date', 'timestamp',
          'timestamp without time zone', 'timestamp with time zone'].includes(expectedType)
      : ['integer', 'bigint'].includes(expectedType) && expectedType === castType;
    if (compatible) {
      result.push(column, operator, literal);
      index += 3 + castLength;
    } else {
      result.push(column);
    }
  }
  return result;
}

// Reconcile only a simple scalar-column IN-list with PostgreSQL's equivalent
// `column = ANY (ARRAY[...])` deparse form. Other ANY expressions, non-literal
// arrays, incompatible casts, and compound LHSs remain token-for-token strict.
function normalizeCheckInAny(tokens, columnTypes) {
  const result = [];
  for (let index = 0; index < tokens.length;) {
    const column = tokens[index];
    const columnName = canonicalCheckColumnName(column);
    const type = columnName && canonicalCheckType(columnTypes[columnName]);
    if (!type) {
      result.push(column);
      index += 1;
      continue;
    }
    const values = [];
    let end = -1;
    if (tokens[index + 1]?.kind === 'word' && tokens[index + 1].value === 'in' &&
        isPredicatePunctuation(tokens[index + 2], '(')) {
      let depth = 0;
      for (let cursor = index + 2; cursor < tokens.length; cursor += 1) {
        if (isPredicatePunctuation(tokens[cursor], '(')) depth += 1;
        if (isPredicatePunctuation(tokens[cursor], ')') && --depth === 0) { end = cursor; break; }
      }
      if (end !== -1) {
        const parsed = checkLiteralList(tokens, index + 3, end, type, false);
        if (parsed?.length === 1) {
          result.push(column, { kind: 'operator', value: '=' },
            { kind: parsed[0].kind, value: parsed[0].value });
          index = end + 1;
          continue;
        }
        if (parsed) values.push(...parsed);
      }
    } else if (tokens[index + 1]?.value === '=' &&
        tokens[index + 2]?.kind === 'word' && tokens[index + 2].value === 'any' &&
        isPredicatePunctuation(tokens[index + 3], '(') &&
        tokens[index + 4]?.kind === 'word' && tokens[index + 4].value === 'array' &&
        isPredicatePunctuation(tokens[index + 5], '[')) {
      let depth = 0;
      for (let cursor = index + 5; cursor < tokens.length; cursor += 1) {
        if (isPredicatePunctuation(tokens[cursor], '[')) depth += 1;
        if (isPredicatePunctuation(tokens[cursor], ']') && --depth === 0) { end = cursor; break; }
      }
      if (end !== -1 && isPredicatePunctuation(tokens[end + 1], ')')) {
        const parsed = checkLiteralList(tokens, index + 6, end, type, true);
        if (parsed?.length === 1) {
          result.push(column, { kind: 'operator', value: '=' },
            { kind: parsed[0].kind, value: parsed[0].value });
          index = end + 2;
          continue;
        }
        if (parsed) values.push(...parsed), end += 1;
      } else {
        end = -1;
      }
    }
    if (values.length && end !== -1) {
      result.push({ kind: 'check-in-any', value: { column: columnName, type, values } });
      index = end + 1;
      continue;
    }
    result.push(column);
    index += 1;
  }
  return result;
}

// BETWEEN expands only for a single integer/bigint column and numeric bounds.
// The grouped pair preserves its AND binding when the surrounding expression
// contains additional boolean conditions.
function normalizeCheckBetween(tokens, columnTypes) {
  const result = [];
  for (let index = 0; index < tokens.length;) {
    const column = tokens[index];
    const columnName = canonicalCheckColumnName(column);
    const type = columnName && canonicalCheckType(columnTypes[columnName]);
    const lower = tokens[index + 2];
    const upper = tokens[index + 4];
    const maxBound = type === 'integer' ? 2147483647n : type === 'bigint' ? 9223372036854775807n : undefined;
    const safeIntegerBound = (token) => token?.kind === 'number' && /^\d+$/.test(token.value) &&
      maxBound !== undefined && BigInt(token.value) <= maxBound;
    if (['integer', 'bigint'].includes(type) &&
        tokens[index + 1]?.kind === 'word' && tokens[index + 1].value === 'between' &&
        safeIntegerBound(lower) && tokens[index + 3]?.kind === 'word' && tokens[index + 3].value === 'and' &&
        safeIntegerBound(upper)) {
      result.push({ kind: 'punctuation', value: '(' }, column,
        { kind: 'operator', value: '>=' }, lower,
        { kind: 'word', value: 'and' }, column,
        { kind: 'operator', value: '<=' }, upper,
        { kind: 'punctuation', value: ')' });
      index += 5;
      continue;
    }
    result.push(column);
    index += 1;
  }
  return result;
}

function normalizeCheckTrim(tokens) {
  const result = [];
  for (let index = 0; index < tokens.length;) {
    if (tokens[index]?.kind !== 'word' || tokens[index].value !== 'trim' ||
        !isPredicatePunctuation(tokens[index + 1], '(')) {
      result.push(tokens[index]);
      index += 1;
      continue;
    }

    let depth = 0;
    let close = -1;
    for (let cursor = index + 1; cursor < tokens.length; cursor += 1) {
      if (isPredicatePunctuation(tokens[cursor], '(')) depth += 1;
      if (isPredicatePunctuation(tokens[cursor], ')') && --depth === 0) {
        close = cursor;
        break;
      }
    }
    if (close < 0) fail('Check constraint contains a malformed TRIM expression with unbalanced parentheses.');

    const argument = tokens.slice(index + 2, close);
    if (!argument.length) fail('Check constraint contains a malformed TRIM expression with an empty argument.');
    const trimMode = argument[0]?.kind === 'word' ? argument[0].value : undefined;
    if (['both', 'leading', 'trailing'].includes(trimMode)) {
      if (argument[1]?.kind !== 'word' || argument[1].value !== 'from' || argument.length < 3) {
        fail(`Check constraint contains a malformed TRIM(${trimMode.toUpperCase()} FROM ...) expression.`);
      }
      if (trimMode === 'both') {
        // PostgreSQL deparses TRIM(expr) as TRIM(BOTH FROM expr). Remove only
        // this grammar marker; the complete argument token sequence is kept.
        result.push(tokens[index], tokens[index + 1], ...normalizeCheckTrim(argument.slice(2)), tokens[close]);
        index = close + 1;
        continue;
      }
    } else if (trimMode === 'from') {
      fail('Check constraint contains a malformed TRIM expression with a missing trim mode.');
    }

    result.push(tokens[index], tokens[index + 1], ...normalizeCheckTrim(argument), tokens[close]);
    index = close + 1;
  }
  return result;
}

export function canonicalizeCheckConstraintDefinition(definition, tableName, columnTypes = {}) {
  if (typeof definition !== 'string' || typeof tableName !== 'string' || !tableName) {
    fail('Check constraint definition and owning table must be strings.');
  }
  let tokens = stripCheckWrapper(predicateTokens(definition));
  tokens = unqualifyCheckTableColumns(tokens, tableName);
  const normalizedTypes = Object.fromEntries(Object.entries(columnTypes).map(([name, type]) => {
    const prefix = `${tableName}.`;
    const localName = name.startsWith(prefix) ? name.slice(prefix.length) : name;
    return [localName.toLowerCase(), type];
  }));
  tokens = normalizeCheckTrim(tokens);
  tokens = normalizeCheckContextualLiteralCasts(tokens, normalizedTypes);
  tokens = normalizeCheckInAny(tokens, normalizedTypes);
  tokens = normalizeCheckBetween(tokens, normalizedTypes);
  tokens = stripCheckPrimaryParens(tokens);
  return canonicalBooleanCheck(tokens);
}

function sorted(values) {
  return [...values].sort((a, b) => a.localeCompare(b));
}

function assertSet(label, expectedValues, actualValues) {
  const expected = sorted(new Set(expectedValues));
  const actual = sorted(new Set(actualValues));
  if (JSON.stringify(expected) !== JSON.stringify(actual)) {
    const expectedSet = new Set(expected);
    const actualSet = new Set(actual);
    const missing = expected.filter((value) => !actualSet.has(value));
    const unexpected = actual.filter((value) => !expectedSet.has(value));
    fail(`Post-migration schema verification failed for ${label}; missing=${JSON.stringify(missing)}; unexpected=${JSON.stringify(unexpected)}.`);
  }
}

function expectedSnapshot(snapshot) {
  if (!snapshot || snapshot.dialect !== 'postgresql' || !snapshot.tables) {
    fail('The repository post-migration schema snapshot is invalid.');
  }

  const tables = Object.entries(snapshot.tables);
  const columns = [];
  const indexes = [];
  const constraints = [];
  const foreignKeys = [];
  const sequences = [];

  for (const [qualifiedName, table] of tables) {
    const [schema, tableName] = qualifiedName.split('.');
    if (schema !== 'public' || !identifier(tableName) || table.name !== tableName) {
      fail('The repository schema snapshot contains an unsupported table identity.');
    }
    for (const [columnName, column] of Object.entries(table.columns ?? {})) {
      if (!identifier(columnName) || column.name !== columnName) {
        fail('The repository schema snapshot contains an unsupported column identity.');
      }
      columns.push({ tableName, columnName, type: normalizeType(column.type), notNull: Boolean(column.notNull) });
      if (column.type === 'serial' || column.type === 'bigserial') {
        const sequenceName = `${tableName}_${columnName}_seq`;
        sequences.push(sequenceName.length > 63 ? sequenceName.slice(0, 63) : sequenceName);
      }
    }
    for (const index of Object.values(table.indexes ?? {})) {
      indexes.push({
        tableName,
        name: index.name,
        unique: Boolean(index.isUnique),
        method: index.method,
        columns: (index.columns ?? []).map((column) => normalizeDefinition(column.expression)),
        predicate: index.where ?? null,
      });
    }
    for (const constraint of Object.values(table.foreignKeys ?? {})) {
      const referencedParts = String(constraint.tableTo).split('.');
      const referencedSchema = referencedParts.length > 1 ? referencedParts.at(-2) : 'public';
      const referencedTable = referencedParts.at(-1);
      const name = normalizePostgresIdentifier(constraint.name);
      foreignKeys.push({
        tableSchema: 'public',
        tableName,
        name,
        referencedSchema,
        referencedTable,
        columnsFrom: constraint.columnsFrom,
        columnsTo: constraint.columnsTo,
        onDelete: constraint.onDelete,
        onUpdate: constraint.onUpdate,
        isDeferrable: false,
        initiallyDeferred: false,
        isValidated: true,
      });
      constraints.push({ tableSchema: 'public', tableName, name, sourceName: constraint.name, type: 'f',
        columns: constraint.columnsFrom, referencedSchema, referencedTable,
        referencedColumns: constraint.columnsTo, onDelete: constraint.onDelete, onUpdate: constraint.onUpdate,
        isDeferrable: false, initiallyDeferred: false, isValidated: true });
    }
    for (const constraint of Object.values(table.checkConstraints ?? {})) {
      constraints.push({ tableSchema: 'public', tableName, name: normalizePostgresIdentifier(constraint.name),
        sourceName: constraint.name, type: 'c', definition: constraint.value,
        sourceDefinition: constraint.value,
        isDeferrable: false, initiallyDeferred: false, isValidated: true });
    }
    for (const constraint of Object.values(table.uniqueConstraints ?? {})) {
      constraints.push({ tableSchema: 'public', tableName, name: normalizePostgresIdentifier(constraint.name),
        sourceName: constraint.name, type: 'u', columns: constraint.columns,
        isDeferrable: false, initiallyDeferred: false, isValidated: true });
    }
    for (const constraint of Object.values(table.compositePrimaryKeys ?? {})) {
      constraints.push({ tableSchema: 'public', tableName, name: normalizePostgresIdentifier(constraint.name),
        sourceName: constraint.name, type: 'p', columns: constraint.columns,
        isDeferrable: false, initiallyDeferred: false, isValidated: true });
    }
    if (!Object.values(table.compositePrimaryKeys ?? {}).length &&
        Object.values(table.columns ?? {}).some((column) => column.primaryKey)) {
      const name = `${tableName}_pkey`;
      constraints.push({ tableSchema: 'public', tableName, name, sourceName: name, type: 'p',
        columns: Object.values(table.columns).filter((column) => column.primaryKey).map((column) => column.name),
        isDeferrable: false, initiallyDeferred: false, isValidated: true });
    }
  }

  const constraintNames = new Map();
  for (const constraint of constraints) {
    const key = `${constraint.tableSchema}.${constraint.tableName}.${constraint.name}`;
    if (constraintNames.has(key)) {
      fail(`Repository snapshot constraint names collide after PostgreSQL 63-byte truncation on ${key}: ${JSON.stringify(constraintNames.get(key))} and ${JSON.stringify(constraint.sourceName)}.`);
    }
    constraintNames.set(key, constraint.sourceName);
  }

  return {
    tables: tables.map(([qualifiedName]) => qualifiedName.slice('public.'.length)),
    columns,
    columnTypes: Object.fromEntries(columns.map((column) => [`${column.tableName}.${column.columnName}`, column.type])),
    indexes,
    constraints,
    foreignKeys,
    enums: Object.entries(snapshot.enums ?? {}).flatMap(([qualifiedName, item]) =>
      (item.values ?? []).map((label) => ({ name: qualifiedName.slice('public.'.length), label }))
    ),
    views: Object.keys(snapshot.views ?? {}).map((qualifiedName) => qualifiedName.slice('public.'.length)),
    policies: Object.entries(snapshot.tables ?? {}).flatMap(([qualifiedName, table]) =>
      Object.values(table.policies ?? {}).map((policy) => ({ tableName: qualifiedName.slice('public.'.length), name: policy.name }))
    ),
    sequences,
  };
}

export function expectedSnapshotPublicIndexCount(snapshot) {
  if (!snapshot || snapshot.dialect !== 'postgresql' || !snapshot.tables) {
    fail('The repository post-migration schema snapshot is invalid.');
  }
  return Object.values(snapshot.tables).reduce((count, table) => count + Object.keys(table.indexes ?? {}).length, 0);
}

export function assertPostMigrationIndexesMatchSnapshot(snapshot, catalog) {
  const expected = expectedSnapshot(snapshot);
  const indexKey = (index) => `${index.table_name}.${index.index_name}`;
  const actualKeys = (catalog.indexes ?? []).map(indexKey);
  if (actualKeys.length !== new Set(actualKeys).size) {
    fail('Post-migration schema verification failed for public indexes; duplicate table/index pairs were returned.');
  }
  assertSet('public indexes', expected.indexes.map((index) => `${index.tableName}.${index.name}`),
    actualKeys);
  const actualIndexes = new Map((catalog.indexes ?? []).map((index) => [indexKey(index), index]));
  for (const index of expected.indexes) {
    const qualifiedName = `public.${index.tableName}.${index.name}`;
    const actual = actualIndexes.get(`${index.tableName}.${index.name}`);
    if (Boolean(actual.is_unique) !== index.unique) {
      fail(`Post-migration index uniqueness mismatch for ${qualifiedName}; expected=${index.unique}; actual=${Boolean(actual.is_unique)}.`);
    }
    if (actual.method !== index.method) {
      fail(`Post-migration index method mismatch for ${qualifiedName}; expected=${index.method}; actual=${actual.method}.`);
    }
    if (actual.is_valid !== true) {
      fail(`Post-migration index validity mismatch for ${qualifiedName}; expected=true; actual=${actual.is_valid}.`);
    }
    if (actual.is_ready !== true) {
      fail(`Post-migration index readiness mismatch for ${qualifiedName}; expected=true; actual=${actual.is_ready}.`);
    }
    const actualColumns = (actual.columns ?? []).map(normalizeDefinition);
    if (JSON.stringify(actualColumns) !== JSON.stringify(index.columns)) {
      fail(`Post-migration index columns mismatch for ${qualifiedName}; expected=${JSON.stringify(index.columns)}; actual=${JSON.stringify(actualColumns)}.`);
    }
    const tableColumnTypes = Object.fromEntries(expected.columns.filter((column) => column.tableName === index.tableName)
      .map((column) => [column.columnName, column.type]));
    if (canonicalizeIndexPredicate(actual.predicate, index.tableName, tableColumnTypes) !==
        canonicalizeIndexPredicate(index.predicate, index.tableName, tableColumnTypes)) {
      fail(`Post-migration index predicate mismatch for ${qualifiedName}; expected=${JSON.stringify(canonicalizeIndexPredicate(index.predicate, index.tableName, tableColumnTypes))}; actual=${JSON.stringify(canonicalizeIndexPredicate(actual.predicate, index.tableName, tableColumnTypes))}.`);
    }
  }
  return true;
}

export function assertPostMigrationNonIndexCatalogMatchesSnapshot(snapshot, catalog) {
  const expected = expectedSnapshot(snapshot);
  assertSet('public tables', expected.tables, (catalog.tables ?? []).map((row) => row.table_name));
  assertSet(
    'public columns',
    expected.columns.map((column) => `${column.tableName}.${column.columnName}`),
    (catalog.columns ?? []).map((column) => `${column.table_name}.${column.column_name}`)
  );

  const actualColumns = new Map((catalog.columns ?? []).map((row) => [`${row.table_name}.${row.column_name}`, row]));
  for (const column of expected.columns) {
    const actual = actualColumns.get(`${column.tableName}.${column.columnName}`);
    if (!actual || normalizeType(actual.data_type) !== column.type || Boolean(actual.not_null) !== column.notNull) {
      fail(`Post-migration column verification failed for public.${column.tableName}.${column.columnName}.`);
    }
  }

  const constraintKey = (constraint) => `${constraint.table_schema}.${constraint.table_name}.${normalizePostgresIdentifier(constraint.constraint_name)}.${constraint.constraint_type}`;
  const actualConstraints = new Map((catalog.constraints ?? []).map((constraint) => [constraintKey(constraint), constraint]));
  const checkConstraintMismatches = [];
  for (const constraint of expected.constraints.filter((item) => item.type === 'c')) {
    const key = `${constraint.tableSchema}.${constraint.tableName}.${constraint.name}.${constraint.type}`;
    const actual = actualConstraints.get(key);
    const exists = Boolean(actual);
    let definitionMatches = false;
    let canonicalizationError;
    if (exists) {
      try {
        definitionMatches = canonicalizeCheckConstraintDefinition(actual.definition, constraint.tableName, expected.columnTypes) ===
          canonicalizeCheckConstraintDefinition(constraint.definition, constraint.tableName, expected.columnTypes);
      } catch (error) {
        canonicalizationError = error instanceof Error ? error.message : 'Unsupported expression form.';
      }
    }
    const validationMatches = exists && Boolean(actual.is_validated) === constraint.isValidated;
    if (!exists || !definitionMatches || !validationMatches) {
      const strictFeatures = exists && !canonicalizationError
        ? [actual.definition?.includes('::') ? 'explicit cast retained for strict comparison' : null,
          /\b(?:ANY|ALL)\s*\(/i.test(actual.definition ?? '') ? 'unrecognized ANY/ALL expression retained for strict comparison' : null]
          .filter(Boolean).join(', ') || '<none>'
        : '<not available>';
      checkConstraintMismatches.push(`- ${key}; exists=${exists}; expected_expression=${safeConstraintExpression(constraint.sourceDefinition)}; actual_expression=${safeConstraintExpression(actual?.definition)}; expected_validated=${constraint.isValidated}; actual_validated=${exists ? Boolean(actual.is_validated) : '<missing>'}; strict_features=${strictFeatures}${canonicalizationError ? `; canonicalization_error=${safeConstraintExpression(canonicalizationError)}` : ''}.`);
    }
  }
  if (checkConstraintMismatches.length) {
    fail(`Post-migration check constraint verification found ${checkConstraintMismatches.length} mismatch(es):\n${checkConstraintMismatches.join('\n')}`);
  }
  assertSet('public constraints', expected.constraints.map((constraint) => `${constraint.tableSchema}.${constraint.tableName}.${constraint.name}.${constraint.type}`),
    (catalog.constraints ?? []).map(constraintKey));
  for (const constraint of expected.constraints) {
    const key = `${constraint.tableSchema}.${constraint.tableName}.${constraint.name}.${constraint.type}`;
    const actual = actualConstraints.get(key);
    const actualColumns = normalizePostgresTextArray(actual?.columns, `Columns for ${key}`);
    if (constraint.columns && JSON.stringify(actualColumns) !== JSON.stringify(constraint.columns)) {
      fail(`Post-migration constraint columns mismatch for ${key}; expected=${JSON.stringify(constraint.columns)}; actual=${JSON.stringify(actualColumns)}.`);
    }
    if (Boolean(actual?.is_deferrable) !== constraint.isDeferrable ||
        Boolean(actual?.initially_deferred) !== constraint.initiallyDeferred ||
        Boolean(actual?.is_validated) !== constraint.isValidated) {
      fail(`Post-migration constraint state mismatch for ${key}; expected deferrable=${constraint.isDeferrable}, initially_deferred=${constraint.initiallyDeferred}, validated=${constraint.isValidated}; actual deferrable=${Boolean(actual?.is_deferrable)}, initially_deferred=${Boolean(actual?.initially_deferred)}, validated=${Boolean(actual?.is_validated)}.`);
    }
    if (constraint.type === 'f' &&
        (actual?.referenced_schema !== constraint.referencedSchema ||
         actual?.referenced_table !== constraint.referencedTable ||
         JSON.stringify(normalizePostgresTextArray(actual?.referenced_columns,
           `Referenced columns for ${key}`)) !== JSON.stringify(constraint.referencedColumns) ||
         actual?.on_delete !== constraint.onDelete || actual?.on_update !== constraint.onUpdate)) {
      fail(`Post-migration foreign key definition mismatch for ${key}; expected referenced=${constraint.referencedSchema}.${constraint.referencedTable}(${JSON.stringify(constraint.referencedColumns)}), on_delete=${constraint.onDelete}, on_update=${constraint.onUpdate}; actual referenced=${actual?.referenced_schema}.${actual?.referenced_table}(${JSON.stringify(actual?.referenced_columns ?? [])}), on_delete=${actual?.on_delete}, on_update=${actual?.on_update}.`);
    }
  }

  const foreignKeyKey = (foreignKey) => JSON.stringify({
    tableSchema: foreignKey.table_schema,
    table: foreignKey.table_name,
    name: normalizePostgresIdentifier(foreignKey.constraint_name),
    referencedSchema: foreignKey.referenced_schema,
    referencedTable: foreignKey.referenced_table,
    columnsFrom: normalizePostgresTextArray(foreignKey.columns_from, `Constrained columns for ${foreignKey.constraint_name}`),
    columnsTo: normalizePostgresTextArray(foreignKey.columns_to, `Referenced columns for ${foreignKey.constraint_name}`),
    onDelete: foreignKey.on_delete,
    onUpdate: foreignKey.on_update,
    isDeferrable: Boolean(foreignKey.is_deferrable),
    initiallyDeferred: Boolean(foreignKey.initially_deferred),
    isValidated: Boolean(foreignKey.is_validated),
  });
  const expectedForeignKeys = expected.foreignKeys.map((foreignKey) => JSON.stringify({
    tableSchema: foreignKey.tableSchema,
    table: foreignKey.tableName,
    name: foreignKey.name,
    referencedSchema: foreignKey.referencedSchema,
    referencedTable: foreignKey.referencedTable,
    columnsFrom: foreignKey.columnsFrom,
    columnsTo: foreignKey.columnsTo,
    onDelete: foreignKey.onDelete,
    onUpdate: foreignKey.onUpdate,
    isDeferrable: foreignKey.isDeferrable,
    initiallyDeferred: foreignKey.initiallyDeferred,
    isValidated: foreignKey.isValidated,
  }));
  assertSet('public foreign key definitions', expectedForeignKeys, (catalog.foreignKeys ?? []).map(foreignKeyKey));

  const enumKey = (item) => `${item.enum_name}.${item.enum_label}`;
  assertSet('public enum labels', expected.enums.map((item) => `${item.name}.${item.label}`),
    (catalog.enums ?? []).map(enumKey));
  assertSet('public views', expected.views, (catalog.views ?? []).map((row) => row.view_name));
  assertSet('public row security policies', expected.policies.map((item) => `${item.tableName}.${item.name}`),
    (catalog.policies ?? []).map((item) => `${item.table_name}.${item.policy_name}`));
  assertSet('public sequences', expected.sequences, (catalog.sequences ?? []).map((row) => row.sequence_name));
  return true;
}

export function assertPostMigrationCatalogMatchesSnapshot(snapshot, catalog) {
  assertPostMigrationIndexesMatchSnapshot(snapshot, catalog);
  assertPostMigrationNonIndexCatalogMatchesSnapshot(snapshot, catalog);
  if (snapshot.tables?.['public.organization_standard_cohorts']) assertStandardCohortImmutabilityTrigger(catalog);
  return true;
}

export function assertStandardCohortImmutabilityTrigger(catalog) {
  const matches = (catalog.triggers ?? []).filter((trigger) =>
    trigger.table_schema === 'public' && trigger.table_name === 'organization_standard_cohorts' &&
    trigger.trigger_name === 'organization_standard_cohorts_immutable_trigger'
  );
  const trigger = matches[0];
  const definition = String(trigger?.function_definition ?? '');
  if (matches.length !== 1 ||
      trigger.function_name !== 'prevent_standard_cohort_assignment_mutation' ||
      trigger.enabled !== 'O' || trigger.is_before !== true ||
      trigger.on_update !== true || trigger.on_delete !== true ||
      !definition.includes("RAISE EXCEPTION 'Standard customer cohort assignments are immutable'")) {
    fail('Post-migration cohort assignment immutability trigger is missing, disabled, or has an incorrect definition.');
  }
  return true;
}

export function assertApprovedMigrationHistoryCount(entries, actualRows, expectedCount) {
  if (expectedCount === 26 && entries[25]?.tag !== '0025_notification_capture_link_reconciliation') {
    fail('Repository migration journal does not end at the approved 0025 migration.');
  }
  if (expectedCount === 27 && entries[26]?.tag !== '0026_paytm_subscription_gateway') {
    fail('Repository migration journal does not end at the approved 0026 Paytm migration.');
  }
  if (expectedCount === 28 && entries[27]?.tag !== '0027_early_sphinx') {
    fail('Repository migration journal does not end at the approved 0027 cohort and notification commerce migration.');
  }
  if (expectedCount === 29 && entries[28]?.tag !== '0028_razorpay_notification_wallet_provider') {
    fail('Repository migration journal does not end at the approved 0028 Razorpay notification wallet migration.');
  }
  if (expectedCount === 30 && entries[29]?.tag !== '0029_uploaded_files_delete_pending') {
    fail('Repository migration journal does not end at the approved 0029 uploaded files delete pending migration.');
  }
  if (expectedCount === 31 && entries[30]?.tag !== '0030_organization_whatsapp_configs') {
    fail('Repository migration journal does not end at the approved 0030 organization WhatsApp configs migration.');
  }
  if (expectedCount === 32 && entries[31]?.tag !== '0031_historical_logbook_records') {
    fail('Repository migration journal does not end at the approved 0031 historical logbook records migration.');
  }
  if (actualRows.length !== expectedCount) {
    fail(`Migration history must contain exactly ${expectedCount} verified entries.`);
  }
  for (let index = 0; index < expectedCount; index += 1) {
    const expected = entries[index];
    const actual = actualRows[index];
    if (!expected || !actual || String(actual.hash).toLowerCase() !== String(expected.hash).toLowerCase() ||
        Number(actual.created_at) !== Number(expected.when)) {
      fail(`Migration history hash, timestamp, or order mismatch at entry ${index}.`);
    }
  }
  return true;
}

export function safeMigrationDiagnostic(error, secrets = []) {
  const fields = {};
  let current = error;
  let leaf = error;
  for (let depth = 0; depth < 4 && current && typeof current === 'object'; depth += 1) {
    leaf = current;
    for (const key of ['code', 'severity', 'schema', 'table', 'column', 'constraint']) {
      const value = current[key];
      if (typeof value !== 'string' || fields[key]) continue;
      if (key === 'code' && !/^(?:[0-9A-Z]{5}|ECONN[A-Z]+|ETIMEDOUT|EHOSTUNREACH|ENOTFOUND|EPIPE)$/.test(value)) continue;
      if (key === 'severity' && !/^(?:ERROR|FATAL|PANIC|WARNING)$/.test(value)) continue;
      if (['schema', 'table', 'column', 'constraint'].includes(key) && !identifier(value)) continue;
      fields[key] = value;
    }
    current = current.cause;
  }
  const root = leaf && typeof leaf === 'object' ? leaf : {};
  const safeName = typeof root.name === 'string' && /^[A-Za-z][A-Za-z0-9]*$/.test(root.name) ? root.name : 'Error';
  let safeMessage = typeof root.message === 'string' ? root.message : '';
  if (/^Failed query:/i.test(safeMessage)) safeMessage = 'migration query failed; SQL text suppressed';
  safeMessage = safeMessage
    .replace(/postgres(?:ql)?:\/\/[^\s"'<>]+/gi, '[redacted database URL]')
    .replace(/\b(password|passwd|secret|token|api[_-]?key)\b\s*[=:]\s*[^\s,;]+/gi, '$1=[redacted]')
    .replace(/[\r\n\t]+/g, ' ')
    .slice(0, 300);
  for (const secret of [...secrets].filter((value) => typeof value === 'string' && value.length > 0).sort((a, b) => b.length - a.length)) {
    safeMessage = safeMessage.split(secret).join('[redacted]');
  }
  const context = Object.entries(fields).map(([key, value]) => `${key}=${value}`);
  if (safeMessage) context.unshift(`error=${safeName}: ${safeMessage}`);
  return context.join('; ') || 'diagnostic=unavailable';
}

export async function readPostMigrationCatalog(client) {
  const tables = await client.query("SELECT c.relname AS table_name FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public' AND c.relkind IN ('r','p') ORDER BY c.relname");
  const columns = await client.query("SELECT c.relname AS table_name, a.attname AS column_name, format_type(a.atttypid,a.atttypmod) AS data_type, a.attnotnull AS not_null FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace JOIN pg_attribute a ON a.attrelid=c.oid LEFT JOIN pg_attrdef d ON d.adrelid=c.oid AND d.adnum=a.attnum WHERE n.nspname='public' AND c.relkind IN ('r','p') AND a.attnum>0 AND NOT a.attisdropped ORDER BY c.relname,a.attnum");
  const indexes = await client.query("SELECT t.relname AS table_name, i.relname AS index_name, x.indisunique AS is_unique, x.indisvalid AS is_valid, x.indisready AS is_ready, am.amname AS method, ARRAY(SELECT pg_get_indexdef(x.indexrelid, pos, true) FROM generate_series(1,x.indnkeyatts) pos) AS columns, pg_get_expr(x.indpred,x.indrelid) AS predicate FROM pg_index x JOIN pg_class t ON t.oid=x.indrelid JOIN pg_namespace n ON n.oid=t.relnamespace JOIN pg_class i ON i.oid=x.indexrelid JOIN pg_am am ON am.oid=i.relam WHERE n.nspname='public' AND NOT EXISTS (SELECT 1 FROM pg_constraint c WHERE c.conindid=x.indexrelid AND c.contype IN ('p','u','x')) ORDER BY t.relname,i.relname");
  const constraints = await client.query("SELECT n.nspname AS table_schema, t.relname AS table_name, c.conname AS constraint_name, c.contype AS constraint_type, pg_get_constraintdef(c.oid) AS definition, ARRAY(SELECT a.attname::text FROM unnest(c.conkey) WITH ORDINALITY k(attnum,ord) JOIN pg_attribute a ON a.attrelid=c.conrelid AND a.attnum=k.attnum ORDER BY k.ord)::text[] AS columns, rn.nspname AS referenced_schema, rt.relname AS referenced_table, ARRAY(SELECT a.attname::text FROM unnest(c.confkey) WITH ORDINALITY k(attnum,ord) JOIN pg_attribute a ON a.attrelid=c.confrelid AND a.attnum=k.attnum ORDER BY k.ord)::text[] AS referenced_columns, CASE WHEN c.contype <> 'f' THEN NULL ELSE CASE c.confdeltype WHEN 'a' THEN 'no action' WHEN 'r' THEN 'restrict' WHEN 'c' THEN 'cascade' WHEN 'n' THEN 'set null' WHEN 'd' THEN 'set default' END END AS on_delete, CASE WHEN c.contype <> 'f' THEN NULL ELSE CASE c.confupdtype WHEN 'a' THEN 'no action' WHEN 'r' THEN 'restrict' WHEN 'c' THEN 'cascade' WHEN 'n' THEN 'set null' WHEN 'd' THEN 'set default' END END AS on_update, c.condeferrable AS is_deferrable, c.condeferred AS initially_deferred, c.convalidated AS is_validated FROM pg_constraint c JOIN pg_class t ON t.oid=c.conrelid JOIN pg_namespace n ON n.oid=t.relnamespace LEFT JOIN pg_class rt ON rt.oid=c.confrelid LEFT JOIN pg_namespace rn ON rn.oid=rt.relnamespace WHERE n.nspname='public' ORDER BY t.relname,c.conname");
  const foreignKeys = constraints.rows.filter((constraint) => constraint.constraint_type === 'f').map((constraint) => ({
    table_schema: constraint.table_schema,
    table_name: constraint.table_name,
    constraint_name: constraint.constraint_name,
    referenced_schema: constraint.referenced_schema,
    referenced_table: constraint.referenced_table,
    columns_from: constraint.columns,
    columns_to: constraint.referenced_columns,
    on_delete: constraint.on_delete,
    on_update: constraint.on_update,
    is_deferrable: constraint.is_deferrable,
    initially_deferred: constraint.initially_deferred,
    is_validated: constraint.is_validated,
  }));
  const enums = await client.query("SELECT t.typname AS enum_name, e.enumlabel AS enum_label FROM pg_type t JOIN pg_namespace n ON n.oid=t.typnamespace JOIN pg_enum e ON e.enumtypid=t.oid WHERE n.nspname='public' ORDER BY t.typname,e.enumsortorder");
  const views = await client.query("SELECT c.relname AS view_name FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public' AND c.relkind IN ('v','m') ORDER BY c.relname");
  const policies = await client.query("SELECT t.relname AS table_name, p.polname AS policy_name FROM pg_policy p JOIN pg_class t ON t.oid=p.polrelid JOIN pg_namespace n ON n.oid=t.relnamespace WHERE n.nspname='public' ORDER BY t.relname,p.polname");
  const sequences = await client.query("SELECT c.relname AS sequence_name FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public' AND c.relkind='S' ORDER BY c.relname");
  const triggers = await client.query("SELECT n.nspname AS table_schema, relation.relname AS table_name, trg.tgname AS trigger_name, proc.proname AS function_name, trg.tgenabled AS enabled, (trg.tgtype & 2) <> 0 AS is_before, (trg.tgtype & 16) <> 0 AS on_update, (trg.tgtype & 8) <> 0 AS on_delete, pg_get_functiondef(proc.oid) AS function_definition FROM pg_trigger AS trg JOIN pg_class AS relation ON relation.oid=trg.tgrelid JOIN pg_namespace AS n ON n.oid=relation.relnamespace JOIN pg_proc AS proc ON proc.oid=trg.tgfoid WHERE n.nspname='public' AND relation.relname='organization_standard_cohorts' AND NOT trg.tgisinternal ORDER BY trg.tgname");
  return { tables: tables.rows, columns: columns.rows, indexes: indexes.rows,
    constraints: constraints.rows, foreignKeys, enums: enums.rows, views: views.rows,
    policies: policies.rows, sequences: sequences.rows, triggers: triggers.rows };
}
