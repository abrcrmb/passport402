/** Explorer and app link builders. */

export const links = {
  repo: "https://github.com/waypoint-works/passport402",
  demoVideo: "https://github.com/waypoint-works/passport402/blob/main/media/demo.mp4",
  securityNote: "https://github.com/waypoint-works/passport402/blob/main/docs/security.md",
  githubBlob: (path: string) => `https://github.com/waypoint-works/passport402/blob/main/${path}`,
  sourcify: (address: string) => `https://sourcify.dev/#/lookup/${address}`,
  arbTx: (hash: string) => `https://sepolia.arbiscan.io/tx/${hash}`,
  arbAddress: (address: string) => `https://sepolia.arbiscan.io/address/${address}`,
  lzScan: (hash: string) => `https://testnet.layerzeroscan.com/tx/${hash}`,
  stellarContract: (id: string) => `https://stellar.expert/explorer/testnet/contract/${id}`,
  stellarTx: (hash: string) => `https://stellar.expert/explorer/testnet/tx/${hash}`,
  stellarAccount: (id: string) => `https://stellar.expert/explorer/testnet/account/${id}`,
  receiptApi: (invoiceId: string) => `/api/passport/receipt/${invoiceId}`,
  receiptPage: (invoiceId: string) => `/receipt/${invoiceId}`,
};
