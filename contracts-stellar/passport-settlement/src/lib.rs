#![no_std]
//! PassportSettlement: Stellar settlement contract for Passport 402.
//!
//! A LayerZero OApp. The OApp layer checks the executor auth, the source peer
//! (source EID + sender) and clears the payload from the endpoint. Then
//! `__lz_receive` decodes the fixed message, checks the invoice and the vault,
//! pays the seller in USDC and stores the payment.

pub mod codec;
pub mod errors;
#[cfg(test)]
mod test;
pub mod types;

use common_macros::{contract_impl, lz_contract};
use endpoint_v2::Origin;
use errors::Error;
use oapp::oapp_core::{init_ownable_oapp, OAppCore};
use oapp::oapp_receiver::LzReceiveInternal;
use oapp_macros::oapp;
use soroban_sdk::{panic_with_error, token::TokenClient, Address, Bytes, BytesN, Env};
use types::{Config, DataKey, Payment, PaymentSettled};

/// Per-invoice cap bounds in USDC 7 decimals. Default cap is 1 USDC.
pub const MIN_INVOICE_AMOUNT7: i128 = 1;
pub const DEFAULT_MAX_INVOICE_AMOUNT7: i128 = 10_000_000;
pub const HARD_MAX_INVOICE_AMOUNT7: i128 = 100_000_000;
/// Stellar USDC has 7 decimals. Arbitrum USDC has 6. One unit on Arbitrum is
/// ten units on Stellar.
pub const USDC_UNIT_SCALE: i128 = 10;

#[lz_contract]
#[oapp]
pub struct PassportSettlement;

fn stored_config(env: &Env) -> Config {
    match DataKey::config(env) {
        Some(config) => config,
        None => panic_with_error!(env, Error::InvalidConfig),
    }
}

fn require_owner(env: &Env) -> Address {
    let owner = match <PassportSettlement as utils::ownable::Ownable>::owner(env) {
        Some(owner) => owner,
        None => panic_with_error!(env, Error::NotOwner),
    };
    owner.require_auth();
    owner
}

fn valid_max_invoice_amount(amount7: i128) -> bool {
    (MIN_INVOICE_AMOUNT7..=HARD_MAX_INVOICE_AMOUNT7).contains(&amount7)
}

#[contract_impl]
impl PassportSettlement {
    /// Deploy the settlement contract. The owner is also the LayerZero delegate.
    pub fn __constructor(
        env: &Env,
        owner: &Address,
        endpoint: &Address,
        usdc: &Address,
        evm_eid: u32,
        evm_router: &BytesN<32>,
        max_invoice_amount7: i128,
    ) {
        if evm_eid == 0 || !valid_max_invoice_amount(max_invoice_amount7) {
            panic_with_error!(env, Error::InvalidConfig);
        }

        init_ownable_oapp::<Self>(env, owner, endpoint, owner);

        let config = Config {
            owner: owner.clone(),
            usdc: usdc.clone(),
            evm_eid,
            evm_router: evm_router.clone(),
            max_invoice_amount7,
            min_invoice_amount7: MIN_INVOICE_AMOUNT7,
        };
        DataKey::set_config(env, &config);
    }

    // ---------------------------------------------------------------------
    // Views
    // ---------------------------------------------------------------------

    pub fn is_paid(env: &Env, invoice_id: BytesN<32>) -> bool {
        DataKey::payment(env, &invoice_id).is_some()
    }

    pub fn get_payment(env: &Env, invoice_id: BytesN<32>) -> Option<Payment> {
        DataKey::payment(env, &invoice_id)
    }

    pub fn vault_balance(env: &Env) -> i128 {
        let usdc = TokenClient::new(env, &stored_config(env).usdc);
        usdc.balance(&env.current_contract_address())
    }

    /// Current config. `owner` and `evm_router` reflect the live owner and the
    /// live OApp peer for `evm_eid` when they are set.
    pub fn get_config(env: &Env) -> Config {
        let mut config = stored_config(env);
        if let Some(owner) = <PassportSettlement as utils::ownable::Ownable>::owner(env) {
            config.owner = owner;
        }
        if let Some(peer) = <PassportSettlement as OAppCore>::peer(env, config.evm_eid) {
            config.evm_router = peer;
        }
        config
    }

