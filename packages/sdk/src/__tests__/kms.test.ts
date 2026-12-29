import { afterEach, describe, expect, it, vi } from "vitest";
import { GetPublicKeyCommand, SignCommand } from "@aws-sdk/client-kms";
import { Account, Keypair, Networks, Operation, TransactionBuilder } from "@stellar/stellar-sdk";
import { secp256k1 } from "@noble/curves/secp256k1";
import {
  getAddress,
  hashMessage,
  hashTypedData,
  keccak256,
  recoverAddress,
  recoverMessageAddress,
  recoverTransactionAddress,
  recoverTypedDataAddress,
  toBytes,
  toHex,
  type Hex,
  type TransactionSerialized,
} from "viem";
import { publicKeyToAddress } from "viem/accounts";
import {
  KMS_EVM_KEY_SPEC,
  KMS_EVM_SIGNING_ALGORITHM,
  KMS_STELLAR_KEY_SPEC,
  KMS_STELLAR_SIGNING_ALGORITHM,
  createKmsEvmAccount,
  createKmsStellarSigner,
  type KmsClientLike,
} from "../kms.ts";

const SECP256K1_N = 0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141n;
const SECP256K1_HALF_N = SECP256K1_N >> 1n;
const EVM_KEY_ID = "arn:aws:kms:us-east-1:111122223333:key/evm-test";
const STELLAR_KEY_ID = "arn:aws:kms:us-east-1:111122223333:key/stellar-test";
const EVM_SPKI_PREFIX = "3056301006072a8648ce3d020106052b8104000a034200";
const ED25519_SPKI_PREFIX = "302a300506032b6570032100";

function makeEvmKms() {
  const privateKeyHex = `0x${"11".repeat(32)}` as Hex;
  const privateKey = toBytes(privateKeyHex);
  const publicKey = secp256k1.getPublicKey(privateKey, false);
  const publicKeyHex = toHex(publicKey);
  const address = getAddress(publicKeyToAddress(publicKeyHex));
  const spki = Buffer.concat([Buffer.from(EVM_SPKI_PREFIX, "hex"), Buffer.from(publicKey)]);
  const calls: (GetPublicKeyCommand | SignCommand)[] = [];

  const client: KmsClientLike = {
    async send(command) {
      calls.push(command);
      if (command instanceof GetPublicKeyCommand) {
        return {
          KeyId: command.input.KeyId,
          PublicKey: spki,
          KeySpec: KMS_EVM_KEY_SPEC,
          KeyUsage: "SIGN_VERIFY",
          SigningAlgorithms: [KMS_EVM_SIGNING_ALGORITHM],
        };
      }
      if (command instanceof SignCommand) {
        if (command.input.SigningAlgorithm !== KMS_EVM_SIGNING_ALGORITHM) {
          throw new Error("unexpected signing algorithm");
        }
        if (command.input.MessageType !== "DIGEST") {
          throw new Error("EVM KMS signing must use DIGEST");
        }
        const digest = command.input.Message;
        if (!digest || digest.length !== 32) throw new Error("bad digest");
        const signature = secp256k1.sign(digest, privateKey, { lowS: true });
        // Return a high-S DER signature to prove the adapter normalizes it.
        const highS = new secp256k1.Signature(signature.r, SECP256K1_N - signature.s);
        return {
          KeyId: command.input.KeyId,
          Signature: Buffer.from(highS.toDERHex(), "hex"),
          SigningAlgorithm: command.input.SigningAlgorithm,
        };
      }
      throw new Error("unexpected KMS command");
    },
  };

  return { client, calls, address, publicKeyHex };
}

function makeStellarKms() {
  const keypair = Keypair.fromRawEd25519Seed(Buffer.alloc(32, 7));
  const spki = Buffer.concat([
    Buffer.from(ED25519_SPKI_PREFIX, "hex"),
    Buffer.from(keypair.rawPublicKey()),
  ]);
  const calls: (GetPublicKeyCommand | SignCommand)[] = [];

  const client: KmsClientLike = {
    async send(command) {
      calls.push(command);
      if (command instanceof GetPublicKeyCommand) {
        return {
          KeyId: command.input.KeyId,
          PublicKey: spki,
          KeySpec: KMS_STELLAR_KEY_SPEC,
          KeyUsage: "SIGN_VERIFY",
          SigningAlgorithms: [KMS_STELLAR_SIGNING_ALGORITHM],
        };
      }
      if (command instanceof SignCommand) {
        if (command.input.SigningAlgorithm !== KMS_STELLAR_SIGNING_ALGORITHM) {
          throw new Error("unexpected signing algorithm");
        }
        if (command.input.MessageType !== "RAW") {
          throw new Error("Stellar KMS signing must use RAW");
        }
        const message = command.input.Message;
        if (!message) throw new Error("missing message");
        return {
          KeyId: command.input.KeyId,
          Signature: Buffer.from(keypair.sign(Buffer.from(message))),
          SigningAlgorithm: command.input.SigningAlgorithm,
        };
      }
      throw new Error("unexpected KMS command");
    },
  };

  return { client, calls, keypair };
}

