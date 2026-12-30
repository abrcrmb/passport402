extern crate std;

use crate::codec::{decode, BASE_LEN, MESSAGE_VERSION};
use crate::errors::Error;
use crate::types::{Payment, PaymentSettled};
use crate::{PassportSettlement, PassportSettlementClient, DEFAULT_MAX_INVOICE_AMOUNT7};
use endpoint_v2::Origin;
use passport_timelock::{PassportTimelock, PassportTimelockClient};
use soroban_sdk::testutils::{Address as _, Events as _, Ledger as _, MockAuth, MockAuthInvoke};
use soroban_sdk::token::{StellarAssetClient, TokenClient};
use soroban_sdk::{
    contract, contractimpl, symbol_short, vec, Address, Bytes, BytesN, Env, Event, IntoVal,
    InvokeError, Map, Symbol,
};

/// Canonical shared golden vector (Solidity, Rust and TS all use this file).
const GOLDEN_JSON: &str = include_str!("../../../packages/sdk/src/codec.golden.json");

const EVM_EID: u32 = 40231;
const TIMESTAMP: u64 = 1_700_000_000;
const PRICE6: u64 = 250_000;
const PRICE7: i128 = 2_500_000;
const VAULT_FUND7: i128 = 10_000_000;

// =============================================================================
// Mock LayerZero endpoint (only what the OApp receiver needs)
// =============================================================================

#[contract]
pub struct MockEndpoint;

#[contractimpl]
impl MockEndpoint {
    pub fn __constructor(env: Env, native_token: Address) {
        env.storage()
            .instance()
            .set(&symbol_short!("ntk"), &native_token);
    }

    pub fn set_delegate(_env: Env, _oapp: &Address, _delegate: &Option<Address>) {}

    pub fn native_token(env: Env) -> Address {
        env.storage().instance().get(&symbol_short!("ntk")).unwrap()
    }

    pub fn clear(
        env: Env,
        caller: Address,
        origin: Origin,
        receiver: Address,
        guid: BytesN<32>,
        message: Bytes,
    ) {
        let count: u32 = env
            .storage()
            .instance()
            .get(&symbol_short!("clr_cnt"))
            .unwrap_or(0);
        env.storage()
            .instance()
            .set(&symbol_short!("clr_cnt"), &(count + 1));
        env.storage()
            .instance()
            .set(&symbol_short!("clr_c"), &caller);
        env.storage()
            .instance()
            .set(&symbol_short!("clr_o"), &origin);
        env.storage()
            .instance()
            .set(&symbol_short!("clr_r"), &receiver);
        env.storage().instance().set(&symbol_short!("clr_g"), &guid);
        env.storage()
            .instance()
            .set(&symbol_short!("clr_m"), &message);
    }

    pub fn clear_count(env: Env) -> u32 {
        env.storage()
            .instance()
            .get(&symbol_short!("clr_cnt"))
            .unwrap_or(0)
    }

    pub fn last_clear(env: Env) -> (Address, Origin, Address, BytesN<32>, Bytes) {
        (
            env.storage()
                .instance()
                .get(&symbol_short!("clr_c"))
                .unwrap(),
            env.storage()
                .instance()
                .get(&symbol_short!("clr_o"))
                .unwrap(),
            env.storage()
                .instance()
                .get(&symbol_short!("clr_r"))
                .unwrap(),
            env.storage()
                .instance()
                .get(&symbol_short!("clr_g"))
                .unwrap(),
            env.storage()
                .instance()
                .get(&symbol_short!("clr_m"))
                .unwrap(),
        )
    }
}

// =============================================================================
// Mock SEP-41 token (no trustline check). Used only for the golden vector test:
// the golden seller is a G... account, and the real Stellar Asset Contract
// requires a trustline for G accounts. Production sellers get a trustline from
// the fund script. Other tests use the real SAC with contract addresses.
// =============================================================================

#[contract]
pub struct MockToken;

#[contractimpl]
impl MockToken {
    fn balances(env: &Env) -> Map<Address, i128> {
        env.storage()
            .instance()
            .get(&symbol_short!("bal"))
            .unwrap_or(Map::new(env))
    }

    pub fn mint(env: Env, to: Address, amount: i128) {
        let mut balances = Self::balances(&env);
        let current = balances.get(to.clone()).unwrap_or(0);
        balances.set(to, current + amount);
        env.storage()
            .instance()
            .set(&symbol_short!("bal"), &balances);
    }

    pub fn balance(env: Env, id: Address) -> i128 {
        Self::balances(&env).get(id).unwrap_or(0)
    }

