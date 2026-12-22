/** Explorer and app link builders. */

export const links = {
  arbTx: (hash: string) => `https://sepolia.arbiscan.io/tx/${hash}`,
  arbAddress: (address: string) => `https://sepolia.arbiscan.io/address/${address}`,
  lzScan: (hash: string) => `https://testnet.layerzeroscan.com/tx/${hash}`,
  stellarContract: (id: string) => `https://stellar.expert/explorer/testnet/contract/${id}`,
  stellarTx: (hash: string) => `https://stellar.expert/explorer/testnet/tx/${hash}`,
  stellarAccount: (id: string) => `https://stellar.expert/explorer/testnet/account/${id}`,
  receiptApi: (invoiceId: string) => `/api/passport/receipt/${invoiceId}`,
  receiptPage: (invoiceId: string) => `/receipt/${invoiceId}`,
};
