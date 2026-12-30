/**
 * AWS KMS signer adapters for the testnet hot wallets.
 *
 * Server-only: this module creates an AWS KMS client lazily and never logs
 * key material or signatures. The KMS key id is configuration, not a secret.
 *
 * EVM keys use ECC_SECG_P256K1 with ECDSA_SHA_256 over a digest. Stellar keys
 * use ECC_NIST_EDWARDS25519 with ED25519_SHA_512 over the raw 32-byte
 * transaction hash (pure Ed25519, not Ed25519ph).
 */
import {
  GetPublicKeyCommand,
  KMSClient,
  SignCommand,
  type GetPublicKeyCommandOutput,
  type SignCommandOutput,
} from "@aws-sdk/client-kms";
import type { Transaction } from "@stellar/stellar-sdk";
import {
  getAddress,
  hashMessage,
  hashTypedData,
  keccak256,
  recoverAddress,
  serializeSignature,
  serializeTransaction,
  toBytes,
  toHex,
  type Hex,
  type LocalAccount,
  type Signature,
  type TypedData,
  type TypedDataDefinition,
} from "viem";
import { publicKeyToAddress, toAccount } from "viem/accounts";

export interface KmsClientLike {
  send(command: GetPublicKeyCommand | SignCommand): Promise<unknown>;
}

export interface KmsSignerOptions {
  /** Key id or key ARN of an asymmetric SIGN_VERIFY KMS key. */
  keyId: string;
  /** Optional AWS region. Defaults to AWS_REGION, then AWS_DEFAULT_REGION. */
  region?: string;
  /** Injection point for tests. A real client is created only when omitted. */
  client?: KmsClientLike;
}

export interface KmsEvmAccount extends LocalAccount<"aws-kms"> {
  source: "aws-kms";
}

export interface StellarTransactionSigner {
  readonly publicKey: string;
  readonly source: string;
  signTransaction(transaction: Transaction): Promise<void>;
}

export interface KmsStellarSigner extends StellarTransactionSigner {
  readonly source: "aws-kms";
}

export const KMS_EVM_KEY_SPEC = "ECC_SECG_P256K1";
export const KMS_EVM_SIGNING_ALGORITHM = "ECDSA_SHA_256";
export const KMS_STELLAR_KEY_SPEC = "ECC_NIST_EDWARDS25519";
export const KMS_STELLAR_SIGNING_ALGORITHM = "ED25519_SHA_512";

/** Order of the secp256k1 curve. */
const SECP256K1_N = 0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141n;
const SECP256K1_HALF_N = SECP256K1_N >> 1n;

interface DerElement {
  tag: number;
  value: Uint8Array;
  next: number;
}

function readDerElement(bytes: Uint8Array, offset: number): DerElement {
  if (offset + 2 > bytes.length) throw new Error("Truncated DER element.");
  const tag = bytes[offset] as number;
  const lengthByte = bytes[offset + 1] as number;
  let length: number;
  let headerLength: number;
  if (lengthByte < 0x80) {
    length = lengthByte;
    headerLength = 2;
  } else {
    const lengthBytes = lengthByte & 0x7f;
    if (lengthBytes === 0 || lengthBytes > 4) throw new Error("Unsupported DER length.");
    if (offset + 2 + lengthBytes > bytes.length) throw new Error("Truncated DER length.");
    length = 0;
    for (let i = 0; i < lengthBytes; i++) {
      length = (length << 8) | (bytes[offset + 2 + i] as number);
    }
    if (length > 0x7fffffff) throw new Error("DER length is too large.");
    headerLength = 2 + lengthBytes;
  }
  const start = offset + headerLength;
  const end = start + length;
  if (end > bytes.length) throw new Error("Truncated DER value.");
  return { tag, value: bytes.slice(start, end), next: end };
}

/** Parse a base64/bytes DER SPKI public key into its raw key bytes. */
function parseSpkiPublicKey(der: Uint8Array): Uint8Array {
  const outer = readDerElement(der, 0);
  if (outer.tag !== 0x30 || outer.next !== der.length) {
    throw new Error("KMS public key is not a DER SubjectPublicKeyInfo structure.");
  }
  const algorithm = readDerElement(outer.value, 0);
  if (algorithm.tag !== 0x30) throw new Error("KMS public key is missing its algorithm identifier.");
  const bitString = readDerElement(outer.value, algorithm.next);
  if (bitString.tag !== 0x03 || bitString.next !== outer.value.length) {
    throw new Error("KMS public key is missing its subjectPublicKey bit string.");
  }
  if (bitString.value.length < 2 || bitString.value[0] !== 0) {
    throw new Error("KMS public key bit string is malformed.");
  }
  return bitString.value.slice(1);
}

