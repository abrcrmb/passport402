#![no_std]
//! PassportTimelock: Soroban timelock for Passport 402 governance calls.
//!
//! The admin is expected to be a multisig-controlled address (for example a
//! Stellar account with 2-of-3 signers and medium/high thresholds of 2). The
//! contract enforces a fixed delay between scheduling and executing an admin
//! call. The delay is set at deployment and cannot be changed without
//! redeploying, so no caller can shorten it to bypass the queue.
//!
//! Lifecycle:
//!   1. `schedule(target, function, args)` stores an operation and returns its id.
//!   2. After `delay_seconds`, `execute(id)` invokes the target once.
//!   3. Before execution, `cancel(id)` can cancel the operation.

use soroban_sdk::{
    contract, contracterror, contractevent, contractimpl, contracttype, panic_with_error, Address,
    Env, Symbol, Val, Vec,
};

/// 10 days, in ledgers (~5 second close time).
const TTL_THRESHOLD: u32 = 172_800;
/// 30 days, in ledgers.
const TTL_EXTEND_TO: u32 = 518_400;

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum Error {
    InvalidConfig = 1,
    NotFound = 2,
    NotReady = 3,
    AlreadyExecuted = 4,
    Cancelled = 5,
    AlreadyCancelled = 6,
    Overflow = 7,
}

#[contracttype]
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Config {
    pub admin: Address,
    pub delay_seconds: u64,
}

#[contracttype]
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Operation {
    pub target: Address,
    pub function: Symbol,
    pub args: Vec<Val>,
    pub ready_at: u64,
    pub executed: bool,
    pub cancelled: bool,
}

#[contracttype]
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum DataKey {
    Config,
    NextId,
    Operation(u64),
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Scheduled {
    #[topic]
    pub id: u64,
    pub target: Address,
    pub function: Symbol,
    pub ready_at: u64,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Cancelled {
    #[topic]
    pub id: u64,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Executed {
    #[topic]
    pub id: u64,
    pub target: Address,
    pub function: Symbol,
}

fn stored_config(env: &Env) -> Config {
    match env.storage().instance().get(&DataKey::Config) {
        Some(config) => config,
        None => panic_with_error!(env, Error::InvalidConfig),
    }
}

fn next_id(env: &Env) -> u64 {
    env.storage().instance().get(&DataKey::NextId).unwrap_or(0)
}

fn stored_operation(env: &Env, id: u64) -> Operation {
    match env.storage().persistent().get(&DataKey::Operation(id)) {
        Some(operation) => operation,
        None => panic_with_error!(env, Error::NotFound),
    }
}

fn extend_instance_ttl(env: &Env) {
    env.storage()
        .instance()
        .extend_ttl(TTL_THRESHOLD, TTL_EXTEND_TO);
}

fn extend_operation_ttl(env: &Env, id: u64) {
    env.storage().persistent().extend_ttl(
        &DataKey::Operation(id),
        TTL_THRESHOLD,
        TTL_EXTEND_TO,
    );
}

#[contract]
pub struct PassportTimelock;

#[contractimpl]
impl PassportTimelock {
    /// Deploy the timelock with a fixed admin and a positive delay.
    pub fn __constructor(env: Env, admin: Address, delay_seconds: u64) {
        if delay_seconds == 0 {
            panic_with_error!(&env, Error::InvalidConfig);
        }
        env.storage().instance().set(
            &DataKey::Config,
            &Config {
                admin,
                delay_seconds,
            },
        );
        env.storage().instance().set(&DataKey::NextId, &0u64);
        extend_instance_ttl(&env);
    }

    pub fn get_config(env: Env) -> Config {
        stored_config(&env)
    }

    pub fn get_operation(env: Env, id: u64) -> Option<Operation> {
        env.storage().persistent().get(&DataKey::Operation(id))
    }

    /// True when the operation exists, is still pending, and its delay elapsed.
    pub fn is_ready(env: Env, id: u64) -> bool {
        match env.storage().persistent().get::<_, Operation>(&DataKey::Operation(id)) {
            Some(operation) => {
                !operation.executed
                    && !operation.cancelled
                    && env.ledger().timestamp() >= operation.ready_at
            }
            None => false,
        }
    }

    /// Queue a call. The admin authorizes scheduling; the call data is fixed
    /// when it is queued and cannot be changed later.
    pub fn schedule(env: Env, target: Address, function: Symbol, args: Vec<Val>) -> u64 {
        let config = stored_config(&env);
        config.admin.require_auth();

        let id = match next_id(&env).checked_add(1) {
            Some(id) => id,
            None => panic_with_error!(&env, Error::Overflow),
        };
        let ready_at = match env.ledger().timestamp().checked_add(config.delay_seconds) {
            Some(ready_at) => ready_at,
            None => panic_with_error!(&env, Error::Overflow),
        };

        let operation = Operation {
            target: target.clone(),
            function: function.clone(),
            args,
            ready_at,
            executed: false,
            cancelled: false,
        };
        env.storage()
            .persistent()
            .set(&DataKey::Operation(id), &operation);
        env.storage().instance().set(&DataKey::NextId, &id);
        extend_instance_ttl(&env);
        extend_operation_ttl(&env, id);

        Scheduled {
            id,
            target,
            function,
            ready_at,
        }
        .publish(&env);

        id
    }

    /// Cancel a pending operation. An executed operation cannot be cancelled.
    pub fn cancel(env: Env, id: u64) {
        let config = stored_config(&env);
        config.admin.require_auth();

        let mut operation = stored_operation(&env, id);
        if operation.executed {
            panic_with_error!(&env, Error::AlreadyExecuted);
        }
        if operation.cancelled {
            panic_with_error!(&env, Error::AlreadyCancelled);
        }
        operation.cancelled = true;
        env.storage()
            .persistent()
            .set(&DataKey::Operation(id), &operation);
        extend_operation_ttl(&env, id);

        Cancelled { id }.publish(&env);
    }

    /// Execute a ready operation exactly once. The admin authorizes execution.
    pub fn execute(env: Env, id: u64) -> Val {
        let config = stored_config(&env);
        config.admin.require_auth();

        let mut operation = stored_operation(&env, id);
        if operation.cancelled {
            panic_with_error!(&env, Error::Cancelled);
        }
        if operation.executed {
            panic_with_error!(&env, Error::AlreadyExecuted);
        }
        if env.ledger().timestamp() < operation.ready_at {
            panic_with_error!(&env, Error::NotReady);
        }

        // Mark executed before the external call to block reentrancy. A failed
        // target call reverts the whole transaction, including this flag.
        operation.executed = true;
        env.storage()
            .persistent()
            .set(&DataKey::Operation(id), &operation);
        extend_operation_ttl(&env, id);

        let result = env.invoke_contract::<Val>(&operation.target, &operation.function, operation.args.clone());

        Executed {
            id,
            target: operation.target,
            function: operation.function,
        }
        .publish(&env);

        result
    }
}

#[cfg(test)]
mod test;
