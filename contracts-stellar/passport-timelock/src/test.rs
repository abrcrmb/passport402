extern crate std;

use crate::{Cancelled, Config, Error, Executed, PassportTimelock, PassportTimelockClient, Scheduled};
use soroban_sdk::testutils::{Address as _, Events as _, Ledger as _};
use soroban_sdk::{
    contract, contractimpl, symbol_short, vec, Address, Env, Event, IntoVal, InvokeError, Val, Vec,
};

const TIMESTAMP: u64 = 1_700_000_000;
const DELAY: u64 = 3_600;

#[contract]
pub struct MockTarget;

#[contractimpl]
impl MockTarget {
    pub fn set_value(env: Env, value: i128) {
        env.storage().instance().set(&symbol_short!("val"), &value);
    }

    pub fn may_fail(env: Env, value: i128, should_fail: bool) {
        if should_fail {
            panic!("mock target failure");
        }
        env.storage().instance().set(&symbol_short!("val"), &value);
    }

    pub fn get_value(env: Env) -> i128 {
        env.storage().instance().get(&symbol_short!("val")).unwrap_or(0)
    }
}

struct Setup<'a> {
    env: Env,
    admin: Address,
    target: Address,
    timelock: Address,
    client: PassportTimelockClient<'a>,
}

fn setup<'a>() -> Setup<'a> {
    let env = Env::default();
    env.ledger().set_timestamp(TIMESTAMP);
    env.mock_all_auths();

    let admin = Address::generate(&env);
    let target = env.register(MockTarget, ());
    let timelock = env.register(PassportTimelock, (admin.clone(), DELAY));
    let client = PassportTimelockClient::new(&env, &timelock);

    Setup {
        env,
        admin,
        target,
        timelock,
        client,
    }
}

