/** Deployment addresses bundled at build time from deployments/testnet.json. */
import raw from "../../../deployments/testnet.json";
import type { Deployment } from "@passport402/sdk";

export const deployment = raw as unknown as Deployment;