    pub fn transfer(env: Env, from: Address, to: Address, amount: i128) {
        from.require_auth();
        let mut balances = Self::balances(&env);
        let from_balance = balances.get(from.clone()).unwrap_or(0);
        assert!(from_balance >= amount, "insufficient balance");
        balances.set(from, from_balance - amount);
        let to_balance = balances.get(to.clone()).unwrap_or(0);
        balances.set(to, to_balance + amount);
        env.storage()
            .instance()
            .set(&symbol_short!("bal"), &balances);
    }
}

// =============================================================================
// Test setup
// =============================================================================

struct Setup<'a> {
    env: Env,
    owner: Address,
    executor: Address,
    usdc: Address,
    endpoint: Address,
    settlement: Address,
    client: PassportSettlementClient<'a>,
}

fn router_peer(env: &Env) -> BytesN<32> {
    let mut bytes = [0u8; 32];
    for (i, byte) in bytes.iter_mut().enumerate().skip(12) {
        *byte = i as u8;
    }
    BytesN::from_array(env, &bytes)
}

fn setup<'a>() -> Setup<'a> {
    let env = Env::default();
    env.ledger().set_timestamp(TIMESTAMP);
    env.mock_all_auths();

    let owner = Address::generate(&env);
    let executor = Address::generate(&env);
    let admin = Address::generate(&env);

    let usdc_sac = env.register_stellar_asset_contract_v2(admin.clone());
    let usdc = usdc_sac.address();
    StellarAssetClient::new(&env, &usdc).mint(&owner, &1_000_000_000);

    let native_sac = env.register_stellar_asset_contract_v2(admin);
    let native = native_sac.address();
    let endpoint = env.register(MockEndpoint, (native,));

    let peer = router_peer(&env);
    let settlement = env.register(
        PassportSettlement,
        (
            owner.clone(),
            endpoint.clone(),
            usdc.clone(),
            EVM_EID,
            peer.clone(),
            DEFAULT_MAX_INVOICE_AMOUNT7,
        ),
    );
    let client = PassportSettlementClient::new(&env, &settlement);
    client.set_peer(&EVM_EID, &Some(peer), &owner);

    Setup {
        env,
        owner,
        executor,
        usdc,
        endpoint,
        settlement,
        client,
    }
}

fn setup_with_mock_token<'a>() -> Setup<'a> {
    let env = Env::default();
    env.ledger().set_timestamp(TIMESTAMP);
    env.mock_all_auths();

    let owner = Address::generate(&env);
    let executor = Address::generate(&env);

    let usdc = env.register(MockToken, ());
    MockTokenClient::new(&env, &usdc).mint(&owner, &1_000_000_000);

    let native = env
        .register_stellar_asset_contract_v2(Address::generate(&env))
        .address();
    let endpoint = env.register(MockEndpoint, (native,));

    let peer = router_peer(&env);
    let settlement = env.register(
        PassportSettlement,
        (
            owner.clone(),
            endpoint.clone(),
            usdc.clone(),
            EVM_EID,
            peer.clone(),
            DEFAULT_MAX_INVOICE_AMOUNT7,
        ),
    );
    let client = PassportSettlementClient::new(&env, &settlement);
    client.set_peer(&EVM_EID, &Some(peer), &owner);

    Setup {
        env,
        owner,
        executor,
        usdc,
        endpoint,
        settlement,
        client,
    }
}

fn origin(src_eid: u32, sender: &BytesN<32>) -> Origin {
    Origin {
        src_eid,
        sender: sender.clone(),
        nonce: 1,
    }
}

fn guid(env: &Env) -> BytesN<32> {
    BytesN::from_array(env, &[7u8; 32])
}

fn deliver(
    env: &Env,
    client: &PassportSettlementClient<'_>,
    executor: &Address,
    origin: &Origin,
    message: &Bytes,
) {
    let extra = Bytes::new(env);
    client.lz_receive(executor, origin, &guid(env), message, &extra, &0i128);
}

fn try_deliver(
    env: &Env,
    client: &PassportSettlementClient<'_>,
    executor: &Address,
    origin: &Origin,
    message: &Bytes,
) -> Result<Result<(), soroban_sdk::ConversionError>, Result<soroban_sdk::Error, InvokeError>> {
    let extra = Bytes::new(env);
    client.try_lz_receive(executor, origin, &guid(env), message, &extra, &0i128)
}

fn assert_contract_error<T, E>(
    result: Result<Result<T, E>, Result<soroban_sdk::Error, InvokeError>>,
    code: u32,
) {
    assert_eq!(
        result.err().unwrap().ok().unwrap(),
        soroban_sdk::Error::from_contract_error(code)
    );
}

