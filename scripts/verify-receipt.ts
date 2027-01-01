import { readFile } from "node:fs/promises";
import { verifyReceiptSignature } from "@passport402/sdk/receipt";

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const file = args.find((arg) => !arg.startsWith("--"));
  if (!file) {
    console.error("Usage: npm run receipt:verify -- <receipt.json> [--public-key <base64url>] [--key-id <id>]");
    process.exit(2);
  }
  const argValue = (name: string): string | undefined => {
    const index = args.indexOf(name);
    return index >= 0 ? args[index + 1] : undefined;
  };
  const receipt = JSON.parse(await readFile(file, "utf8")) as Record<string, unknown>;
  const result = verifyReceiptSignature(receipt, {
    publicKey: argValue("--public-key"),
    keyId: argValue("--key-id"),
  });
  console.log(JSON.stringify(result));
  process.exit(result.valid ? 0 : 1);
}

void main();
