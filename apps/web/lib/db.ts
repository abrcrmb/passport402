/** Server-only SQLite handle shared by routes and pages. */
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { openInvoiceDb, type InvoiceDatabase } from "@passport402/sdk/db";

const here = dirname(fileURLToPath(import.meta.url));
const ROOT_DATA_DIR = resolve(here, "../../../data");

declare global {
  var __passportDb: InvoiceDatabase | undefined;
}

export function getInvoiceDb(): InvoiceDatabase {
  if (!globalThis.__passportDb) {
    const configured = process.env.DATA_DIR;
    const dir = configured ? resolve(configured) : ROOT_DATA_DIR;
    globalThis.__passportDb = openInvoiceDb(resolve(dir, "passport.db"));
  }
  return globalThis.__passportDb;
}
