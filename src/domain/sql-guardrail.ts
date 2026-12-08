const FORBIDDEN_SQL_PATTERN =
  /\b(insert|update|delete|drop|alter|create|replace|truncate|attach|detach|pragma|vacuum|exec|execute|union|into)\b/i;

const TABLE_REF_PATTERN = /\b(?:from|join)\s+["`[]?([a-zA-Z_][a-zA-Z0-9_]*)["`\]]?/gi;

export interface SqlValidationResult {
  valid: boolean;
  normalizedSql: string;
  referencedTables: string[];
  reason?: string;
}

/**
 * Validates that a SQL string is a single-statement, comment-free, read-only SELECT query.
 */
export function validateReadOnlySql(
  sql: string,
  allowedTables?: ReadonlySet<string>,
): SqlValidationResult {
  const cleaned = sql.trim().replace(/;+\s*$/, '');
  if (!cleaned) {
    return { valid: false, normalizedSql: '', referencedTables: [], reason: 'Empty SQL query.' };
  }
  if (cleaned.includes(';') || cleaned.includes('--') || cleaned.includes('/*') || cleaned.includes('*/')) {
    return {
      valid: false,
      normalizedSql: cleaned,
      referencedTables: [],
      reason: 'Multi-statement or SQL comment tokens are blocked.',
    };
  }
  if (!/^select\s+/i.test(cleaned)) {
    return {
      valid: false,
      normalizedSql: cleaned,
      referencedTables: [],
      reason: 'Only read-only SELECT queries are permitted.',
    };
  }
  if (FORBIDDEN_SQL_PATTERN.test(cleaned)) {
    return {
      valid: false,
      normalizedSql: cleaned,
      referencedTables: [],
      reason: 'Mutating or privileged SQL keyword detected.',
    };
  }

  const referencedTables: string[] = [];
  for (const match of cleaned.matchAll(TABLE_REF_PATTERN)) {
    const tableName = match[1];
    if (tableName) {
      referencedTables.push(tableName);
      if (allowedTables && !allowedTables.has(tableName)) {
        return {
          valid: false,
          normalizedSql: cleaned,
          referencedTables,
          reason: `Table '${tableName}' is not in the read-only allowlist.`,
        };
      }
    }
  }

  return { valid: true, normalizedSql: cleaned, referencedTables };
}
