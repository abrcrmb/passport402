#![no_std]
//! Spike S1: minimal LayerZero OApp on Stellar testnet.
//! Stores the last peer-verified message it receives. Used only to prove
//! EVM -> Stellar message delivery (proof ran on Arbitrum Sepolia). Not part of the product.

use common_macros::{contract_impl, lz_contract};
use endpoint_v2::Origin;
use oapp::oapp_core::{init_ownable_oapp, OAppCore};
use oapp::oapp_receiver::{LzReceiveInternal, OAppReceiver};
use oapp_macros::oapp;
use soroban_sdk::{contracttype, Address, Bytes, BytesN, Env};

#[contracttype]
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum DataKey {
    Count,
    LastSrcEid,
    LastSender,
    LastGuid,
    LastMessage,
}

#[lz_contract]
#[oapp(custom = [receiver])]
pub struct HelloSpike;

#[contract_impl]
impl HelloSpike {
    pub fn __constructor(env: &Env, owner: &Address, endpoint: &Address, delegate: &Address) {
        init_ownable_oapp::<Self>(env, owner, endpoint, delegate);
    }

    pub fn count(env: &Env) -> u64 {
        env.storage().instance().get(&DataKey::Count).unwrap_or(0)
    }

    pub fn last(env: &Env) -> Option<(u32, BytesN<32>, BytesN<32>, Bytes)> {
        let src_eid: Option<u32> = env.storage().instance().get(&DataKey::LastSrcEid);
        match src_eid {
            None => None,
            Some(eid) => Some((
                eid,
                env.storage().instance().get(&DataKey::LastSender).unwrap(),
                env.storage().instance().get(&DataKey::LastGuid).unwrap(),
                env.storage().instance().get(&DataKey::LastMessage).unwrap(),
            )),
        }
    }
}

impl LzReceiveInternal for HelloSpike {
    fn __lz_receive(
        env: &Env,
        origin: &Origin,
        guid: &BytesN<32>,
        message: &Bytes,
        _extra_data: &Bytes,
        _executor: &Address,
        _value: i128,
    ) {
        let count = Self::count(env);
        env.storage().instance().set(&DataKey::Count, &(count + 1));
        env.storage().instance().set(&DataKey::LastSrcEid, &origin.src_eid);
        env.storage().instance().set(&DataKey::LastSender, &origin.sender);
        env.storage().instance().set(&DataKey::LastGuid, guid);
        env.storage().instance().set(&DataKey::LastMessage, message);
    }
}

#[contract_impl(contracttrait)]
impl OAppReceiver for HelloSpike {}