fn build_message(
    env: &Env,
    version: u8,
    invoice: &BytesN<32>,
    seller: &Address,
    amount6: u64,
    payer: &BytesN<20>,
) -> Bytes {
    let seller_string = seller.to_string();
    let seller_len = seller_string.len() as usize;
    let mut seller_bytes = [0u8; 64];
    seller_string.copy_into_slice(&mut seller_bytes[..seller_len]);

    let mut raw = std::vec![0u8; (BASE_LEN as usize) + seller_len];
    raw[0] = version;
    raw[1..33].copy_from_slice(&invoice.to_array());
    raw[33] = seller_len as u8;
    raw[34..34 + seller_len].copy_from_slice(&seller_bytes[..seller_len]);
    raw[34 + seller_len..42 + seller_len].copy_from_slice(&amount6.to_be_bytes());
    raw[42 + seller_len..62 + seller_len].copy_from_slice(&payer.to_array());
    Bytes::from_slice(env, &raw)
}

fn test_invoice(env: &Env, seed: u8) -> BytesN<32> {
    BytesN::from_array(env, &[seed; 32])
}

fn test_payer(env: &Env) -> BytesN<20> {
    BytesN::from_array(env, &[0xabu8; 20])
}

// =============================================================================
// Golden vector helpers
// =============================================================================

fn golden_string(field: &str) -> &'static str {
    let needle = std::format!("\"{field}\": \"");
    let start = GOLDEN_JSON.find(&needle).expect("golden string field") + needle.len();
    let rest = &GOLDEN_JSON[start..];
    let end = rest.find('"').expect("golden string end");
    &rest[..end]
}

fn golden_u64(field: &str) -> u64 {
    let needle = std::format!("\"{field}\": ");
    let start = GOLDEN_JSON.find(&needle).expect("golden numeric field") + needle.len();
    let rest = &GOLDEN_JSON[start..];
    let end = rest
        .find(|c: char| !c.is_ascii_digit())
        .unwrap_or(rest.len());
    rest[..end].parse::<u64>().expect("golden number")
}

fn hex_nibble(c: u8) -> u8 {
    match c {
        b'0'..=b'9' => c - b'0',
        b'a'..=b'f' => c - b'a' + 10,
        b'A'..=b'F' => c - b'A' + 10,
        _ => panic!("bad hex"),
    }
}

fn hex_to_vec(hex: &str) -> std::vec::Vec<u8> {
    let hex = hex.strip_prefix("0x").unwrap_or(hex);
    let bytes = hex.as_bytes();
    let mut out = std::vec::Vec::with_capacity(bytes.len() / 2);
    let mut i = 0;
    while i + 1 < bytes.len() {
        out.push((hex_nibble(bytes[i]) << 4) | hex_nibble(bytes[i + 1]));
        i += 2;
    }
    out
}

fn bytesn32(env: &Env, bytes: &[u8]) -> BytesN<32> {
    let mut arr = [0u8; 32];
    arr.copy_from_slice(&bytes[..32]);
    BytesN::from_array(env, &arr)
}

fn bytesn20(env: &Env, bytes: &[u8]) -> BytesN<20> {
    let mut arr = [0u8; 20];
    arr.copy_from_slice(&bytes[..20]);
    BytesN::from_array(env, &arr)
}

fn golden_message(env: &Env) -> Bytes {
    Bytes::from_slice(env, &hex_to_vec(golden_string("messageHex")))
}

fn assert_settled_event(env: &Env, settlement: &Address, expected: &PaymentSettled) {
    let events = env.events().all().filter_by_contract(settlement);
    let expected_xdr = expected.to_xdr(env, settlement);
    assert!(
        events.events().contains(&expected_xdr),
        "payment_settled event not found"
    );
}

// =============================================================================
// Codec tests
// =============================================================================

#[test]
fn test_decode_golden_vector() {
    let env = Env::default();
    let message = golden_message(&env);
    assert_eq!(message.len(), 118);

    let decoded = decode(&env, &message).expect("golden vector must decode");

    assert_eq!(
        decoded.invoice_id,
        bytesn32(&env, &hex_to_vec(golden_string("invoiceId")))
    );
    assert_eq!(
        decoded.seller,
        Address::from_str(&env, golden_string("stellarSeller"))
    );
    assert_eq!(decoded.amount6, golden_u64("amount6"));
    assert_eq!(decoded.amount6, PRICE6);
    assert_eq!(
        decoded.payer,
        bytesn20(&env, &hex_to_vec(golden_string("payer")))
    );
}

#[test]
fn test_decode_rejects_bad_version() {
    let env = Env::default();
    let mut raw = hex_to_vec(golden_string("messageHex"));
    raw[0] = 2;
    let message = Bytes::from_slice(&env, &raw);
    assert_eq!(decode(&env, &message), Err(Error::InvalidVersion));
}

