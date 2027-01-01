/**
 * Shared SQL and checks for the least-privilege Postgres app role.
 * Never include passwords or connection URLs in logs or errors.
 */
import type { Client } from "pg";

export const APP_ROLE = "passport_app";
export const APP_ROLE_SCHEMA = "public";
export const APP_ROLE_TABLES = ["invoices", "demo_runs", "demo_ip_runs", "kv", "db_locks"] as const;
export const APP_ROLE_SEQUENCE = "demo_runs_id_seq";

export type Queryable = Pick<Client, "query">;

export function appRoleAccountStatements(passwordLiteral: string, roleExists: boolean): string[] {
  const role = `"${APP_ROLE}"`;
  return [
    roleExists
      ? `ALTER ROLE ${role} WITH LOGIN PASSWORD ${passwordLiteral}`
      : `CREATE ROLE ${role} WITH LOGIN PASSWORD ${passwordLiteral}`,
    `ALTER ROLE ${role} WITH NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS`,
    `ALTER ROLE ${role} RESET ALL`,
    `ALTER ROLE ${role} SET search_path = ${APP_ROLE_SCHEMA}`,
  ];
}

export function appRoleSetupStatements(databaseIdent: string): string[] {
  const role = `"${APP_ROLE}"`;
  const tables = APP_ROLE_TABLES.map((table) => `${APP_ROLE_SCHEMA}.${table}`).join(", ");
  return [
    `REVOKE ALL PRIVILEGES ON SCHEMA ${APP_ROLE_SCHEMA} FROM ${role}`,
    `GRANT USAGE ON SCHEMA ${APP_ROLE_SCHEMA} TO ${role}`,
    `REVOKE ALL PRIVILEGES ON TABLE ${tables} FROM ${role}`,
    `GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE ${tables} TO ${role}`,
    `REVOKE ALL PRIVILEGES ON SEQUENCE ${APP_ROLE_SCHEMA}.${APP_ROLE_SEQUENCE} FROM ${role}`,
    `GRANT USAGE, SELECT ON SEQUENCE ${APP_ROLE_SCHEMA}.${APP_ROLE_SEQUENCE} TO ${role}`,
    `REVOKE ALL PRIVILEGES ON DATABASE ${databaseIdent} FROM ${role}`,
    `GRANT CONNECT ON DATABASE ${databaseIdent} TO ${role}`,
  ];
}

export const APP_ROLE_PRIVILEGE_SQL = `
SELECT
  r.rolcanlogin AS can_login,
  r.rolsuper AS superuser,
  r.rolcreatedb AS create_db,
  r.rolcreaterole AS create_role,
  r.rolreplication AS replication,
  r.rolbypassrls AS bypass_rls,
  has_schema_privilege(r.rolname, 'public', 'USAGE') AS schema_usage,
  has_schema_privilege(r.rolname, 'public', 'CREATE') AS schema_create,
  has_database_privilege(r.rolname, current_database(), 'CONNECT') AS db_connect,
  has_database_privilege(r.rolname, current_database(), 'CREATE') AS db_create,
  has_sequence_privilege(r.rolname, 'public.demo_runs_id_seq', 'USAGE') AS sequence_usage,
  has_sequence_privilege(r.rolname, 'public.demo_runs_id_seq', 'UPDATE') AS sequence_update,
  (
    SELECT bool_and(has_table_privilege(r.rolname, 'public.' || t.table_name, 'SELECT, INSERT, UPDATE, DELETE'))
    FROM unnest($2::text[]) AS t(table_name)
  ) AS table_dml
FROM pg_roles r
WHERE r.rolname = $1
`;

export interface AppRolePrivilegeRow {
  can_login: boolean;
  superuser: boolean;
  create_db: boolean;
  create_role: boolean;
  replication: boolean;
  bypass_rls: boolean;
  schema_usage: boolean;
  schema_create: boolean;
  db_connect: boolean;
  db_create: boolean;
  table_dml: boolean | null;
  sequence_usage: boolean;
  sequence_update: boolean;
}

export function validateAppRolePrivileges(row: AppRolePrivilegeRow | undefined): string[] {
  if (!row) return ["role was not found after setup"];
  const errors: string[] = [];
  if (!row.can_login) errors.push("LOGIN is missing");
  if (row.superuser) errors.push("SUPERUSER is set");
  if (row.create_db) errors.push("CREATEDB is set");
  if (row.create_role) errors.push("CREATEROLE is set");
  if (row.replication) errors.push("REPLICATION is set");
  if (row.bypass_rls) errors.push("BYPASSRLS is set");
  if (!row.schema_usage) errors.push("USAGE on schema public is missing");
  if (row.schema_create) errors.push("CREATE on schema public is allowed");
  if (!row.db_connect) errors.push("CONNECT on the database is missing");
  if (row.db_create) errors.push("CREATE on the database is allowed");
  if (row.table_dml !== true) errors.push("DML on one or more app tables is missing");
  if (!row.sequence_usage) errors.push("USAGE on demo_runs_id_seq is missing");
  if (row.sequence_update) errors.push("UPDATE on demo_runs_id_seq is allowed");
  return errors;
}

export interface SchemaCreateCheck {
  tableCreateDenied: boolean;
  schemaCreateDenied: boolean;
  denied: boolean;
}

async function attemptCreateDenied(client: Queryable, sql: string): Promise<boolean> {
  await client.query("BEGIN");
  try {
    await client.query(sql);
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    const code = typeof error === "object" && error !== null && "code" in error ? (error as { code?: unknown }).code : null;
    if (code !== "42501") throw error;
    return true;
  }
  await client.query("ROLLBACK");
  return false;
}

export async function checkSchemaCreateDenied(client: Queryable): Promise<SchemaCreateCheck> {
  const tableCreateDenied = await attemptCreateDenied(client, "CREATE TABLE public.passport_app_schema_check (id integer)");
  const schemaCreateDenied = await attemptCreateDenied(client, "CREATE SCHEMA passport_app_schema_check");
  return { tableCreateDenied, schemaCreateDenied, denied: tableCreateDenied && schemaCreateDenied };
}

export function appRoleConnectionString(adminUrl: string, password: string): string {
  const url = new URL(adminUrl);
  url.username = APP_ROLE;
  url.password = password;
  return url.toString();
}

export function redactSecret(text: string, secret: string): string {
  const withoutUrl = text.replace(/postgres(?:ql)?:\/\/\S+/gi, "postgres://<redacted>");
  return secret ? withoutUrl.split(secret).join("<redacted>") : withoutUrl;
}