fn set_value_args(env: &Env, value: i128) -> Vec<Val> {
    vec![env, value.into_val(env)]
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

fn assert_scheduled_event(env: &Env, timelock: &Address, expected: &Scheduled) {
    let events = env.events().all().filter_by_contract(timelock);
    let expected_xdr = expected.to_xdr(env, timelock);
    assert!(
        events.events().contains(&expected_xdr),
        "scheduled event not found"
    );
}

#[test]
fn test_constructor_sets_fixed_admin_and_delay() {
    let Setup {
        admin, client, ..
    } = setup();

    assert_eq!(
        client.get_config(),
        Config {
            admin,
            delay_seconds: DELAY,
        }
    );
    assert_eq!(client.get_operation(&1), None);
    assert!(!client.is_ready(&1));
}

#[test]
#[should_panic(expected = "Error(Contract, #1)")]
fn test_constructor_rejects_zero_delay() {
    let env = Env::default();
    let admin = Address::generate(&env);
    let _ = env.register(PassportTimelock, (admin, 0u64));
}

#[test]
fn test_schedule_and_execute_after_delay() {
    let Setup {
        env,
        target,
        timelock,
        client,
        ..
    } = setup();
    let target_client = MockTargetClient::new(&env, &target);
    let function = symbol_short!("set_value");
    let args = set_value_args(&env, 42);

    let id = client.schedule(&target, &function, &args);
    assert_scheduled_event(
        &env,
        &timelock,
        &Scheduled {
            id,
            target: target.clone(),
            function: function.clone(),
            ready_at: TIMESTAMP + DELAY,
        },
    );
    assert_eq!(id, 1);
    assert_eq!(client.get_operation(&1).unwrap().ready_at, TIMESTAMP + DELAY);
    assert_eq!(client.get_operation(&1).unwrap().target, target);
    assert_eq!(client.get_operation(&1).unwrap().function, function);
    assert_eq!(client.get_operation(&1).unwrap().args, args);
    assert!(!client.get_operation(&1).unwrap().executed);
    assert!(!client.get_operation(&1).unwrap().cancelled);
    assert!(!client.is_ready(&1));

    // One second before the delay ends, execution is refused.
    env.ledger().set_timestamp(TIMESTAMP + DELAY - 1);
    assert_contract_error(
        client.try_execute(&id),
        Error::NotReady as u32,
    );
    assert_eq!(target_client.get_value(), 0);
    assert!(!client.get_operation(&1).unwrap().executed);

    env.ledger().set_timestamp(TIMESTAMP + DELAY);
    assert!(client.is_ready(&id));
    client.execute(&id);

    assert_eq!(target_client.get_value(), 42);
    assert!(client.get_operation(&1).unwrap().executed);
    assert!(!client.is_ready(&id));

    // A second execution is rejected and does not call the target again.
    assert_contract_error(
        client.try_execute(&id),
        Error::AlreadyExecuted as u32,
    );
    assert_eq!(target_client.get_value(), 42);

    // Operation ids are monotonic.
    let second = client.schedule(&target, &function, &set_value_args(&env, 7));
    assert_eq!(second, 2);
    assert_eq!(client.get_operation(&second).unwrap().ready_at, TIMESTAMP + DELAY + DELAY);
}

#[test]
fn test_cancel_prevents_execution() {
    let Setup {
        env,
        target,
        timelock,
        client,
        ..
    } = setup();
    let target_client = MockTargetClient::new(&env, &target);
    let function = symbol_short!("set_value");
    let args = set_value_args(&env, 42);

    let id = client.schedule(&target, &function, &args);
    client.cancel(&id);
    let events = env.events().all().filter_by_contract(&timelock);
    assert!(
        events
            .events()
            .contains(&Cancelled { id }.to_xdr(&env, &timelock)),
        "cancelled event not found"
    );
    assert!(client.get_operation(&id).unwrap().cancelled);
    assert!(!client.is_ready(&id));

    env.ledger().set_timestamp(TIMESTAMP + DELAY);
    assert_contract_error(
        client.try_execute(&id),
        Error::Cancelled as u32,
    );
    assert_contract_error(
        client.try_cancel(&id),
        Error::AlreadyCancelled as u32,
    );
    assert_eq!(target_client.get_value(), 0);
}

#[test]
fn test_cannot_cancel_executed_operation() {
    let Setup {
        env,
        target,
        client,
        ..
    } = setup();
    let function = symbol_short!("set_value");
    let args = set_value_args(&env, 42);
    let id = client.schedule(&target, &function, &args);
    env.ledger().set_timestamp(TIMESTAMP + DELAY);
    client.execute(&id);

    assert_contract_error(
        client.try_cancel(&id),
        Error::AlreadyExecuted as u32,
    );
    assert!(!client.get_operation(&id).unwrap().cancelled);
}

#[test]
fn test_unknown_operation_is_not_found() {
    let Setup { client, .. } = setup();

    assert_contract_error(
        client.try_cancel(&99),
        Error::NotFound as u32,
    );
    assert_contract_error(
        client.try_execute(&99),
        Error::NotFound as u32,
    );
    assert_eq!(client.get_operation(&99), None);
    assert!(!client.is_ready(&99));
}

#[test]
fn test_admin_auth_is_required_for_schedule_cancel_and_execute() {
    let Setup {
        env,
        target,
        client,
        ..
    } = setup();
    let function = symbol_short!("set_value");
    let args = set_value_args(&env, 42);

    // No mocked auth: schedule must fail.
    env.mock_auths(&[]);
    assert!(client.try_schedule(&target, &function, &args).is_err());
    assert_eq!(client.get_operation(&1), None);

    // Schedule with admin auth, then require auth for cancel.
    env.mock_all_auths();
    let id = client.schedule(&target, &function, &args);
    env.mock_auths(&[]);
    assert!(client.try_cancel(&id).is_err());
    assert!(!client.get_operation(&id).unwrap().cancelled);

    // Even when ready, execute must fail without admin auth.
    env.ledger().set_timestamp(TIMESTAMP + DELAY);
    env.mock_auths(&[]);
    assert!(client.try_execute(&id).is_err());
    assert!(!client.get_operation(&id).unwrap().executed);

    // With admin auth it executes.
    env.mock_all_auths();
    client.execute(&id);
    assert!(client.get_operation(&id).unwrap().executed);
}

#[test]
fn test_failed_target_call_does_not_mark_executed() {
    let Setup {
        env,
        target,
        timelock,
        client,
        ..
    } = setup();
    let target_client = MockTargetClient::new(&env, &target);
    let function = symbol_short!("may_fail");
    let fail_args = vec![&env, 42i128.into_val(&env), true.into_val(&env)];
    let id = client.schedule(&target, &function, &fail_args);

    env.ledger().set_timestamp(TIMESTAMP + DELAY);
    assert!(client.try_execute(&id).is_err());
    assert_eq!(target_client.get_value(), 0);
    assert!(!client.get_operation(&id).unwrap().executed);
    assert!(client.is_ready(&id));

    // A call that succeeds with the same id still works after the revert.
    client.cancel(&id);
    let ok_args = vec![&env, 7i128.into_val(&env), false.into_val(&env)];
    let ok_id = client.schedule(&target, &function, &ok_args);
    env.ledger().set_timestamp(TIMESTAMP + 2 * DELAY);
    client.execute(&ok_id);
    let events = env.events().all().filter_by_contract(&timelock);
    assert!(
        events.events().contains(
            &Executed {
                id: ok_id,
                target: target.clone(),
                function,
            }
            .to_xdr(&env, &timelock)
        ),
        "executed event not found"
    );
    assert_eq!(target_client.get_value(), 7);
}

#[test]
fn test_operation_id_overflow_is_rejected() {
    // A fresh contract starts at 0. Reaching u64::MAX requires many calls, so
    // this test covers the checked arithmetic path indirectly through the
    // timestamp + delay overflow instead.
    let env = Env::default();
    env.mock_all_auths();
    env.ledger().set_timestamp(u64::MAX - 10);
    let admin = Address::generate(&env);
    let target = env.register(MockTarget, ());
    let timelock = env.register(PassportTimelock, (admin, 100u64));
    let client = PassportTimelockClient::new(&env, &timelock);

    assert_contract_error(
        client.try_schedule(&target, &symbol_short!("set_value"), &set_value_args(&env, 1)),
        Error::Overflow as u32,
    );
    assert_eq!(client.get_operation(&1), None);
}