function bytesToBigInt(bytes: Uint8Array): bigint {
  let value = 0n;
  for (const byte of bytes) value = (value << 8n) | BigInt(byte);
  return value;
}

/** Parse an ANSI X9.62 DER ECDSA signature into r and s. */
function parseDerEcdsaSignature(der: Uint8Array): { r: bigint; s: bigint } {
  const sequence = readDerElement(der, 0);
  if (sequence.tag !== 0x30 || sequence.next !== der.length) {
    throw new Error("KMS signature is not a DER ECDSA sequence.");
  }
  const rElement = readDerElement(sequence.value, 0);
  const sElement = readDerElement(sequence.value, rElement.next);
  if (rElement.tag !== 0x02 || sElement.tag !== 0x02 || sElement.next !== sequence.value.length) {
    throw new Error("KMS signature is not a DER ECDSA signature.");
  }
  if (rElement.value.length === 0 || sElement.value.length === 0) {
    throw new Error("KMS signature has an empty component.");
  }
  if ((rElement.value[0] as number) & 0x80 || (sElement.value[0] as number) & 0x80) {
    throw new Error("KMS signature component is negative.");
  }
  return { r: bytesToBigInt(rElement.value), s: bytesToBigInt(sElement.value) };
}

function requireKmsKeyId(keyId: string): string {
  const trimmed = keyId.trim();
  if (!trimmed) throw new Error("AWS KMS key id is required.");
  return trimmed;
}

function resolveClient(options: KmsSignerOptions): KmsClientLike {
  if (options.client) return options.client;
  const region = [options.region, process.env.AWS_REGION, process.env.AWS_DEFAULT_REGION]
    .map((value) => value?.trim())
    .find((value): value is string => Boolean(value));
  if (!region) {
    throw new Error("AWS region is not configured. Set AWS_REGION or AWS_DEFAULT_REGION, or pass region.");
  }
  // Construct only when a KMS signer is actually requested.
  return new KMSClient({ region }) as unknown as KmsClientLike;
}

function checkKeyMetadata(
  response: GetPublicKeyCommandOutput,
  expectedKeySpec: string,
  expectedAlgorithm: string,
): void {
  if (response.KeyUsage !== undefined && response.KeyUsage !== "SIGN_VERIFY") {
    throw new Error(`AWS KMS key usage must be SIGN_VERIFY, got ${response.KeyUsage}.`);
  }
  if (response.KeySpec !== undefined && response.KeySpec !== expectedKeySpec) {
    throw new Error(`AWS KMS key spec must be ${expectedKeySpec}, got ${response.KeySpec}.`);
  }
  if (
    response.SigningAlgorithms !== undefined &&
    !response.SigningAlgorithms.some((algorithm) => algorithm === expectedAlgorithm)
  ) {
    throw new Error(`AWS KMS key does not support ${expectedAlgorithm}.`);
  }
}

function requireBytes(value: Uint8Array | undefined, label: string): Uint8Array {
  if (!value || !(value instanceof Uint8Array) || value.length === 0) {
    throw new Error(`${label} returned no data.`);
  }
  return Uint8Array.from(value);
}

async function getPublicKey(
  client: KmsClientLike,
  keyId: string,
  expectedKeySpec: string,
  expectedAlgorithm: string,
): Promise<Uint8Array> {
  const response = (await client.send(
    new GetPublicKeyCommand({ KeyId: keyId }),
  )) as GetPublicKeyCommandOutput;
  checkKeyMetadata(response, expectedKeySpec, expectedAlgorithm);
  return parseSpkiPublicKey(requireBytes(response.PublicKey, "AWS KMS GetPublicKey"));
}

/**
 * Create a viem local account backed by an AWS KMS secp256k1 key.
 * The private key never leaves KMS.
 */
