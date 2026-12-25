/** Server-only: read a Stellar account's native XLM balance from Horizon. */
const HORIZON_DEFAULT = "https://horizon-testnet.stellar.org";

export function xlmToStroops(text: string): bigint {
  const match = /^(\d+)(?:\.(\d{1,7}))?$/.exec(text.trim());
  if (!match) throw new Error("Horizon returned an invalid XLM balance.");
  const frac = (match[2] ?? "").padEnd(7, "0");
  return BigInt(match[1] ?? "0") * 10_000_000n + BigInt(frac);
}

export function horizonUrl(): string {
  return (process.env.HORIZON_URL || HORIZON_DEFAULT).replace(/\/+$/, "");
}

export async function readXlmBalance(address: string): Promise<bigint> {
  const response = await fetch(`${horizonUrl()}/accounts/${address}`, {
    headers: { accept: "application/json" },
    cache: "no-store",
    signal: AbortSignal.timeout(8_000),
  });
  if (!response.ok) throw new Error(`Horizon account request failed (HTTP ${response.status}).`);
  const payload = (await response.json().catch(() => ({}))) as {
    balances?: { asset_type?: string; balance?: string }[];
  };
  const native = payload.balances?.find((balance) => balance.asset_type === "native");
  return xlmToStroops(native?.balance ?? "0");
}