#[test]
fn test_decode_rejects_bad_length() {
    let env = Env::default();
    let raw = hex_to_vec(golden_string("messageHex"));

    // Shorter than the fixed prefix (34 bytes).
    let short = Bytes::from_slice(&env, &raw[..33]);
    assert_eq!(decode(&env, &short), Err(Error::InvalidLength));

    // One byte missing at the end.
    let short_tail = Bytes::from_slice(&env, &raw[..raw.len() - 1]);
    assert_eq!(decode(&env, &short_tail), Err(Error::InvalidLength));

    // One extra byte at the end.
    let mut long = raw.clone();
    long.push(0);
    let long = Bytes::from_slice(&env, &long);
    assert_eq!(decode(&env, &long), Err(Error::InvalidLength));
}

#[test]
fn test_decode_rejects_bad_seller_length() {
    let env = Env::default();
    let raw = hex_to_vec(golden_string("messageHex"));

    // seller_len = 0.
    let mut zero_len = raw.clone();
    zero_len[33] = 0;
    assert_eq!(
        decode(&env, &Bytes::from_slice(&env, &zero_len)),
        Err(Error::InvalidSellerLength)
    );

    // seller_len = 65 (over the 64-byte limit).
    let mut too_long = raw.clone();
    too_long[33] = 65;
    assert_eq!(
        decode(&env, &Bytes::from_slice(&env, &too_long)),
        Err(Error::InvalidSellerLength)
    );
}

#[test]
fn test_decode_rejects_invalid_seller() {
    let env = Env::default();
    let raw = hex_to_vec(golden_string("messageHex"));

    // Valid base32 character, bad StrKey checksum.
    let mut bad_checksum = raw.clone();
    bad_checksum[44] = if bad_checksum[44] == b'A' { b'B' } else { b'A' };
    assert_eq!(
        decode(&env, &Bytes::from_slice(&env, &bad_checksum)),
        Err(Error::InvalidSeller)
    );

    // Not UTF-8.
    let mut bad_utf8 = raw;
    bad_utf8[34] = 0xff;
    assert_eq!(
        decode(&env, &Bytes::from_slice(&env, &bad_utf8)),
        Err(Error::InvalidSeller)
    );
}

// =============================================================================
// Settlement tests
// =============================================================================

#[test]
fn test_lz_receive_settles_golden_vector() {
    let Setup {
        env,
        owner,
        executor,
        usdc,
        endpoint,
        settlement,
        client,
    } = setup_with_mock_token();

    let message = golden_message(&env);
    let golden_invoice = bytesn32(&env, &hex_to_vec(golden_string("invoiceId")));
    let golden_seller = Address::from_str(&env, golden_string("stellarSeller"));
    let golden_payer = bytesn20(&env, &hex_to_vec(golden_string("payer")));

    client.fund(&VAULT_FUND7);
    assert_eq!(client.vault_balance(), VAULT_FUND7);
    assert_eq!(client.get_config().owner, owner);

    let token = TokenClient::new(&env, &usdc);
    let seller_before = token.balance(&golden_seller);

    let source = origin(EVM_EID, &router_peer(&env));
    deliver(&env, &client, &executor, &source, &message);

    // Event emitted by the settlement call (test env keeps only the last call's events).
    assert_settled_event(
        &env,
        &settlement,
        &PaymentSettled {
            invoice_id: golden_invoice.clone(),
            seller: golden_seller.clone(),
            amount7: PRICE7,
            payer: golden_payer.clone(),
            settled_at: TIMESTAMP,
        },
    );

    // Payment recorded.
    assert!(client.is_paid(&golden_invoice));
    let expected_payment = Payment {
        invoice_id: golden_invoice.clone(),
        seller: golden_seller.clone(),
        amount7: PRICE7,
        payer: golden_payer.clone(),
        settled_at: TIMESTAMP,
    };
    assert_eq!(client.get_payment(&golden_invoice), Some(expected_payment));

    // Money moved exactly amount6 * 10 to the seller.
    assert_eq!(token.balance(&golden_seller), seller_before + PRICE7);
    assert_eq!(client.vault_balance(), VAULT_FUND7 - PRICE7);

    // OApp cleared the payload at the endpoint.
    let endpoint_client = MockEndpointClient::new(&env, &endpoint);
    assert_eq!(endpoint_client.clear_count(), 1);
    let (caller, cleared_origin, receiver, cleared_guid, cleared_message) =
        endpoint_client.last_clear();
    assert_eq!(caller, settlement);
    assert_eq!(cleared_origin, source);
    assert_eq!(receiver, settlement);
    assert_eq!(cleared_guid, guid(&env));
    assert_eq!(cleared_message, message);

    // Config reports the live owner and live OApp peer.
    let config = client.get_config();
    assert_eq!(config.owner, owner);
    assert_eq!(config.usdc, usdc);
    assert_eq!(config.evm_eid, EVM_EID);
    assert_eq!(config.evm_router, router_peer(&env));
    assert_eq!(config.max_invoice_amount7, DEFAULT_MAX_INVOICE_AMOUNT7);
    assert_eq!(config.min_invoice_amount7, 1);
}