export async function createKmsEvmAccount(options: KmsSignerOptions): Promise<KmsEvmAccount> {
  const keyId = requireKmsKeyId(options.keyId);
  const client = resolveClient(options);
  const publicKeyBytes = await getPublicKey(
    client,
    keyId,
    KMS_EVM_KEY_SPEC,
    KMS_EVM_SIGNING_ALGORITHM,
  );
  if (publicKeyBytes.length !== 65 || publicKeyBytes[0] !== 0x04) {
    throw new Error("AWS KMS public key is not an uncompressed secp256k1 point.");
  }
  const publicKey = toHex(publicKeyBytes);
  const address = getAddress(publicKeyToAddress(publicKey));

  const signDigest = async (digest: Hex): Promise<Signature & { v: bigint }> => {
    const digestBytes = toBytes(digest);
    if (digestBytes.length !== 32) throw new Error("EVM signing digest must be 32 bytes.");
    const response = (await client.send(
      new SignCommand({
        KeyId: keyId,
        Message: digestBytes,
        MessageType: "DIGEST",
        SigningAlgorithm: KMS_EVM_SIGNING_ALGORITHM,
      }),
    )) as SignCommandOutput;
    const signatureBytes = requireBytes(response.Signature, "AWS KMS Sign");
    const { r, s } = parseDerEcdsaSignature(signatureBytes);
    if (r <= 0n || r >= SECP256K1_N || s <= 0n || s >= SECP256K1_N) {
      throw new Error("AWS KMS signature components are out of range.");
    }
    const normalizedS = s > SECP256K1_HALF_N ? SECP256K1_N - s : s;
    const rHex = toHex(r, { size: 32 });
    const sHex = toHex(normalizedS, { size: 32 });
    for (const yParity of [0, 1] as const) {
      const candidate = {
        r: rHex,
        s: sHex,
        v: yParity === 0 ? 27n : 28n,
        yParity,
      } as const;
      try {
        const recovered = await recoverAddress({ hash: digest, signature: candidate });
        if (recovered.toLowerCase() === address.toLowerCase()) return candidate;
      } catch {
        // Try the other parity.
      }
    }
    throw new Error("AWS KMS signature does not recover the configured Ethereum address.");
  };

  const signDigestHex = async (digest: Hex): Promise<Hex> =>
    serializeSignature({ ...(await signDigest(digest)), to: "hex" });

  const account = toAccount({
    address,
    async sign({ hash }) {
      return signDigestHex(hash);
    },
    async signMessage({ message }) {
      return signDigestHex(hashMessage(message));
    },
    async signTransaction(transaction, { serializer } = {}) {
      const serialize = serializer ?? serializeTransaction;
      const unsigned = {
        ...transaction,
        r: undefined,
        s: undefined,
        v: undefined,
        yParity: undefined,
      } as typeof transaction;
      const signable =
        transaction.type === "eip4844" ||
        typeof transaction.blobs !== "undefined" ||
        typeof transaction.sidecars !== "undefined"
          ? ({ ...unsigned, sidecars: false } as typeof transaction)
          : unsigned;
      const hash = keccak256(await serialize(signable));
      const signature = await signDigest(hash);
      return (await serialize(transaction, signature)) as Hex;
    },
    async signTypedData(typedData) {
      return signDigestHex(
        hashTypedData(typedData as TypedDataDefinition<TypedData, keyof TypedData>),
      );
    },
  });

  return {
    ...account,
    publicKey,
    source: "aws-kms",
  } as KmsEvmAccount;
}

/**
 * Create a Stellar signer backed by an AWS KMS Ed25519 key. KMS signs the
 * 32-byte Stellar transaction hash with pure Ed25519.
 */
export async function createKmsStellarSigner(
  options: KmsSignerOptions,
): Promise<KmsStellarSigner> {
  const keyId = requireKmsKeyId(options.keyId);
  const client = resolveClient(options);
  const publicKeyBytes = await getPublicKey(
    client,
    keyId,
    KMS_STELLAR_KEY_SPEC,
    KMS_STELLAR_SIGNING_ALGORITHM,
  );
  if (publicKeyBytes.length !== 32) {
    throw new Error("AWS KMS public key is not a 32-byte Ed25519 public key.");
  }
  const { StrKey } = await import("@stellar/stellar-sdk");
  const publicKey = StrKey.encodeEd25519PublicKey(publicKeyBytes);

  return {
    publicKey,
    source: "aws-kms",
    async signTransaction(transaction: Transaction): Promise<void> {
      const hash = transaction.hash();
      if (!(hash instanceof Uint8Array) || hash.length !== 32) {
        throw new Error("Stellar transaction hash must be 32 bytes.");
      }
      const response = (await client.send(
        new SignCommand({
          KeyId: keyId,
          Message: Uint8Array.from(hash),
          MessageType: "RAW",
          SigningAlgorithm: KMS_STELLAR_SIGNING_ALGORITHM,
        }),
      )) as SignCommandOutput;
      const signature = requireBytes(response.Signature, "AWS KMS Sign");
      if (signature.length !== 64) {
        throw new Error("AWS KMS returned an invalid Ed25519 signature length.");
      }
      // addSignature verifies the signature against this public key and tx hash.
      transaction.addSignature(publicKey, Buffer.from(signature).toString("base64"));
    },
  };
}
