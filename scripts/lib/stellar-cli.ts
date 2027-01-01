/**
 * Build Stellar CLI invocations without putting key material in process
 * arguments. The CLI reads both values from environment variables:
 *   STELLAR_ACCOUNT for --source-account
 *   STELLAR_SIGN_WITH_KEY for --sign-with-key
 */
export const STELLAR_ACCOUNT_ENV = "STELLAR_ACCOUNT";
export const STELLAR_SIGN_WITH_KEY_ENV = "STELLAR_SIGN_WITH_KEY";

const FORBIDDEN_KEY_FLAGS = new Set(["--source-account", "--source", "--sign-with-key"]);

export interface StellarInvocation {
  args: string[];
  env: NodeJS.ProcessEnv;
}

export function buildStellarInvocation(input: {
  args: string[];
  sourceAccount?: string;
  signWithKey?: string | null;
  baseEnv?: NodeJS.ProcessEnv;
}): StellarInvocation {
  for (const arg of input.args) {
    const flag = arg.split("=", 1)[0] ?? arg;
    if (FORBIDDEN_KEY_FLAGS.has(flag)) {
      throw new Error(`Do not pass Stellar key flag ${flag} as a process argument. Use the environment instead.`);
    }
  }
  const env: NodeJS.ProcessEnv = { ...(input.baseEnv ?? process.env) };
  delete env[STELLAR_ACCOUNT_ENV];
  delete env[STELLAR_SIGN_WITH_KEY_ENV];
  if (input.sourceAccount) env[STELLAR_ACCOUNT_ENV] = input.sourceAccount;
  if (input.signWithKey) env[STELLAR_SIGN_WITH_KEY_ENV] = input.signWithKey;
  return { args: [...input.args], env };
}

function isStellarSecret(value: string | undefined): value is string {
  return typeof value === "string" && /^S[A-Z2-7]{55}$/.test(value);
}

export function redactSecretValues(
  text: string,
  secrets: Array<string | null | undefined>,
): string {
  let out = text;
  for (const secret of secrets) {
    if (typeof secret === "string" && secret.length > 0) {
      out = out.split(secret).join("<redacted>");
    }
  }
  return out;
}

/** Redact only Stellar secret keys (S...) from text, keeping public addresses readable. */
export function redactStellarEnvSecrets(text: string, env: NodeJS.ProcessEnv): string {
  return redactSecretValues(
    text,
    [env[STELLAR_ACCOUNT_ENV], env[STELLAR_SIGN_WITH_KEY_ENV]].filter(isStellarSecret),
  );
}
