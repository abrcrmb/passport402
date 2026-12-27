// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {PassportOwnerMultisig} from "../src/PassportOwnerMultisig.sol";
import {PassportRouter} from "../src/PassportRouter.sol";
import {MockEndpointV2} from "./mocks/MockEndpointV2.sol";
import {MockUSDC} from "./mocks/MockUSDC.sol";

contract PassportOwnerMultisigTest is Test {
    uint32 constant STELLAR_EID = 40600;
    bytes32 constant STELLAR_PEER = 0x706761d351d90a6a7baf2d99e72a057bff4be767ea8d857c4a269ea066829ef2;
    bytes constant OPTIONS = hex"000301001101000000000000000000000000000bebc200";

    PassportOwnerMultisig multisig;
    PassportRouter router;
    MockEndpointV2 endpoint;
    MockUSDC usdc;

    address alice;
    address bob;
    address carol;

    function setUp() public {
        alice = makeAddr("alice");
        bob = makeAddr("bob");
        carol = makeAddr("carol");

        address[] memory owners = new address[](2);
        owners[0] = alice;
        owners[1] = bob;
        multisig = new PassportOwnerMultisig(owners, 2);

        usdc = new MockUSDC();
        endpoint = new MockEndpointV2(40231);
        router =
            new PassportRouter(address(multisig), address(endpoint), address(usdc), STELLAR_EID, STELLAR_PEER, OPTIONS);
        vm.deal(address(multisig), 1 ether);
    }

    function test_constructorSetsOwnersAndThreshold() public {
        address[] memory owners = multisig.owners();
        assertEq(owners.length, 2);
        assertEq(owners[0], alice);
        assertEq(owners[1], bob);
        assertEq(multisig.threshold(), 2);
        assertTrue(multisig.isOwner(alice));
        assertTrue(multisig.isOwner(bob));
        assertFalse(multisig.isOwner(carol));
    }

    function test_constructorGuards() public {
        address[] memory empty = new address[](0);
        vm.expectRevert(PassportOwnerMultisig.BadOwners.selector);
        new PassportOwnerMultisig(empty, 1);

        address[] memory withZero = new address[](2);
        withZero[0] = alice;
        vm.expectRevert(PassportOwnerMultisig.BadOwners.selector);
        new PassportOwnerMultisig(withZero, 1);

        address[] memory duplicate = new address[](2);
        duplicate[0] = alice;
        duplicate[1] = alice;
        vm.expectRevert(PassportOwnerMultisig.BadOwners.selector);
        new PassportOwnerMultisig(duplicate, 1);

        address[] memory one = new address[](1);
        one[0] = alice;
        vm.expectRevert(PassportOwnerMultisig.BadThreshold.selector);
        new PassportOwnerMultisig(one, 0);
        vm.expectRevert(PassportOwnerMultisig.BadThreshold.selector);
        new PassportOwnerMultisig(one, 2);
    }

    function test_onlyOwnersCanProposeConfirmExecute() public {
        vm.startPrank(carol);
        vm.expectRevert(PassportOwnerMultisig.NotOwner.selector);
        multisig.propose(address(router), 0, abi.encodeCall(PassportRouter.pause, ()));
        vm.expectRevert(PassportOwnerMultisig.NotOwner.selector);
        multisig.confirm(1);
        vm.expectRevert(PassportOwnerMultisig.NotOwner.selector);
        multisig.execute(1);
        vm.stopPrank();
    }

    function test_twoOfTwoOwnersCanPauseRouter() public {
        assertFalse(router.paused());

        bytes memory data = abi.encodeCall(PassportRouter.pause, ());
        vm.expectEmit(true, true, true, true, address(multisig));
        emit PassportOwnerMultisig.Proposed(1, alice, address(router), 0, data);
        vm.prank(alice);
        uint256 id = multisig.propose(address(router), 0, data);
        assertEq(id, 1);
        assertEq(multisig.nextId(), 2);
        (address target, uint256 value, bytes memory stored, uint256 confirmations, bool executed) =
            multisig.transactions(id);
        assertEq(target, address(router));
        assertEq(value, 0);
        assertEq(stored, data);
        assertEq(confirmations, 1);
        assertFalse(executed);

        // One confirmation is not enough.
        vm.prank(alice);
        vm.expectRevert(PassportOwnerMultisig.ThresholdNotMet.selector);
        multisig.execute(id);

        // The same owner cannot confirm twice.
        vm.prank(alice);
        vm.expectRevert(PassportOwnerMultisig.AlreadyConfirmed.selector);
        multisig.confirm(id);

        // Second owner confirms, then any owner can execute.
        vm.prank(bob);
        multisig.confirm(id);
        (,,, uint256 confirmationsAfter, bool executedAfter) = multisig.transactions(id);
        assertEq(confirmationsAfter, 2);
        assertFalse(executedAfter);

        vm.prank(alice);
        multisig.execute(id);
        assertTrue(router.paused());
        (,,,, bool executedAfterExecute) = multisig.transactions(id);
        assertTrue(executedAfterExecute);

        // No replay.
        vm.prank(alice);
        vm.expectRevert(PassportOwnerMultisig.AlreadyExecuted.selector);
        multisig.execute(id);
        vm.prank(bob);
        vm.expectRevert(PassportOwnerMultisig.AlreadyExecuted.selector);
        multisig.confirm(id);
    }

    function test_unknownTransactionReverts() public {
        vm.prank(alice);
        vm.expectRevert(PassportOwnerMultisig.UnknownTransaction.selector);
        multisig.confirm(99);
        vm.prank(alice);
        vm.expectRevert(PassportOwnerMultisig.UnknownTransaction.selector);
        multisig.execute(99);
    }

    function test_failedCallRevertsAndDoesNotMarkExecuted() public {
        // Router.transferOwnership(address(0)) reverts ZeroAddress.
        bytes memory data = abi.encodeCall(PassportRouter.transferOwnership, (address(0)));
        vm.prank(alice);
        uint256 id = multisig.propose(address(router), 0, data);
        vm.prank(bob);
        multisig.confirm(id);

        vm.prank(alice);
        vm.expectRevert();
        multisig.execute(id);
        (,,,, bool executedAfterFailure) = multisig.transactions(id);
        assertFalse(executedAfterFailure);
        assertEq(router.owner(), address(multisig));
    }

    function test_routerOwnerIsMultisigAndOldOwnerHasNoPower() public {
        assertEq(router.owner(), address(multisig));
        vm.prank(alice);
        vm.expectRevert(PassportRouter.NotOwner.selector);
        router.pause();
        vm.prank(carol);
        vm.expectRevert(PassportRouter.NotOwner.selector);
        router.withdrawGas(carol, 1);
    }
}
