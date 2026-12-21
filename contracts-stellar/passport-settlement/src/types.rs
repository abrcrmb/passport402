use common_macros::storage;
use soroban_sdk::{contractevent, contracttype, Address, BytesN};

/// Contract settings. `evm_eid` and `evm_router` record the path that was
/// configured at deploy time. The live OApp peer is the source of truth for
/// inbound messages and is what `get_config` reports for `evm_router`.
#[contracttype]
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Config {
    pub owner: Address,
    pub usdc: Address,
    pub evm_eid: u32,
    pub evm_router: BytesN<32>,
    pub max_invoice_amount7: i128,
    pub min_invoice_amount7: i128,
}

/// One settled invoice. Stored under `DataKey::Payment(invoice_id)`.
#[contracttype]
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Payment {
    pub invoice_id: BytesN<32>,
    pub seller: Address,
    pub amount7: i128,
    pub payer: BytesN<20>,
    pub settled_at: u64,
}

/// Emitted once for each settled invoice.
#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct PaymentSettled {
    #[topic]
    pub invoice_id: BytesN<32>,
    #[topic]
    pub seller: Address,
    pub amount7: i128,
    pub payer: BytesN<20>,
    pub settled_at: u64,
}

/// Storage keys. Instance entries hold the config, pause flag and counter.
/// Persistent entries hold one payment per invoice and extend TTL on access.
#[storage]
pub enum DataKey {
    #[instance(Config)]
    Config,
    #[instance(bool)]
    #[default(false)]
    Paused,
    #[instance(u64)]
    #[default(0)]
    Count,
    #[persistent(Payment)]
    Payment { invoice_id: BytesN<32> },
}
