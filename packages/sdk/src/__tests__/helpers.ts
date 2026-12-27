import { createPaymentRequired, encodePaymentRequired } from "../challenge.ts";
import type { Deployment, Payment } from "../types.ts";

export const ROUTER = "0xe2c21c28542aef3709c57f18d4286b492a42b0ad";
export const USDC = "0x75faf114eafb1BDbe2F0316DF893fd58CE46AA4d";
export const SELLER = "GD6VVZJ2KFQEAI742LSWMKBJCICBE2S4KJDJOHHDQUX2N5BBNQ2SJJ26";
export const SETTLEMENT = "CBYEBMJ7JN42OLTMZR5D2A52WM6X53U7ETTPN5HHD25YEQ6SBVG6UVE4";
export const USDC_SAC = "CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA";
export const INVOICE_ID = "0x00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff";
export const PAYER = "0x1234567890abcdef1234567890abcdef12345678";

export const testDeployment: Deployment = {
  network: "testnet",
  arbitrumSepolia: {
    chainId: 421614,
    eid: 40231,
    endpointV2: "0x6edce65403992e310a62460808c4b910d972f10f",
    usdc: USDC,
    router: ROUTER,
    optionsHex: "0x000301001101000000000000000000000000001e8480",
  },
  stellar: {
    rpcUrl: "https://soroban-testnet.stellar.org",
    networkPassphrase: "Test SDF Network ; September 2015",
    eid: 40600,
    endpointV2: "CALTBA5S6GRJEHAXFP45LGGLKWWAF7HTZCPNUBUJF2HWWRRLQNV35AIV",
    usdcSac: USDC_SAC,
    usdcIssuer: "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5",
    settlement: SETTLEMENT,
    settlementPeerBytes32: "0x7040b13f4b79a72e6ccc7a3d03bab33d7eee9f24e6f6f4e71ebb8243d20d4dea",
    seller: SELLER,
    evmRouterPeerBytes32: `0x000000000000000000000000${ROUTER.slice(2)}`,
  },
  demo: { price6: "250000", price7: "2500000", vaultTarget7: "100000000" },
};

export function challengeFor(
  invoiceId: string,
  resourceUrl = "http://localhost/api/premium/asset-report",
  options: { x402Stellar?: boolean } = {},
): { header: string; json: ReturnType<typeof createPaymentRequired> } {
  const json = createPaymentRequired({
    invoiceId: invoiceId as `0x${string}`,
    amount6: "250000",
    amount7: "2500000",
    asset: USDC,
    payTo: ROUTER,
    stellarSeller: SELLER,
    stellarSettlement: SETTLEMENT,
    stellarAsset: USDC_SAC,
    resourceUrl,
    description: "Stellar asset report",
    mimeType: "application/json",
    x402Stellar: options.x402Stellar,
  });
  return { header: encodePaymentRequired(json), json };
}

export function paymentFor(invoiceId: string, overrides: Partial<Payment> = {}): Payment {
  return {
    invoiceId,
    seller: SELLER,
    amount7: 2_500_000n,
    payer: PAYER,
    settledAt: 1_800_000_000,
    ...overrides,
  };
}

export function jsonResponse(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", ...headers },
  });
}