#[test]
fn test_settle_to_contract_seller() {
    let Setup {
        env,
        executor,
        usdc,
        client,
        ..
    } = setup();

    let admin = Address::generate(&env);
    let native = env.register_stellar_asset_contract_v2(admin).address();
    let contract_seller = env.register(MockEndpoint, (native,));
    let invoice_id = test_invoice(&env, 0x11);
    let payer = test_payer(&env);
    let message = build_message(
        &env,
        MESSAGE_VERSION,
        &invoice_id,
        &contract_seller,
        PRICE6,
        &payer,
    );

    client.fund(&VAULT_FUND7);
    let source = origin(EVM_EID, &router_peer(&env));
    deliver(&env, &client, &executor, &source, &message);

    assert!(client.is_paid(&invoice_id));
    let payment = client.get_payment(&invoice_id).unwrap();
    assert_eq!(payment.seller, contract_seller);
    assert_eq!(payment.amount7, PRICE7);
    let token = TokenClient::new(&env, &usdc);
    assert_eq!(token.balance(&contract_seller), PRICE7);
    assert_eq!(client.vault_balance(), VAULT_FUND7 - PRICE7);
}

#[test]
fn test_settle_twice_reverts_already_paid() {
    let Setup {
        env,
        executor,
        usdc,
        endpoint,
        client,
        ..
    } = setup_with_mock_token();

    let golden_invoice = bytesn32(&env, &hex_to_vec(golden_string("invoiceId")));
    let golden_seller = Address::from_str(&env, golden_string("stellarSeller"));
    let message = golden_message(&env);

    client.fund(&VAULT_FUND7);
    let source = origin(EVM_EID, &router_peer(&env));
    deliver(&env, &client, &executor, &source, &message);

    let token = TokenClient::new(&env, &usdc);
    let seller_after_first = token.balance(&golden_seller);
    let vault_after_first = client.vault_balance();

    assert_contract_error(
        try_deliver(&env, &client, &executor, &source, &message),
        Error::AlreadyPaid as u32,
    );

    assert_eq!(token.balance(&golden_seller), seller_after_first);
    assert_eq!(client.vault_balance(), vault_after_first);
    assert_eq!(client.get_payment(&golden_invoice).unwrap().amount7, PRICE7);
    // Second delivery never reached endpoint.clear().
    assert_eq!(MockEndpointClient::new(&env, &endpoint).clear_count(), 1);
}

#[test]
fn test_settle_rejects_zero_amount() {
    let Setup {
        env,
        executor,
        usdc,
        endpoint,
        client,
        ..
    } = setup();

    let seller = Address::generate(&env);
    let invoice_id = test_invoice(&env, 0x22);
    let message = build_message(
        &env,
        MESSAGE_VERSION,
        &invoice_id,
        &seller,
        0,
        &test_payer(&env),
    );

    client.fund(&VAULT_FUND7);
    let source = origin(EVM_EID, &router_peer(&env));
    assert_contract_error(
        try_deliver(&env, &client, &executor, &source, &message),
        Error::InvalidAmount as u32,
    );

    assert!(!client.is_paid(&invoice_id));
    assert_eq!(TokenClient::new(&env, &usdc).balance(&seller), 0);
    assert_eq!(client.vault_balance(), VAULT_FUND7);
    assert_eq!(MockEndpointClient::new(&env, &endpoint).clear_count(), 0);
}

#[test]
fn test_settle_rejects_amount_over_cap() {
    let Setup {
        env,
        executor,
        usdc,
        endpoint,
        client,
        ..
    } = setup();

    let seller = Address::generate(&env);
    let payer = test_payer(&env);
    client.fund(&VAULT_FUND7);
    let source = origin(EVM_EID, &router_peer(&env));

    // 1.000001 USDC in 6 dp -> 10_000_010 in 7 dp, one raw unit over the cap.
    let over_invoice = test_invoice(&env, 0x23);
    let over = build_message(
        &env,
        MESSAGE_VERSION,
        &over_invoice,
        &seller,
        1_000_001,
        &payer,
    );
    assert_contract_error(
        try_deliver(&env, &client, &executor, &source, &over),
        Error::InvalidAmount as u32,
    );

    // u64::MAX in 6 dp is far over the cap and must not overflow.
    let huge_invoice = test_invoice(&env, 0x24);
    let huge = build_message(
        &env,
        MESSAGE_VERSION,
        &huge_invoice,
        &seller,
        u64::MAX,
        &payer,
    );
    assert_contract_error(
        try_deliver(&env, &client, &executor, &source, &huge),
        Error::InvalidAmount as u32,
    );

    assert!(!client.is_paid(&over_invoice));
    assert!(!client.is_paid(&huge_invoice));
    assert_eq!(TokenClient::new(&env, &usdc).balance(&seller), 0);
    assert_eq!(client.vault_balance(), VAULT_FUND7);
    assert_eq!(MockEndpointClient::new(&env, &endpoint).clear_count(), 0);
}

