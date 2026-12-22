/** Load the public testnet deployment file. No secrets live here. */
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { Deployment } from "./types.ts";

const here = dirname(fileURLToPath(import.meta.url));
export const DEFAULT_DEPLOYMENT_PATH = resolve(here, "../../../deployments/testnet.json");

export function loadDeployment(path: string = DEFAULT_DEPLOYMENT_PATH): Deployment {
  // The inline comment stops Turbopack from tracing the whole repo for this file read.
  const deployment = JSON.parse(readFileSync(/* turbopackIgnore: true */ path, "utf8")) as Deployment;
  if (!deployment.arbitrumSepolia?.router) {
    throw new Error("deployments/testnet.json is missing arbitrumSepolia.router.");
  }
  if (!deployment.stellar?.settlement || !deployment.stellar?.usdcSac) {
    throw new Error("deployments/testnet.json is missing stellar.settlement or stellar.usdcSac.");
  }
  return deployment;
}
