import { describe, expect, it } from "vitest";
import {
  APP_ROLE,
  APP_ROLE_SEQUENCE,
  APP_ROLE_TABLES,
  appRoleAccountStatements,
  appRoleConnectionString,
  appRoleSetupStatements,
  checkSchemaCreateDenied,
  redactSecret,
  validateAppRolePrivileges,
  type AppRolePrivilegeRow,
  type Queryable,
} from "../lib/app-role.ts";

const VALID_PRIVILEGES: AppRolePrivilegeRow = {
  can_login: true,
  superuser: false,
  create_db: false,
  create_role: false,
  replication: false,
  bypass_rls: false,
  schema_usage: true,
  schema_create: false,
  db_connect: true,
  db_create: false,
  table_dml: true,
  sequence_usage: true,
  sequence_update: false,
};

function fakeClient(handler: (sql: string) => Promise<void> | void): { client: Queryable; queries: string[] } {
  const queries: string[] = [];
  const client = {
    query: async (sql: string) => {
      queries.push(sql);
      await handler(sql);
      return { rows: [], rowCount: 0 };
    },
  } as unknown as Queryable;
  return { client, queries };
}

describe("Postgres app role setup", () => {
  it("builds idempotent account statements with reset attributes and search_path", () => {
    const created = appRoleAccountStatements("'pw'", false);
    expect(created[0]).toContain(`CREATE ROLE "${APP_ROLE}" WITH LOGIN PASSWORD 'pw'`);
    expect(created.join("\n")).toContain("NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS");
    expect(created.join("\n")).toContain("RESET ALL");
    expect(created.join("\n")).toContain("SET search_path = public");

    const updated = appRoleAccountStatements("'pw'", true);
    expect(updated[0]).toContain(`ALTER ROLE "${APP_ROLE}" WITH LOGIN PASSWORD 'pw'`);
  });

  it("grants DML and sequence usage while revoking schema and database CREATE", () => {
    const sql = appRoleSetupStatements('"railway"').join("\n");
    expect(sql).toContain(`REVOKE ALL PRIVILEGES ON SCHEMA public FROM "${APP_ROLE}"`);
    expect(sql).toContain(`GRANT USAGE ON SCHEMA public TO "${APP_ROLE}"`);
    for (const table of APP_ROLE_TABLES) expect(sql).toContain(`public.${table}`);
    expect(sql).toContain(`GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE`);
    expect(sql).toContain(`GRANT USAGE, SELECT ON SEQUENCE public.${APP_ROLE_SEQUENCE}`);
    expect(sql).not.toContain(`UPDATE ON SEQUENCE`);
    expect(sql).toContain(`REVOKE ALL PRIVILEGES ON DATABASE "railway" FROM "${APP_ROLE}"`);
    expect(sql).toContain(`GRANT CONNECT ON DATABASE "railway" TO "${APP_ROLE}"`);
  });

  it("validates the least-privilege catalog row and reports forbidden rights", () => {
    expect(validateAppRolePrivileges(VALID_PRIVILEGES)).toEqual([]);
    expect(validateAppRolePrivileges({ ...VALID_PRIVILEGES, schema_create: true }).join(" ")).toContain("CREATE on schema public");
    expect(validateAppRolePrivileges({ ...VALID_PRIVILEGES, db_create: true }).join(" ")).toContain("CREATE on the database");
    expect(validateAppRolePrivileges({ ...VALID_PRIVILEGES, superuser: true }).join(" ")).toContain("SUPERUSER");
    expect(validateAppRolePrivileges({ ...VALID_PRIVILEGES, table_dml: false }).join(" ")).toContain("DML");
    expect(validateAppRolePrivileges({ ...VALID_PRIVILEGES, sequence_update: true }).join(" ")).toContain(
      "UPDATE on demo_runs_id_seq",
    );
    expect(validateAppRolePrivileges(undefined).join(" ")).toContain("not found");
  });

  it("passes the schema denial check only when both CREATE attempts fail with 42501", async () => {
    const denied = fakeClient((sql) => {
      if (sql.startsWith("CREATE ")) throw Object.assign(new Error("permission denied"), { code: "42501" });
    });
    await expect(checkSchemaCreateDenied(denied.client)).resolves.toEqual({
      tableCreateDenied: true,
      schemaCreateDenied: true,
      denied: true,
    });
    expect(denied.queries.filter((query) => query === "BEGIN")).toHaveLength(2);
    expect(denied.queries.filter((query) => query === "ROLLBACK")).toHaveLength(2);

    const allowed = fakeClient(() => undefined);
    await expect(checkSchemaCreateDenied(allowed.client)).resolves.toEqual({
      tableCreateDenied: false,
      schemaCreateDenied: false,
      denied: false,
    });

    const wrongError = fakeClient((sql) => {
      if (sql.startsWith("CREATE ")) throw Object.assign(new Error("duplicate table"), { code: "42P07" });
    });
    await expect(checkSchemaCreateDenied(wrongError.client)).rejects.toThrow("duplicate table");
  });

  it("builds an app connection URL and redacts secrets from errors", () => {
    const url = appRoleConnectionString("postgresql://owner:old@localhost:5432/railway?sslmode=disable", "p@ss word");
    const parsed = new URL(url);
    expect(parsed.username).toBe(APP_ROLE);
    expect(decodeURIComponent(parsed.password)).toBe("p@ss word");
    expect(url).toContain("p%40ss%20word");
    expect(parsed.pathname).toBe("/railway");
    expect(parsed.searchParams.get("sslmode")).toBe("disable");
    expect(redactSecret("failed for postgresql://owner:old@localhost/db using p@ss word", "p@ss word")).not.toContain("p@ss word");
    expect(redactSecret("failed for postgresql://owner:old@localhost/db", "x")).toContain("postgres://<redacted>");
  });
});