#[test]
fn test_settle_rejects_low_vault_then_retries_after_fund() {
    let Setup {
        env,
        executor,
        usdc,
        endpoint,
        client,
        ..
    } = setup();

    let seller = Address::generate(&env);
    let invoice_id = test_invoice(&env, 0x25);
    let payer = test_payer(&env);
    let message = build_message(&env, MESSAGE_VERSION, &invoice_id, &seller, PRICE6, &payer);

    // Vault has 0.1 USDC, payment needs 0.25 USDC.
    client.fund(&1_000_000);
    let source = origin(EVM_EID, &router_peer(&env));
    assert_contract_error(
        try_deliver(&env, &client, &executor, &source, &message),
        Error::InsufficientVault as u32,
    );

    assert!(!client.is_paid(&invoice_id));
    assert_eq!(TokenClient::new(&env, &usdc).balance(&seller), 0);
    assert_eq!(client.vault_balance(), 1_000_000);
    // The failed lz_receive did not clear the payload (message stays retryable).
    assert_eq!(MockEndpointClient::new(&env, &endpoint).clear_count(), 0);

    // Fund the vault and retry the same message.
    client.fund(&1_500_000);
    deliver(&env, &client, &executor, &source, &message);

    assert!(client.is_paid(&invoice_id));
    assert_eq!(TokenClient::new(&env, &usdc).balance(&seller), PRICE7);
    assert_eq!(client.vault_balance(), 1_000_000 + 1_500_000 - PRICE7);
    assert_eq!(MockEndpointClient::new(&env, &endpoint).clear_count(), 1);
}

#[test]
fn test_settle_paused_then_unpause() {
    let Setup {
        env,
        executor,
        endpoint,
        client,
        ..
    } = setup();

    let seller = Address::generate(&env);
    let invoice_id = test_invoice(&env, 0x26);
    let message = build_message(
        &env,
        MESSAGE_VERSION,
        &invoice_id,
        &seller,
        PRICE6,
        &test_payer(&env),
    );

    client.fund(&VAULT_FUND7);
    client.set_paused(&true);

    let source = origin(EVM_EID, &router_peer(&env));
    assert_contract_error(
        try_deliver(&env, &client, &executor, &source, &message),
        Error::Paused as u32,
    );

    assert!(!client.is_paid(&invoice_id));
    assert_eq!(client.vault_balance(), VAULT_FUND7);
    assert_eq!(MockEndpointClient::new(&env, &endpoint).clear_count(), 0);

    client.set_paused(&false);
    deliver(&env, &client, &executor, &source, &message);
    assert!(client.is_paid(&invoice_id));
    assert_eq!(client.vault_balance(), VAULT_FUND7 - PRICE7);
}

#[test]
fn test_lz_receive_rejects_bad_message_before_clear() {
    let Setup {
        env,
        executor,
        endpoint,
        client,
        ..
    } = setup();

    let seller = Address::generate(&env);
    let invoice_id = test_invoice(&env, 0x27);
    let bad_version = build_message(&env, 2, &invoice_id, &seller, PRICE6, &test_payer(&env));

    client.fund(&VAULT_FUND7);
    let source = origin(EVM_EID, &router_peer(&env));
    assert_contract_error(
        try_deliver(&env, &client, &executor, &source, &bad_version),
        Error::InvalidVersion as u32,
    );
    assert!(!client.is_paid(&invoice_id));
    assert_eq!(MockEndpointClient::new(&env, &endpoint).clear_count(), 0);
}

// =============================================================================
// Peer check tests (OApp layer)
// =============================================================================

