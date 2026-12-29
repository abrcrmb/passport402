// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {TimelockController} from "@openzeppelin/contracts/governance/TimelockController.sol";
import {Safe} from "safe-smart-account/contracts/Safe.sol";
import {SafeProxyFactory} from "safe-smart-account/contracts/proxies/SafeProxyFactory.sol";
import {SafeProxy} from "safe-smart-account/contracts/proxies/SafeProxy.sol";
import {Enum} from "safe-smart-account/contracts/libraries/Enum.sol";
import {PassportRouter} from "../src/PassportRouter.sol";
import {MockEndpointV2} from "./mocks/MockEndpointV2.sol";
import {MockUSDC} from "./mocks/MockUSDC.sol";

/// @notice Local-only tests for the Safe 2-of-3 + OpenZeppelin timelock flow.
/// Deploys real Safe contracts from the installed safe-smart-account package
/// and the OZ TimelockController; no RPC or live deployment is used.
contract GovernanceTimelockTest is Test {
    uint32 constant STELLAR_EID = 40600;
    bytes32 constant STELLAR_PEER = 0x706761d351d90a6a7baf2d99e72a057bff4be767ea8d857c4a269ea066829ef2;
    bytes constant OPTIONS = hex"0003010011010000000000000000000000000bebc200";
    uint256 constant DELAY = 1 days;

    Safe safe;
    TimelockController timelock;
    PassportRouter router;
    MockEndpointV2 endpoint;
    MockUSDC usdc;

    address alice;
    uint256 aliceKey;
    address bob;
    uint256 bobKey;
    address carol;
    uint256 carolKey;
    address stranger;

    function setUp() public {
        (alice, aliceKey) = makeAddrAndKey("alice");
        (bob, bobKey) = makeAddrAndKey("bob");
        (carol, carolKey) = makeAddrAndKey("carol");
        stranger = makeAddr("stranger");

        safe = _deploySafe2of3(alice, bob, carol);
        timelock = new TimelockController(DELAY, _single(safe), _single(safe), address(0));

        usdc = new MockUSDC();
        endpoint = new MockEndpointV2(40231);
        router = new PassportRouter(
            address(timelock), address(endpoint), address(usdc), STELLAR_EID, STELLAR_PEER, OPTIONS
        );
    }

    function _single(Safe account) internal pure returns (address[] memory list) {
        list = new address[](1);
        list[0] = address(account);
    }

    function _deploySafe2of3(address owner1, address owner2, address owner3) internal returns (Safe) {
        Safe singleton = new Safe();
        SafeProxyFactory factory = new SafeProxyFactory();
        address[] memory owners = new address[](3);
        owners[0] = owner1;
        owners[1] = owner2;
        owners[2] = owner3;
        bytes memory initializer = abi.encodeWithSignature(
            "setup(address[],uint256,address,bytes,address,address,uint256,address)",
            owners,
            2,
            address(0),
            bytes(""),
            address(0),
            address(0),
            0,
            payable(address(0))
        );
        SafeProxy proxy = factory.createProxyWithNonce(address(singleton), initializer, 0);
        return Safe(payable(address(proxy)));
    }

    function _sign(uint256 key, bytes32 txHash) internal returns (bytes memory) {
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(key, txHash);
        return abi.encodePacked(r, s, v);
    }

    function _execSafe(address signer1, uint256 key1, address signer2, uint256 key2, address to, bytes memory data)
        internal
    {
        bytes32 txHash = safe.getTransactionHash(
            to, 0, data, Enum.Operation.Call, 0, 0, 0, address(0), address(0), safe.nonce()
        );
        // Safe requires owner signatures in strictly ascending address order.
        bytes memory signatures = signer1 < signer2
            ? abi.encodePacked(_sign(key1, txHash), _sign(key2, txHash))
            : abi.encodePacked(_sign(key2, txHash), _sign(key1, txHash));
        safe.execTransaction(
            to, 0, data, Enum.Operation.Call, 0, 0, 0, address(0), payable(address(0)), signatures
        );
    }

    function _pauseData() internal view returns (bytes memory) {
        return abi.encodeCall(PassportRouter.pause, ());
    }

    function _scheduleData() internal view returns (bytes memory) {
        return abi.encodeCall(
            TimelockController.schedule,
            (address(router), 0, _pauseData(), bytes32(0), bytes32(uint256(1)), DELAY)
        );
    }

    function test_safeIsTwoOfThree() public {
        assertEq(safe.getThreshold(), 2);
        address[] memory owners = safe.getOwners();
        assertEq(owners.length, 3);
        assertTrue(safe.isOwner(alice));
        assertTrue(safe.isOwner(bob));
        assertTrue(safe.isOwner(carol));
        assertFalse(safe.isOwner(stranger));
    }

    function test_oneSignatureCannotExecuteSafeTransaction() public {
        bytes memory data = _pauseData();
        bytes32 txHash = safe.getTransactionHash(
            address(router), 0, data, Enum.Operation.Call, 0, 0, 0, address(0), address(0), safe.nonce()
        );
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(aliceKey, txHash);
        bytes memory signatures = abi.encodePacked(r, s, v);

        vm.expectRevert("GS020");
        safe.execTransaction(
            address(router), 0, data, Enum.Operation.Call, 0, 0, 0, address(0), payable(address(0)), signatures
        );
        assertEq(safe.nonce(), 0);
    }

    function test_safeRolesAndTimelockConfiguration() public {
        assertEq(timelock.getMinDelay(), DELAY);
        assertTrue(timelock.hasRole(timelock.PROPOSER_ROLE(), address(safe)));
        assertTrue(timelock.hasRole(timelock.CANCELLER_ROLE(), address(safe)));
        assertTrue(timelock.hasRole(timelock.EXECUTOR_ROLE(), address(safe)));
        assertFalse(timelock.hasRole(timelock.DEFAULT_ADMIN_ROLE(), address(safe)));
        assertFalse(timelock.hasRole(timelock.DEFAULT_ADMIN_ROLE(), address(this)));
        assertTrue(timelock.hasRole(timelock.DEFAULT_ADMIN_ROLE(), address(timelock)));
        assertEq(router.owner(), address(timelock));
    }

    function test_directCallerCannotScheduleOrExecute() public {
        vm.prank(stranger);
        vm.expectRevert();
        timelock.schedule(
            address(router), 0, _pauseData(), bytes32(0), bytes32(uint256(1)), DELAY
        );

        // The timelock is the router owner; the old/deployer address has no power.
        vm.prank(stranger);
        vm.expectRevert(PassportRouter.NotOwner.selector);
        router.pause();
    }

    function test_safeSchedulesAndExecutesTimelockOperation() public {
        // 1. Safe 2-of-3 (any two owners) schedules router.pause() on the timelock.
        _execSafe(alice, aliceKey, bob, bobKey, address(timelock), _scheduleData());

        bytes32 opId = timelock.hashOperation(
            address(router), 0, _pauseData(), bytes32(0), bytes32(uint256(1))
        );
        assertTrue(timelock.isOperationPending(opId));
        assertFalse(timelock.isOperationReady(opId));
        assertFalse(router.paused());

        // 2. Before the delay, even the Safe executor cannot execute.
        bytes memory executeData = abi.encodeCall(TimelockController.execute, (address(router), 0, _pauseData(), bytes32(0), bytes32(uint256(1))));
        vm.prank(address(safe));
        vm.expectRevert();
        timelock.execute(address(router), 0, _pauseData(), bytes32(0), bytes32(uint256(1)));

        // 3. After the delay, two Safe owners execute through the timelock.
        vm.warp(block.timestamp + DELAY);
        assertTrue(timelock.isOperationReady(opId));
        _execSafe(alice, aliceKey, carol, carolKey, address(timelock), executeData);

        assertTrue(router.paused());
        assertTrue(timelock.isOperationDone(opId));
        assertFalse(timelock.isOperationReady(opId));
        assertEq(safe.nonce(), 2);
    }

    function test_safeCanCancelScheduledOperation() public {
        _execSafe(alice, aliceKey, bob, bobKey, address(timelock), _scheduleData());
        bytes32 opId = timelock.hashOperation(
            address(router), 0, _pauseData(), bytes32(0), bytes32(uint256(1))
        );
        assertTrue(timelock.isOperationPending(opId));

        bytes memory cancelData = abi.encodeCall(TimelockController.cancel, (opId));
        _execSafe(bob, bobKey, carol, carolKey, address(timelock), cancelData);
        assertFalse(timelock.isOperationPending(opId));
        assertFalse(timelock.isOperation(opId));
    }

    function test_nonOwnerSignatureCannotExecuteSafeTransaction() public {
        bytes memory data = _pauseData();
        bytes32 txHash = safe.getTransactionHash(
            address(router), 0, data, Enum.Operation.Call, 0, 0, 0, address(0), address(0), safe.nonce()
        );
        (uint8 v1, bytes32 r1, bytes32 s1) = vm.sign(aliceKey, txHash);
        (uint8 v2, bytes32 r2, bytes32 s2) = vm.sign(strangerKey(), txHash);
        address signer1 = alice;
        address signer2 = vm.addr(strangerKey());
        bytes memory signatures = signer1 < signer2
            ? abi.encodePacked(r1, s1, v1, r2, s2, v2)
            : abi.encodePacked(r2, s2, v2, r1, s1, v1);

        vm.expectRevert("GS026");
        safe.execTransaction(
            address(router), 0, data, Enum.Operation.Call, 0, 0, 0, address(0), payable(address(0)), signatures
        );
    }

    function strangerKey() internal pure returns (uint256) {
        return uint256(keccak256("stranger key"));
    }
}