    // ---------------------------------------------------------------------
    // Owner functions
    // ---------------------------------------------------------------------

    /// Move USDC from the owner to the contract vault.
    pub fn fund(env: &Env, amount7: i128) {
        let owner = require_owner(env);
        if amount7 <= 0 {
            panic_with_error!(env, Error::InvalidAmount);
        }
        let usdc = TokenClient::new(env, &stored_config(env).usdc);
        usdc.transfer(&owner, env.current_contract_address(), &amount7);
    }

    /// Move USDC from the vault to `to`. Owner only (treasury move).
    pub fn withdraw(env: &Env, amount7: i128, to: Address) {
        let _owner = require_owner(env);
        if amount7 <= 0 {
            panic_with_error!(env, Error::InvalidAmount);
        }
        let this = env.current_contract_address();
        let usdc = TokenClient::new(env, &stored_config(env).usdc);
        if usdc.balance(&this) < amount7 {
            panic_with_error!(env, Error::InsufficientVault);
        }
        usdc.transfer(&this, &to, &amount7);
    }

    /// Pause or resume settlements. Owner only.
    pub fn set_paused(env: &Env, paused: bool) {
        let _owner = require_owner(env);
        DataKey::set_paused(env, &paused);
    }

    /// Set the per-invoice cap in USDC 7 decimals (1 raw unit .. 10 USDC).
    pub fn set_max_invoice_amount(env: &Env, amount7: i128) {
        let _owner = require_owner(env);
        if !valid_max_invoice_amount(amount7) {
            panic_with_error!(env, Error::InvalidConfig);
        }
        let mut config = stored_config(env);
        config.max_invoice_amount7 = amount7;
        DataKey::set_config(env, &config);
    }
}

impl LzReceiveInternal for PassportSettlement {
    fn __lz_receive(
        env: &Env,
        _origin: &Origin,
        _guid: &BytesN<32>,
        message: &Bytes,
        _extra_data: &Bytes,
        _executor: &Address,
        _value: i128,
    ) {
        // 1. Decode and validate the fixed message. Bad fields revert here.
        let decoded = match codec::decode(env, message) {
            Ok(decoded) => decoded,
            Err(err) => panic_with_error!(env, err),
        };

        // 2. Closed contract accepts no new settlements.
        if DataKey::paused(env) {
            panic_with_error!(env, Error::Paused);
        }

        // 3. One invoice pays once.
        let invoice_id = decoded.invoice_id;
        if DataKey::payment(env, &invoice_id).is_some() {
            panic_with_error!(env, Error::AlreadyPaid);
        }

        // 4. Convert 6 dp to 7 dp and check the per-invoice bounds.
        let amount7 = match i128::from(decoded.amount6).checked_mul(USDC_UNIT_SCALE) {
            Some(amount7) => amount7,
            None => panic_with_error!(env, Error::MathOverflow),
        };
        let config = stored_config(env);
        if amount7 < config.min_invoice_amount7 || amount7 > config.max_invoice_amount7 {
            panic_with_error!(env, Error::InvalidAmount);
        }

        // 5. The vault must hold the full amount before any transfer.
        let this = env.current_contract_address();
        let usdc = TokenClient::new(env, &config.usdc);
        if usdc.balance(&this) < amount7 {
            panic_with_error!(env, Error::InsufficientVault);
        }

        // 6. Pay the seller, then record the payment.
        usdc.transfer(&this, &decoded.seller, &amount7);

        let settled_at = env.ledger().timestamp();
        let payment = Payment {
            invoice_id: invoice_id.clone(),
            seller: decoded.seller.clone(),
            amount7,
            payer: decoded.payer.clone(),
            settled_at,
        };
        DataKey::set_payment(env, &invoice_id, &payment);

        let count = DataKey::count(env);
        let next_count = match count.checked_add(1) {
            Some(next) => next,
            None => panic_with_error!(env, Error::MathOverflow),
        };
        DataKey::set_count(env, &next_count);

        // The OApp receiver entry point does not extend instance TTL itself.
        utils::ttl_configurable::extend_instance_ttl(env);

        PaymentSettled {
            invoice_id,
            seller: decoded.seller,
            amount7,
            payer: decoded.payer,
            settled_at,
        }
        .publish(env);
    }
}