#[test]
fn test_peer_check_rejects_wrong_sender_and_wrong_eid() {
    let Setup {
        env,
        executor,
        endpoint,
        client,
        ..
    } = setup();

    let seller = Address::generate(&env);
    let invoice_id = test_invoice(&env, 0x28);
    let message = build_message(
        &env,
        MESSAGE_VERSION,
        &invoice_id,
        &seller,
        PRICE6,
        &test_payer(&env),
    );
    client.fund(&VAULT_FUND7);
    let endpoint_client = MockEndpointClient::new(&env, &endpoint);

    // Right EID, wrong sender. OAppError::OnlyPeer = 2002.
    let wrong_sender = BytesN::from_array(&env, &[9u8; 32]);
    let wrong_sender_origin = origin(EVM_EID, &wrong_sender);
    assert_contract_error(
        try_deliver(&env, &client, &executor, &wrong_sender_origin, &message),
        2002,
    );
    assert_eq!(endpoint_client.clear_count(), 0);

    // Wrong EID, right sender. No peer is set for this EID -> OAppError::NoPeer = 2001.
    let source_peer = router_peer(&env);
    let wrong_eid_origin = origin(40245, &source_peer);
    assert_contract_error(
        try_deliver(&env, &client, &executor, &wrong_eid_origin, &message),
        2001,
    );
    assert_eq!(endpoint_client.clear_count(), 0);

    assert!(!client.is_paid(&invoice_id));
    assert_eq!(client.vault_balance(), VAULT_FUND7);
    let _ = seller;
}

// =============================================================================
// Owner tests
// =============================================================================

#[test]
fn test_owner_fund_and_withdraw() {
    let Setup {
        env,
        owner,
        usdc,
        client,
        ..
    } = setup();

    let token = TokenClient::new(&env, &usdc);
    let treasury = Address::generate(&env);
    let owner_before = token.balance(&owner);

    client.fund(&PRICE7);
    assert_eq!(client.vault_balance(), PRICE7);
    assert_eq!(token.balance(&owner), owner_before - PRICE7);

    client.withdraw(&1_000_000, &treasury);
    assert_eq!(client.vault_balance(), PRICE7 - 1_000_000);
    assert_eq!(token.balance(&treasury), 1_000_000);

    // More than the vault holds.
    assert_contract_error(
        client.try_withdraw(&2_000_000, &treasury),
        Error::InsufficientVault as u32,
    );
    // Zero amounts.
    assert_contract_error(client.try_fund(&0), Error::InvalidAmount as u32);
    assert_contract_error(
        client.try_withdraw(&0, &treasury),
        Error::InvalidAmount as u32,
    );
    // Negative amounts.
    assert_contract_error(client.try_fund(&-1), Error::InvalidAmount as u32);
    assert_contract_error(
        client.try_withdraw(&-1, &treasury),
        Error::InvalidAmount as u32,
    );

    assert_eq!(client.vault_balance(), PRICE7 - 1_000_000);
    assert_eq!(token.balance(&treasury), 1_000_000);
}

#[test]
fn test_set_max_invoice_amount_bounds() {
    let Setup {
        env,
        executor,
        client,
        ..
    } = setup();

    client.set_max_invoice_amount(&50_000_000);
    assert_eq!(client.get_config().max_invoice_amount7, 50_000_000);

    assert_contract_error(
        client.try_set_max_invoice_amount(&0),
        Error::InvalidConfig as u32,
    );
    assert_contract_error(
        client.try_set_max_invoice_amount(&-1),
        Error::InvalidConfig as u32,
    );
    assert_contract_error(
        client.try_set_max_invoice_amount(&100_000_001),
        Error::InvalidConfig as u32,
    );
    assert_eq!(client.get_config().max_invoice_amount7, 50_000_000);

    client.set_max_invoice_amount(&100_000_000);
    assert_eq!(client.get_config().max_invoice_amount7, 100_000_000);

    // Lower cap below the 0.25 USDC demo price -> InvalidAmount.
    client.set_max_invoice_amount(&1_000_000);
    let source = origin(EVM_EID, &router_peer(&env));
    let seller = Address::generate(&env);
    let invoice_a = test_invoice(&env, 0x31);
    let message_a = build_message(
        &env,
        MESSAGE_VERSION,
        &invoice_a,
        &seller,
        PRICE6,
        &test_payer(&env),
    );
    client.fund(&VAULT_FUND7);
    assert_contract_error(
        try_deliver(&env, &client, &executor, &source, &message_a),
        Error::InvalidAmount as u32,
    );

    // Cap equal to the payment -> valid.
    client.set_max_invoice_amount(&PRICE7);
    deliver(&env, &client, &executor, &source, &message_a);
    assert!(client.is_paid(&invoice_a));
}

#[test]
fn test_non_owner_cannot_call_owner_functions() {
    let Setup {
        env,
        executor,
        client,
        ..
    } = setup();
    let treasury = Address::generate(&env);

    env.mock_auths(&[]);
    assert!(client.try_fund(&PRICE7).is_err());
    assert!(client.try_withdraw(&1, &treasury).is_err());
    assert!(client.try_set_paused(&true).is_err());
    assert!(client.try_set_max_invoice_amount(&50_000_000).is_err());

    // Nothing changed.
    assert_eq!(client.vault_balance(), 0);
    let config = client.get_config();
    assert_eq!(config.max_invoice_amount7, DEFAULT_MAX_INVOICE_AMOUNT7);

    // Contract is still open for settlements.
    env.mock_all_auths();
    client.fund(&VAULT_FUND7);
    let seller = Address::generate(&env);
    let invoice_id = test_invoice(&env, 0x32);
    let message = build_message(
        &env,
        MESSAGE_VERSION,
        &invoice_id,
        &seller,
        PRICE6,
        &test_payer(&env),
    );
    let source = origin(EVM_EID, &router_peer(&env));
    deliver(&env, &client, &executor, &source, &message);
    assert!(client.is_paid(&invoice_id));
}

