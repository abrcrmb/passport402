import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  buildStellarInvocation,
  redactStellarEnvSecrets,
  STELLAR_ACCOUNT_ENV,
  STELLAR_SIGN_WITH_KEY_ENV,
} from "../lib/stellar-cli.ts";

const SECRET_1 = `S${"A".repeat(55)}`;
const SECRET_2 = `S${"B".repeat(55)}`;
const PUBLIC_KEY = `G${"C".repeat(55)}`;

describe("Stellar CLI secret handling", () => {
  it("passes Stellar keys only through environment variables", () => {
    const invocation = buildStellarInvocation({
      args: ["contract", "invoke", "--id", "C123"],
      sourceAccount: SECRET_1,
      signWithKey: SECRET_2,
      baseEnv: {
        PATH: "/bin",
        [STELLAR_ACCOUNT_ENV]: "old-account",
        [STELLAR_SIGN_WITH_KEY_ENV]: "old-signer",
      },
    });
    expect(invocation.args).toEqual(["contract", "invoke", "--id", "C123"]);
    expect(invocation.args.join(" ")).not.toContain(SECRET_1);
    expect(invocation.args.join(" ")).not.toContain(SECRET_2);
    expect(invocation.env[STELLAR_ACCOUNT_ENV]).toBe(SECRET_1);
    expect(invocation.env[STELLAR_SIGN_WITH_KEY_ENV]).toBe(SECRET_2);
    expect(invocation.env.PATH).toBe("/bin");
  });

  it("clears inherited Stellar keys when no signer is requested", () => {
    const invocation = buildStellarInvocation({
      args: ["contract", "invoke", "--id", "C123"],
      sourceAccount: PUBLIC_KEY,
      baseEnv: {
        [STELLAR_ACCOUNT_ENV]: SECRET_1,
        [STELLAR_SIGN_WITH_KEY_ENV]: SECRET_2,
      },
    });
    expect(invocation.env[STELLAR_ACCOUNT_ENV]).toBe(PUBLIC_KEY);
    expect(invocation.env[STELLAR_SIGN_WITH_KEY_ENV]).toBeUndefined();
  });

  it("rejects Stellar key flags in process arguments", () => {
    for (const flag of ["--source-account", "--source", "--sign-with-key"]) {
      expect(() =>
        buildStellarInvocation({
          args: ["contract", "invoke", flag, SECRET_1],
          sourceAccount: SECRET_1,
        }),
      ).toThrow(/process argument/);
      expect(() =>
        buildStellarInvocation({
          args: ["contract", "invoke", `${flag}=${SECRET_1}`],
          sourceAccount: SECRET_1,
        }),
      ).toThrow(/process argument/);
    }
  });

  it("redacts Stellar secret keys from CLI output but keeps public keys", () => {
    const env = {
      [STELLAR_ACCOUNT_ENV]: SECRET_1,
      [STELLAR_SIGN_WITH_KEY_ENV]: SECRET_2,
    };
    const redacted = redactStellarEnvSecrets(
      `out ${SECRET_1} ${SECRET_2} ${PUBLIC_KEY}`,
      env,
    );
    expect(redacted).not.toContain(SECRET_1);
    expect(redacted).not.toContain(SECRET_2);
    expect(redacted).toContain("<redacted>");
    expect(redacted).toContain(PUBLIC_KEY);
  });

  it("keeps Stellar key flags out of the retry-lz and Stellar CLI scripts", () => {
    const scripts = [
      "retry-lz.ts",
      "set-peers.ts",
      "deploy-stellar.ts",
      "fund.ts",
      "gate-pay.ts",
    ];
    for (const file of scripts) {
      const source = readFileSync(fileURLToPath(new URL(`../${file}`, import.meta.url)), "utf8");
      expect(source, file).not.toMatch(/--(?:source-account|source|sign-with-key)\b/);
    }
  });
});
