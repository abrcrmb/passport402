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

    function test_ownerRotationFunctionsRejectDirectCalls() public {
        vm.expectRevert(PassportOwnerMultisig.NotSelf.selector);
        multisig.addOwner(carol);
        vm.expectRevert(PassportOwnerMultisig.NotSelf.selector);
        multisig.removeOwner(alice);
        vm.expectRevert(PassportOwnerMultisig.NotSelf.selector);
        multisig.setThreshold(1);
    }

    function test_ownerRotationGuards() public {
        // Two owners with threshold 2 cannot lose an owner.
        vm.prank(address(multisig));
        vm.expectRevert(PassportOwnerMultisig.BadThreshold.selector);
        multisig.removeOwner(bob);

        vm.prank(address(multisig));
        vm.expectRevert(PassportOwnerMultisig.BadThreshold.selector);
        multisig.setThreshold(0);
        vm.prank(address(multisig));
        vm.expectRevert(PassportOwnerMultisig.BadThreshold.selector);
        multisig.setThreshold(3);

        vm.prank(address(multisig));
        vm.expectRevert(PassportOwnerMultisig.BadOwners.selector);
        multisig.addOwner(address(0));
        vm.prank(address(multisig));
        vm.expectRevert(PassportOwnerMultisig.BadOwners.selector);
        multisig.addOwner(alice);
        vm.prank(address(multisig));
        vm.expectRevert(PassportOwnerMultisig.BadOwners.selector);
        multisig.removeOwner(carol);
    }

    function test_ownerRotationErrorRevertsInsideExecuteAndKeepsState() public {
        // Removing one of two owners with threshold 2 must fail inside execute.
        bytes memory removeData = abi.encodeCall(PassportOwnerMultisig.removeOwner, (bob));
        vm.prank(alice);
        uint256 id = multisig.propose(address(multisig), 0, removeData);
        vm.prank(bob);
        multisig.confirm(id);

        vm.prank(alice);
        vm.expectRevert();
        multisig.execute(id);

        assertEq(multisig.owners().length, 2);
        assertTrue(multisig.isOwner(alice));
        assertTrue(multisig.isOwner(bob));
        (,,,, bool executed) = multisig.transactions(id);
        assertFalse(executed);

        // Adding an existing owner must also fail inside execute.
        bytes memory addData = abi.encodeCall(PassportOwnerMultisig.addOwner, (alice));
        vm.prank(alice);
        uint256 addId = multisig.propose(address(multisig), 0, addData);
        vm.prank(bob);
        multisig.confirm(addId);

        vm.prank(alice);
        vm.expectRevert();
        multisig.execute(addId);

        assertEq(multisig.owners().length, 2);
        (,,,, bool addExecuted) = multisig.transactions(addId);
        assertFalse(addExecuted);
    }

    function test_ownerRotationThroughConfirmedSelfCalls() public {
        // 1. Add carol with a 2-of-2 self-call proposal.
        bytes memory addData = abi.encodeCall(PassportOwnerMultisig.addOwner, (carol));
        vm.prank(alice);
        uint256 addId = multisig.propose(address(multisig), 0, addData);
        vm.prank(bob);
        multisig.confirm(addId);
        vm.prank(alice);
        multisig.execute(addId);
        assertEq(multisig.owners().length, 3);
        assertTrue(multisig.isOwner(carol));
        assertEq(multisig.threshold(), 2);

        // 2. Remove alice; two owners remain and meet threshold 2.
        bytes memory removeData = abi.encodeCall(PassportOwnerMultisig.removeOwner, (alice));
        vm.prank(bob);
        uint256 removeId = multisig.propose(address(multisig), 0, removeData);
        vm.prank(carol);
        multisig.confirm(removeId);
        vm.prank(bob);
        multisig.execute(removeId);
        address[] memory ownersAfterRemove = multisig.owners();
        assertEq(ownersAfterRemove.length, 2);
        assertFalse(multisig.isOwner(alice));
        assertTrue(multisig.isOwner(bob));
        assertTrue(multisig.isOwner(carol));
        bool hasBob = false;
        bool hasCarol = false;
        for (uint256 i = 0; i < ownersAfterRemove.length; i++) {
            if (ownersAfterRemove[i] == bob) hasBob = true;
            if (ownersAfterRemove[i] == carol) hasCarol = true;
            assertTrue(ownersAfterRemove[i] != alice);
        }
        assertTrue(hasBob);
        assertTrue(hasCarol);
        vm.prank(alice);
        vm.expectRevert(PassportOwnerMultisig.NotOwner.selector);
        multisig.propose(address(router), 0, abi.encodeCall(PassportRouter.pause, ()));

        // 3. Lower the threshold to 1 with the new owners.
        bytes memory thresholdData = abi.encodeCall(PassportOwnerMultisig.setThreshold, (1));
        vm.prank(bob);
        uint256 thresholdId = multisig.propose(address(multisig), 0, thresholdData);
        vm.prank(carol);
        multisig.confirm(thresholdId);
        vm.prank(carol);
        multisig.execute(thresholdId);
        assertEq(multisig.threshold(), 1);

        // 4. With threshold 1, one owner can remove the other owner.
        bytes memory removeBobData = abi.encodeCall(PassportOwnerMultisig.removeOwner, (bob));
        vm.prank(carol);
        uint256 removeBobId = multisig.propose(address(multisig), 0, removeBobData);
        vm.prank(carol);
        multisig.execute(removeBobId);
        assertEq(multisig.owners().length, 1);
        assertFalse(multisig.isOwner(bob));
        assertTrue(multisig.isOwner(carol));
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
