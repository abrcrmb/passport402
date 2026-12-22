/**
 * Fixed packed message shared by Solidity (encode), Rust (decode) and TS.
 *
 * version(1) | invoiceId(32) | seller_len(1) | seller(seller_len) |
 * amount6(8, big-endian) | payer(20). Total length = 62 + seller_len.
 */
import type { Hex } from "./types.ts";

export const MESSAGE_VERSION = 1;
export const MAX_SELLER_LEN = 64;
export const USDC_UNIT_SCALE = 10n;
const U64_MAX = (1n << 64n) - 1n;
const BASE32 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

export interface MessageInput {
  invoiceId: string;
  seller: string;
  amount6: bigint | number | string;
  payer: string;
}

export interface DecodedMessage {
  version: number;
  invoiceId: Hex;
  seller: string;
  amount6: bigint;
  payer: Hex;
}

function base32Decode(text: string): Buffer {
  let bits = 0;
  let value = 0;
  const out: number[] = [];
  for (const ch of text.toUpperCase()) {
    const index = BASE32.indexOf(ch);
    if (index < 0) throw new Error("Invalid base32 character in StrKey.");
    value = (value << 5) | index;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  if (bits > 0 && (value & ((1 << bits) - 1)) !== 0) {
    throw new Error("Invalid StrKey padding.");
  }
  return Buffer.from(out);
}

function crc16Xmodem(bytes: Uint8Array): number {
  let crc = 0;
  for (const byte of bytes) {
    crc ^= byte << 8;
    for (let i = 0; i < 8; i++) {
      crc = crc & 0x8000 ? ((crc << 1) ^ 0x1021) & 0xffff : (crc << 1) & 0xffff;
    }
  }
  return crc;
}

/** Accept only well-formed Stellar G... account or C... contract StrKeys. */
export function isValidSellerStrKey(seller: string): boolean {
  if (seller.length !== 56) return false;
  if (seller[0] !== "G" && seller[0] !== "C") return false;
  let raw: Buffer;
  try {
    raw = base32Decode(seller);
  } catch {
    return false;
  }
  if (raw.length !== 35) return false;
  const expectedVersion = seller[0] === "G" ? 0x30 : 0x10;
  if (raw[0] !== expectedVersion) return false;
  const crc = crc16Xmodem(raw.subarray(0, 33));
  return raw[33] === (crc & 0xff) && raw[34] === ((crc >> 8) & 0xff);
}

function bytesFromHex(value: string, length: number, label: string): Buffer {
  const hex = value.startsWith("0x") || value.startsWith("0X") ? value.slice(2) : value;
  if (hex.length !== length * 2 || !/^[0-9a-fA-F]+$/.test(hex)) {
    throw new Error(`${label} must be ${length} bytes of hex.`);
  }
  return Buffer.from(hex, "hex");
}

function toAmount6BigInt(amount6: bigint | number | string): bigint {
  if (typeof amount6 === "bigint") return amount6;
  if (typeof amount6 === "number") {
    if (!Number.isInteger(amount6)) throw new Error("amount6 must be an integer.");
    return BigInt(amount6);
  }
  if (!/^\d+$/.test(amount6)) throw new Error("amount6 must be a decimal integer string.");
  return BigInt(amount6);
}

export function encodeMessage(input: MessageInput): Uint8Array {
  const invoiceId = bytesFromHex(input.invoiceId, 32, "invoiceId");
  const payer = bytesFromHex(input.payer, 20, "payer");

  if (!isValidSellerStrKey(input.seller)) {
    throw new Error("seller must be a valid Stellar G... or C... StrKey.");
  }
  const seller = Buffer.from(input.seller, "utf8");
  if (seller.length < 1 || seller.length > MAX_SELLER_LEN) {
    throw new Error(`seller must be 1..${MAX_SELLER_LEN} bytes.`);
  }

  const amount6 = toAmount6BigInt(input.amount6);
  if (amount6 < 0n || amount6 > U64_MAX) {
    throw new Error("amount6 must fit in an unsigned 64-bit integer.");
  }

  const message = Buffer.alloc(62 + seller.length);
  message[0] = MESSAGE_VERSION;
  invoiceId.copy(message, 1);
  message[33] = seller.length;
  seller.copy(message, 34);
  const amountOffset = 34 + seller.length;
  message.writeBigUInt64BE(amount6, amountOffset);
  payer.copy(message, amountOffset + 8);
  return new Uint8Array(message);
}

export function encodeMessageHex(input: MessageInput): Hex {
  return `0x${Buffer.from(encodeMessage(input)).toString("hex")}`;
}

export function decodeMessage(input: Uint8Array | string): DecodedMessage {
  let bytes: Buffer;
  if (typeof input === "string") {
    const hex = input.startsWith("0x") || input.startsWith("0X") ? input.slice(2) : input;
    if (hex.length % 2 !== 0 || !/^[0-9a-fA-F]*$/.test(hex)) {
      throw new Error("Message hex is invalid.");
    }
    bytes = Buffer.from(hex, "hex");
  } else {
    bytes = Buffer.from(input);
  }

  if (bytes.length < 34) throw new Error("Message is too short.");
  const version = bytes[0];
  if (version !== MESSAGE_VERSION) {
    throw new Error(`Unsupported message version: ${String(version)}.`);
  }
  const sellerLen = bytes[33];
  if (sellerLen < 1 || sellerLen > MAX_SELLER_LEN) {
    throw new Error(`Invalid seller length: ${String(sellerLen)}.`);
  }
  if (bytes.length !== 62 + sellerLen) {
    throw new Error(`Invalid message length: ${bytes.length}, expected ${62 + sellerLen}.`);
  }

  const invoiceId = `0x${bytes.subarray(1, 33).toString("hex")}` as Hex;
  const seller = bytes.subarray(34, 34 + sellerLen).toString("utf8");
  if (!isValidSellerStrKey(seller)) {
    throw new Error("seller is not a valid Stellar G... or C... StrKey.");
  }
  const amountOffset = 34 + sellerLen;
  const amount6 = bytes.readBigUInt64BE(amountOffset);
  const payer = `0x${bytes.subarray(amountOffset + 8, amountOffset + 28).toString("hex")}` as Hex;

  return { version, invoiceId, seller, amount6, payer };
}

/** Convert 6-decimal USDC to 7-decimal Stellar USDC, with overflow check. */
export function amount6To7(amount6: bigint): bigint {
  const amount7 = amount6 * USDC_UNIT_SCALE;
  if (amount7 > (1n << 127n) - 1n) throw new Error("amount7 overflows i128.");
  return amount7;
}