#[test]
fn test_unknown_invoice_is_not_paid() {
    let Setup { env, client, .. } = setup();
    let invoice_id = test_invoice(&env, 0x33);
    assert!(!client.is_paid(&invoice_id));
    assert_eq!(client.get_payment(&invoice_id), None);
}

#[test]
#[should_panic(expected = "Error(Contract, #8)")]
fn test_constructor_rejects_zero_max_amount() {
    let env = Env::default();
    env.mock_all_auths();
    let owner = Address::generate(&env);
    let admin = Address::generate(&env);
    let usdc = env.register_stellar_asset_contract_v2(admin).address();
    let native = env
        .register_stellar_asset_contract_v2(Address::generate(&env))
        .address();
    let endpoint = env.register(MockEndpoint, (native,));
    let _ = env.register(
        PassportSettlement,
        (owner, endpoint, usdc, EVM_EID, router_peer(&env), 0i128),
    );
}

#[test]
fn test_timelock_executes_owner_gated_settlement_call() {
    const DELAY: u64 = 3_600;
    let env = Env::default();
    env.ledger().set_timestamp(TIMESTAMP);
    env.mock_all_auths();

    let admin = Address::generate(&env);
    let native = env
        .register_stellar_asset_contract_v2(Address::generate(&env))
        .address();
    let endpoint = env.register(MockEndpoint, (native,));
    let usdc = env
        .register_stellar_asset_contract_v2(Address::generate(&env))
        .address();

    let timelock = env.register(PassportTimelock, (admin.clone(), DELAY));
    let timelock_client = PassportTimelockClient::new(&env, &timelock);

    let settlement = env.register(
        PassportSettlement,
        (
            timelock.clone(),
            endpoint,
            usdc,
            EVM_EID,
            router_peer(&env),
            DEFAULT_MAX_INVOICE_AMOUNT7,
        ),
    );
    let client = PassportSettlementClient::new(&env, &settlement);
    assert_eq!(client.get_config().owner, timelock);

    // The target is a real owner-gated contract: a direct call without the
    // timelock as invoker is rejected.
    env.mock_auths(&[]);
    assert!(client.try_set_max_invoice_amount(&50_000_000).is_err());
    assert_eq!(
        client.get_config().max_invoice_amount7,
        DEFAULT_MAX_INVOICE_AMOUNT7
    );

    env.mock_all_auths();
    let new_max = 50_000_000i128;
    let function = Symbol::new(&env, "set_max_invoice_amount");
    let args = vec![&env, new_max.into_val(&env)];
    let id = timelock_client.schedule(&settlement, &function, &args);
    assert_eq!(
        timelock_client.get_operation(&id).unwrap().target,
        settlement
    );
    assert_eq!(
        client.get_config().max_invoice_amount7,
        DEFAULT_MAX_INVOICE_AMOUNT7
    );

    env.ledger().set_timestamp(TIMESTAMP + DELAY);

    // Only the timelock admin authorizes execute. The settlement owner auth
    // is satisfied by the timelock contract's own invocation.
    env.mock_auths(&[MockAuth {
        address: &admin,
        invoke: &MockAuthInvoke {
            contract: &timelock,
            fn_name: "execute",
            args: vec![&env, id.into_val(&env)],
            sub_invokes: &[],
        },
    }]);
    timelock_client.execute(&id);

    assert_eq!(client.get_config().max_invoice_amount7, new_max);
    assert!(timelock_client.get_operation(&id).unwrap().executed);
}

#[test]
#[should_panic(expected = "Error(Contract, #8)")]
fn test_constructor_rejects_zero_evm_eid() {
    let env = Env::default();
    env.mock_all_auths();
    let owner = Address::generate(&env);
    let admin = Address::generate(&env);
    let usdc = env.register_stellar_asset_contract_v2(admin).address();
    let native = env
        .register_stellar_asset_contract_v2(Address::generate(&env))
        .address();
    let endpoint = env.register(MockEndpoint, (native,));
    let _ = env.register(
        PassportSettlement,
        (
            owner,
            endpoint,
            usdc,
            0u32,
            router_peer(&env),
            DEFAULT_MAX_INVOICE_AMOUNT7,
        ),
    );
}