function stellarTransaction(): ReturnType<TransactionBuilder["build"]> {
  const keypair = Keypair.fromRawEd25519Seed(Buffer.alloc(32, 8));
  const account = new Account(keypair.publicKey(), "1");
  return new TransactionBuilder(account, { fee: "100", networkPassphrase: Networks.TESTNET })
    .addOperation(Operation.bumpSequence({ bumpTo: "2" }))
    .setTimeout(30)
    .build();
}

describe("AWS KMS signer adapters (mock client only)", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("derives the EVM address from GetPublicKey SPKI and signs messages with low-S", async () => {
    const kms = makeEvmKms();
    const account = await createKmsEvmAccount({ keyId: EVM_KEY_ID, client: kms.client });

    expect(account.address).toBe(kms.address);
    expect(account.publicKey).toBe(kms.publicKeyHex);
    expect(account.source).toBe("aws-kms");
    expect(account.type).toBe("local");
    expect(kms.calls[0]).toBeInstanceOf(GetPublicKeyCommand);
    expect((kms.calls[0] as GetPublicKeyCommand).input.KeyId).toBe(EVM_KEY_ID);

    const message = "hello from the KMS test";
    const signature = await account.signMessage({ message });
    const recovered = await recoverMessageAddress({ message, signature });
    expect(recovered).toBe(account.address);

    const parsed = signature.slice(2);
    const s = BigInt(`0x${parsed.slice(64, 128)}`);
    expect(s).toBeGreaterThan(0n);
    expect(s <= SECP256K1_HALF_N).toBe(true);

    const signCall = kms.calls[1] as SignCommand;
    expect(signCall).toBeInstanceOf(SignCommand);
    expect(signCall.input.KeyId).toBe(EVM_KEY_ID);
    expect(signCall.input.MessageType).toBe("DIGEST");
    expect(signCall.input.SigningAlgorithm).toBe("ECDSA_SHA_256");
    expect(toHex(signCall.input.Message as Uint8Array)).toBe(hashMessage(message));
  });

  it("signs raw hashes, typed data, and EIP-1559 transactions for the EVM address", async () => {
    const kms = makeEvmKms();
    const account = await createKmsEvmAccount({ keyId: EVM_KEY_ID, client: kms.client });

    const hash = keccak256(toBytes("0x1234"));
    expect(account.sign).toBeDefined();
    const hashSignature = await account.sign!({ hash });
    expect(await recoverAddress({ hash, signature: hashSignature })).toBe(account.address);

    const typedData = {
      domain: {
        name: "Passport402",
        version: "1",
        chainId: 421614,
        verifyingContract: "0x0000000000000000000000000000000000004020",
      },
      types: {
        Report: [{ name: "contents", type: "string" }],
      },
      primaryType: "Report",
      message: { contents: "kms test" },
    } as const;
    const typedSignature = await account.signTypedData(typedData);
    expect(await recoverTypedDataAddress({ ...typedData, signature: typedSignature })).toBe(account.address);

    const transaction = {
      type: "eip1559",
      chainId: 421614,
      nonce: 0,
      maxFeePerGas: 2n,
      maxPriorityFeePerGas: 1n,
      gas: 21000n,
      to: getAddress("0x000000000000000000000000000000000000dEaD"),
      value: 1n,
    } as const;
    const serialized = await account.signTransaction(transaction);
    expect(
      await recoverTransactionAddress({
        serializedTransaction: serialized as TransactionSerialized,
      }),
    ).toBe(account.address);

    const signCalls = kms.calls.filter((call): call is SignCommand => call instanceof SignCommand);
    expect(signCalls).toHaveLength(3);
    expect(toHex(signCalls[1].input.Message as Uint8Array)).toBe(hashTypedData(typedData));
    for (const call of signCalls) {
      expect(call.input.KeyId).toBe(EVM_KEY_ID);
      expect(call.input.MessageType).toBe("DIGEST");
      expect(call.input.SigningAlgorithm).toBe("ECDSA_SHA_256");
    }
  });

  it("rejects a KMS key with the wrong key spec before signing", async () => {
    const calls: (GetPublicKeyCommand | SignCommand)[] = [];
    const wrongSpecClient: KmsClientLike = {
      async send(command) {
        calls.push(command);
        return {
          KeyId: EVM_KEY_ID,
          PublicKey: Buffer.concat([
            Buffer.from(EVM_SPKI_PREFIX, "hex"),
            Buffer.from(secp256k1.getPublicKey(toBytes(`0x${"11".repeat(32)}`), false)),
          ]),
          KeySpec: "RSA_2048",
          KeyUsage: "SIGN_VERIFY",
          SigningAlgorithms: ["RSASSA_PSS_SHA_256"],
        };
      },
    };
    await expect(createKmsEvmAccount({ keyId: EVM_KEY_ID, client: wrongSpecClient })).rejects.toThrow(
      /key spec/i,
    );
    expect(calls.filter((call) => call instanceof SignCommand)).toHaveLength(0);
  });

  it("derives the Stellar public key and adds a KMS Ed25519 signature to a transaction", async () => {
    const kms = makeStellarKms();
    const signer = await createKmsStellarSigner({ keyId: STELLAR_KEY_ID, client: kms.client });

    expect(signer.publicKey).toBe(kms.keypair.publicKey());
    expect(signer.source).toBe("aws-kms");
    expect(kms.calls[0]).toBeInstanceOf(GetPublicKeyCommand);
    expect((kms.calls[0] as GetPublicKeyCommand).input.KeyId).toBe(STELLAR_KEY_ID);

    const tx = stellarTransaction();
    const hashBefore = Uint8Array.from(tx.hash());
    await signer.signTransaction(tx);

    const signCall = kms.calls[1] as SignCommand;
    expect(signCall).toBeInstanceOf(SignCommand);
    expect(signCall.input.KeyId).toBe(STELLAR_KEY_ID);
    expect(signCall.input.MessageType).toBe("RAW");
    expect(signCall.input.SigningAlgorithm).toBe("ED25519_SHA_512");
    expect(toHex(signCall.input.Message as Uint8Array)).toBe(toHex(hashBefore));

    expect(tx.signatures).toHaveLength(1);
    const added = tx.signatures[0]?.signature;
    expect(added).toBeTruthy();
    expect(kms.keypair.verify(hashBefore, added as unknown as Uint8Array)).toBe(true);
  });

  it("rejects a wrong-spec Stellar key and a KMS signature that does not verify", async () => {
    const kms = makeStellarKms();
    const wrongSpecClient: KmsClientLike = {
      async send() {
        return {
          PublicKey: Buffer.concat([
            Buffer.from(ED25519_SPKI_PREFIX, "hex"),
            Buffer.from(kms.keypair.rawPublicKey()),
          ]),
          KeySpec: "ECC_NIST_P256",
          KeyUsage: "SIGN_VERIFY",
        };
      },
    };
    await expect(
      createKmsStellarSigner({ keyId: STELLAR_KEY_ID, client: wrongSpecClient }),
    ).rejects.toThrow(/key spec/i);

    const other = Keypair.fromRawEd25519Seed(Buffer.alloc(32, 9));
    const badSignatureClient: KmsClientLike = {
      async send(command) {
        if (command instanceof GetPublicKeyCommand) {
          return {
            PublicKey: Buffer.concat([
              Buffer.from(ED25519_SPKI_PREFIX, "hex"),
              Buffer.from(kms.keypair.rawPublicKey()),
            ]),
            KeySpec: KMS_STELLAR_KEY_SPEC,
            KeyUsage: "SIGN_VERIFY",
            SigningAlgorithms: [KMS_STELLAR_SIGNING_ALGORITHM],
          };
        }
        return {
          Signature: Buffer.from(other.sign(Buffer.alloc(32, 1))),
          SigningAlgorithm: KMS_STELLAR_SIGNING_ALGORITHM,
        };
      },
    };
    const badSigner = await createKmsStellarSigner({
      keyId: STELLAR_KEY_ID,
      client: badSignatureClient,
    });
    const tx = stellarTransaction();
    await expect(badSigner.signTransaction(tx)).rejects.toThrow(/invalid signature/i);
    expect(tx.signatures).toHaveLength(0);
  });

  it("does not construct a real AWS client when a test client is supplied", async () => {
    vi.stubEnv("AWS_REGION", "");
    vi.stubEnv("AWS_DEFAULT_REGION", "");
    const kms = makeEvmKms();
    const account = await createKmsEvmAccount({ keyId: EVM_KEY_ID, client: kms.client });
    expect(account.address).toBe(kms.address);

    await expect(createKmsEvmAccount({ keyId: EVM_KEY_ID })).rejects.toThrow(/region/i);
    await expect(createKmsStellarSigner({ keyId: STELLAR_KEY_ID })).rejects.toThrow(/region/i);
  });
});
