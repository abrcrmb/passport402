// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {stdJson} from "forge-std/StdJson.sol";
import {PassportRouter} from "../src/PassportRouter.sol";
import {MockEndpointV2} from "./mocks/MockEndpointV2.sol";
import {MockUSDC} from "./mocks/MockUSDC.sol";
import {EvilUSDC} from "./mocks/EvilUSDC.sol";

contract PassportRouterTest is Test {
    using stdJson for string;

    // Arbitrum Sepolia EID from the LayerZero registry.
    uint32 constant ARB_EID = 40231;
    // Stellar testnet EID from the LayerZero registry.
    uint32 constant STELLAR_EID = 40600;
    // Stellar contract ID as a 32-byte peer (same value as spike S2).
    bytes32 constant STELLAR_PEER = 0x706761d351d90a6a7baf2d99e72a057bff4be767ea8d857c4a269ea066829ef2;
    // Type-3 options for lzReceive with 500,000 gas (proven in S2).
    bytes constant OPTIONS = hex"0003010011010000000000000000000000000007a120";

    uint256 constant FEE = 20197645951934; // 0.0000201976 ETH, quoted in S2
    uint256 constant FLOAT = 0.01 ether;
    uint64 constant AMOUNT6 = 250000; // 0.25 USDC
    uint64 constant AGENT_BALANCE = 1000e6;

    bytes32 constant INV1 = bytes32(uint256(1));
    bytes32 constant INV2 = bytes32(uint256(2));
    bytes32 constant GUID = bytes32(uint256(0x1234));

    string constant SELLER = "GAAZI4TCR3TY5OJHCTJC2A4QSY6CJWJH5IAJTGKIN2ER7LBNVKOCCWN7";
    string constant GOLDEN_PATH = "../packages/sdk/src/codec.golden.json";

    PassportRouter router;
    MockEndpointV2 endpoint;
    MockUSDC usdc;

    address agent;
    address bob;

    function setUp() public {
        agent = makeAddr("agent");
        bob = makeAddr("bob");

        usdc = new MockUSDC();
        endpoint = new MockEndpointV2(ARB_EID);
        endpoint.setNativeFee(FEE);

        router = new PassportRouter(address(this), address(endpoint), address(usdc), STELLAR_EID, STELLAR_PEER, OPTIONS);

        vm.deal(address(this), 100 ether);
        router.fundGas{value: FLOAT}();

        usdc.mint(agent, AGENT_BALANCE);
        vm.prank(agent);
        usdc.approve(address(router), type(uint256).max);
    }

    // 1. pay pulls the exact amount, marks the invoice used and sends one message.
    function test_pay_pullsUsdcMarksUsedEmitsAndSends() public {
        endpoint.setNextGuid(GUID);

        vm.expectEmit(true, true, false, true, address(router));
        emit PassportRouter.InvoicePaid(INV1, agent, SELLER, AMOUNT6, GUID);

        vm.prank(agent);
        router.pay(INV1, SELLER, AMOUNT6);

        assertTrue(router.used(INV1));
        (address recordedPayer, uint64 recordedAmount, bool recordedRefunded) = router.payments(INV1);
        assertEq(recordedPayer, agent);
        assertEq(recordedAmount, AMOUNT6);
        assertFalse(recordedRefunded);
        assertEq(router.paidAt(INV1), block.timestamp);
        assertEq(usdc.balanceOf(agent), AGENT_BALANCE - AMOUNT6);
        assertEq(usdc.balanceOf(address(router)), AMOUNT6);
        assertEq(router.usdcCollected(), AMOUNT6);
        assertEq(agent.balance, 0, "agent needs no ETH");

        assertEq(endpoint.sendCount(), 1);
        assertEq(endpoint.lastDstEid(), STELLAR_EID);
        assertEq(endpoint.lastReceiver(), STELLAR_PEER);
        assertEq(endpoint.lastOptions(), OPTIONS);
        assertFalse(endpoint.lastPayInLzToken());
        assertEq(endpoint.lastValue(), FEE);
        assertEq(endpoint.lastRefundAddress(), address(router));
        assertEq(address(endpoint).balance, FEE);
        assertEq(router.ethFloat(), FLOAT - FEE);

        bytes memory message = endpoint.lastMessage();
        assertEq(message.length, 62 + bytes(SELLER).length);
        assertEq(uint256(uint8(message[0])), 1);
        assertEq(uint256(uint8(message[33])), bytes(SELLER).length);
        // Last 20 bytes are the payer (agent).
        bytes20 payerBytes = bytes20(agent);
        for (uint256 i = 0; i < 20; i++) {
            assertEq(message[42 + bytes(SELLER).length + i], payerBytes[i]);
        }
    }

    // 2. A second pay for the same invoice reverts InvoiceUsed and sends no message.
    function test_pay_secondUseRevertsInvoiceUsed() public {
        vm.prank(agent);
        router.pay(INV1, SELLER, AMOUNT6);

        vm.expectRevert(PassportRouter.InvoiceUsed.selector);
        vm.prank(agent);
        router.pay(INV1, SELLER, AMOUNT6);

        assertEq(endpoint.sendCount(), 1);
        assertEq(usdc.balanceOf(agent), AGENT_BALANCE - AMOUNT6);
    }

    // 3. Bad inputs revert and move no funds.
    function test_pay_revertsOnZeroInvoice() public {
        vm.expectRevert(PassportRouter.ZeroInvoice.selector);
        vm.prank(agent);
        router.pay(bytes32(0), SELLER, AMOUNT6);

        assertEq(endpoint.sendCount(), 0);
        assertEq(usdc.balanceOf(agent), AGENT_BALANCE);
    }

    function test_pay_revertsOnZeroAmount() public {
        vm.expectRevert(PassportRouter.BadAmount.selector);
        vm.prank(agent);
        router.pay(INV1, SELLER, 0);

        assertEq(endpoint.sendCount(), 0);
        assertEq(usdc.balanceOf(agent), AGENT_BALANCE);
    }

    function test_pay_revertsOnBadSeller() public {
        vm.expectRevert(PassportRouter.BadSeller.selector);
        vm.prank(agent);
        router.pay(INV1, "", AMOUNT6);

        string memory seller65 = "GAAZI4TCR3TY5OJHCTJC2A4QSY6CJWJH5IAJTGKIN2ER7LBNVKOCCWN7123456789";
        assertEq(bytes(seller65).length, 65);
        vm.expectRevert(PassportRouter.BadSeller.selector);
        vm.prank(agent);
        router.pay(INV1, seller65, AMOUNT6);

        assertEq(endpoint.sendCount(), 0);
        assertFalse(router.used(INV1));
        assertEq(usdc.balanceOf(agent), AGENT_BALANCE);
    }

    function test_pay_acceptsMaxSellerLen64() public {
        string memory seller64 = "GAAZI4TCR3TY5OJHCTJC2A4QSY6CJWJH5IAJTGKIN2ER7LBNVKOCCWN712345678";
        assertEq(bytes(seller64).length, 64);

        vm.prank(agent);
        router.pay(INV1, seller64, AMOUNT6);

        assertEq(endpoint.sendCount(), 1);
        assertEq(endpoint.lastMessage().length, 62 + 64);
    }

    function test_pay_revertsWhenPaused() public {
        router.pause();
        assertTrue(router.paused());

        vm.expectRevert(PassportRouter.Paused.selector);
        vm.prank(agent);
        router.pay(INV1, SELLER, AMOUNT6);

        assertEq(endpoint.sendCount(), 0);
        assertFalse(router.used(INV1));
        assertEq(usdc.balanceOf(agent), AGENT_BALANCE);

        router.unpause();
        assertFalse(router.paused());

        vm.prank(agent);
        router.pay(INV1, SELLER, AMOUNT6);
        assertEq(endpoint.sendCount(), 1);
    }

    function test_pay_revertsWhenPeerNotSet() public {
        // Deploy with a valid EID and no peer.
        PassportRouter fresh =
            new PassportRouter(address(this), address(endpoint), address(usdc), STELLAR_EID, bytes32(0), OPTIONS);
        vm.deal(address(this), 1 ether);
        fresh.fundGas{value: FLOAT}();

        vm.prank(agent);
        usdc.approve(address(fresh), type(uint256).max);

        vm.expectRevert(PassportRouter.PeerNotSet.selector);
        vm.prank(agent);
        fresh.pay(INV1, SELLER, AMOUNT6);

        assertFalse(fresh.used(INV1));
        assertEq(usdc.balanceOf(agent), AGENT_BALANCE);
    }

    function test_pay_revertsWhenTransferFails() public {
        address noApproval = makeAddr("noApproval");
        usdc.mint(noApproval, AGENT_BALANCE);
        // No approve call on purpose.

        vm.expectRevert();
        vm.prank(noApproval);
        router.pay(INV1, SELLER, AMOUNT6);

        assertFalse(router.used(INV1));
        assertEq(endpoint.sendCount(), 0);
        assertEq(usdc.balanceOf(noApproval), AGENT_BALANCE);
    }

    // 4. The encoded message equals the shared golden vector.
    function test_messageMatchesGoldenVector() public {
        string memory json = vm.readFile(GOLDEN_PATH);

        uint256 goldenVersion = json.readUint(".version");
        bytes32 goldenInvoice = json.readBytes32(".invoiceId");
        string memory goldenSeller = json.readString(".stellarSeller");
        uint64 goldenAmount6 = uint64(json.readUint(".amount6"));
        address goldenPayer = json.readAddress(".payer");
        bytes memory goldenHex = json.readBytes(".messageHex");

        assertEq(goldenVersion, 1);
        assertEq(goldenHex.length, 118);
        assertEq(goldenHex.length, 62 + bytes(goldenSeller).length);
        assertEq(uint256(uint8(goldenHex[0])), 1);

        usdc.mint(goldenPayer, 1e6);
        vm.prank(goldenPayer);
        usdc.approve(address(router), type(uint256).max);

        vm.prank(goldenPayer);
        router.pay(goldenInvoice, goldenSeller, goldenAmount6);

        bytes memory message = endpoint.lastMessage();
        assertEq(message.length, goldenHex.length);
        assertEq(message, goldenHex);
        assertTrue(router.used(goldenInvoice));
    }

    // 5. Low ETH float, fee payment and refund handling.
    function test_pay_revertsLowGasFloat() public {
        PassportRouter poor =
            new PassportRouter(address(this), address(endpoint), address(usdc), STELLAR_EID, STELLAR_PEER, OPTIONS);
        vm.deal(address(this), 1 ether);
        poor.fundGas{value: FEE - 1}();

        vm.prank(agent);
        usdc.approve(address(poor), type(uint256).max);

        vm.expectRevert(PassportRouter.LowGasFloat.selector);
        vm.prank(agent);
        poor.pay(INV1, SELLER, AMOUNT6);

        assertFalse(poor.used(INV1));
        assertEq(usdc.balanceOf(agent), AGENT_BALANCE);
        assertEq(endpoint.sendCount(), 0);
    }

    function test_pay_feePaidFromFloatAndRefundReturnedToRouter() public {
        uint256 refund = FEE / 2;
        endpoint.setRefundAmount(refund);

        uint256 routerBefore = address(router).balance;
        uint256 endpointBefore = address(endpoint).balance;

        vm.prank(agent);
        router.pay(INV1, SELLER, AMOUNT6);

        assertEq(endpoint.lastValue(), FEE);
        assertEq(address(endpoint).balance, endpointBefore + FEE - refund);
        assertEq(address(router).balance, routerBefore - FEE + refund);
        assertEq(router.ethFloat(), routerBefore - FEE + refund);
    }

    function test_pay_buyerPaysFeeAndExcessIsRefunded() public {
        vm.deal(agent, 0.01 ether);
        uint256 floatBefore = router.ethFloat();
        uint256 agentBefore = agent.balance;

        vm.prank(agent);
        router.pay{value: FEE + 12_345}(INV1, SELLER, AMOUNT6);

        assertEq(router.ethFloat(), floatBefore);
        assertEq(agent.balance, agentBefore - FEE);
        assertEq(endpoint.lastValue(), FEE);
        assertEq(endpoint.sendCount(), 1);
        assertEq(router.usdcCollected(), AMOUNT6);
        assertTrue(router.used(INV1));
    }

    function test_pay_buyerCanPayFeeWhenFloatIsEmpty() public {
        PassportRouter poor =
            new PassportRouter(address(this), address(endpoint), address(usdc), STELLAR_EID, STELLAR_PEER, OPTIONS);
        vm.deal(agent, 0.01 ether);
        vm.prank(agent);
        usdc.approve(address(poor), type(uint256).max);

        vm.prank(agent);
        poor.pay{value: FEE}(INV1, SELLER, AMOUNT6);

        assertEq(poor.ethFloat(), 0);
        assertEq(poor.usdcCollected(), AMOUNT6);
        assertTrue(poor.used(INV1));
        assertEq(endpoint.sendCount(), 1);
    }

    function test_pay_buyerFeeRefundWithEndpointRefund() public {
        uint256 endpointRefund = FEE / 2;
        endpoint.setRefundAmount(endpointRefund);
        vm.deal(agent, 0.01 ether);
        uint256 floatBefore = router.ethFloat();
        uint256 agentBefore = agent.balance;

        vm.prank(agent);
        router.pay{value: FEE + 777}(INV1, SELLER, AMOUNT6);

        // Buyer gets the excess back now; the endpoint refund goes to the router.
        assertEq(agent.balance, agentBefore - FEE);
        assertEq(router.ethFloat(), floatBefore + endpointRefund);
        assertEq(endpoint.lastValue(), FEE);
        assertTrue(router.used(INV1));
    }

    function test_pay_revertsWhenFeeValueIsTooLow() public {
        vm.deal(agent, 0.01 ether);

        vm.expectRevert(abi.encodeWithSelector(PassportRouter.InsufficientLayerZeroFee.selector, FEE - 1, FEE));
        vm.prank(agent);
        router.pay{value: FEE - 1}(INV1, SELLER, AMOUNT6);

        assertFalse(router.used(INV1));
        assertEq(usdc.balanceOf(agent), AGENT_BALANCE);
        assertEq(endpoint.sendCount(), 0);
    }

    function test_pay_oneWeiDoesNotSkipFloatCheck() public {
        vm.deal(agent, 1);
        uint256 floatBefore = router.ethFloat();

        vm.expectRevert(abi.encodeWithSelector(PassportRouter.InsufficientLayerZeroFee.selector, 1, FEE));
        vm.prank(agent);
        router.pay{value: 1}(INV1, SELLER, AMOUNT6);

        assertFalse(router.used(INV1));
        assertEq(router.ethFloat(), floatBefore);
        assertEq(endpoint.sendCount(), 0);
    }

    function test_pay_rejectsZeroQuotedFee() public {
        endpoint.setNativeFee(0);
        vm.deal(agent, 1);

        vm.expectRevert(PassportRouter.ZeroFee.selector);
        vm.prank(agent);
        router.pay(INV1, SELLER, AMOUNT6);

        vm.expectRevert(PassportRouter.ZeroFee.selector);
        vm.prank(agent);
        router.pay{value: 1}(INV1, SELLER, AMOUNT6);

        assertFalse(router.used(INV1));
        assertEq(endpoint.sendCount(), 0);
        assertEq(usdc.balanceOf(agent), AGENT_BALANCE);
    }

    // 6. quotePay returns the endpoint fee.
    function test_quotePay_matchesEndpointFee() public {
        assertEq(router.quotePay(INV1, SELLER, AMOUNT6), FEE);

        endpoint.setNativeFee(123456789);
        assertEq(router.quotePay(INV1, SELLER, AMOUNT6), 123456789);
    }

    // 7. Owner setters work; non-owner reverts NotOwner.
    function test_ownerSetters() public {
        bytes32 newPeer = bytes32(uint256(0xabcd));

        vm.expectEmit(false, false, false, true, address(router));
        emit PassportRouter.PeerSet(STELLAR_EID, newPeer);
        router.setPeer(STELLAR_EID, newPeer);
        assertEq(router.stellarEid(), STELLAR_EID);
        assertEq(router.stellarPeer(), newPeer);

        vm.expectRevert(PassportRouter.BadEid.selector);
        router.setPeer(0, newPeer);
        vm.expectRevert(PassportRouter.PeerNotSet.selector);
        router.setPeer(STELLAR_EID, bytes32(0));

        bytes memory newOptions = hex"000301001101000000000000000000000000000f4240";
        vm.expectEmit(false, false, false, true, address(router));
        emit PassportRouter.OptionsSet(newOptions);
        router.setOptions(newOptions);
        assertEq(router.options(), newOptions);

        vm.expectRevert(PassportRouter.BadOptions.selector);
        router.setOptions("");

        vm.expectEmit(false, false, false, true, address(router));
        emit PassportRouter.RouterPaused();
        router.pause();
        assertTrue(router.paused());

        vm.expectEmit(false, false, false, true, address(router));
        emit PassportRouter.RouterUnpaused();
        router.unpause();
        assertFalse(router.paused());

        vm.deal(bob, 1 ether);
        vm.expectEmit(true, false, false, true, address(router));
        emit PassportRouter.GasFunded(bob, 0.002 ether);
        vm.prank(bob);
        router.fundGas{value: 0.002 ether}();

        vm.expectRevert(PassportRouter.BadAmount.selector);
        router.fundGas();
    }

    function test_nonOwnerCannotCallOwnerFunctions() public {
        vm.startPrank(bob);

        vm.expectRevert(PassportRouter.NotOwner.selector);
        router.setPeer(STELLAR_EID, STELLAR_PEER);

        vm.expectRevert(PassportRouter.NotOwner.selector);
        router.setOptions(OPTIONS);

        vm.expectRevert(PassportRouter.NotOwner.selector);
        router.pause();

        vm.expectRevert(PassportRouter.NotOwner.selector);
        router.unpause();

        vm.expectRevert(PassportRouter.NotOwner.selector);
        router.withdrawGas(bob, 1);

        vm.expectRevert(PassportRouter.NotOwner.selector);
        router.withdrawUSDC(bob, 1);

        vm.stopPrank();
    }

    // 8. withdrawGas and withdrawUSDC move balances; only owner can call them.
    function test_withdrawGas() public {
        vm.deal(bob, 0);
        uint256 floatBefore = router.ethFloat();

        vm.expectEmit(true, false, false, true, address(router));
        emit PassportRouter.GasWithdrawn(bob, 0.004 ether);
        router.withdrawGas(bob, 0.004 ether);

        assertEq(bob.balance, 0.004 ether);
        assertEq(router.ethFloat(), floatBefore - 0.004 ether);

        vm.expectRevert(PassportRouter.TransferFailed.selector);
        router.withdrawGas(bob, 1 ether);

        vm.expectRevert(PassportRouter.BadAmount.selector);
        router.withdrawGas(bob, 0);

        vm.expectRevert(PassportRouter.ZeroAddress.selector);
        router.withdrawGas(address(0), 1);
    }

    function test_withdrawUSDC() public {
        vm.prank(agent);
        router.pay(INV1, SELLER, AMOUNT6);
        assertEq(router.usdcCollected(), AMOUNT6);

        vm.expectEmit(true, false, false, true, address(router));
        emit PassportRouter.UsdcWithdrawn(bob, AMOUNT6);
        router.withdrawUSDC(bob, AMOUNT6);

        assertEq(usdc.balanceOf(bob), AMOUNT6);
        assertEq(router.usdcCollected(), 0);

        vm.expectRevert(PassportRouter.BadAmount.selector);
        router.withdrawUSDC(bob, 0);

        vm.expectRevert(PassportRouter.ZeroAddress.selector);
        router.withdrawUSDC(address(0), 1);
    }

    // 8b. Refund returns the exact payment to the payer and is single-use.
    function test_refundReturnsPayerOnce() public {
        vm.prank(agent);
        router.pay(INV1, SELLER, AMOUNT6);
        assertEq(router.usdcCollected(), AMOUNT6);
        uint64 availableAt = uint64(block.timestamp) + router.REFUND_DELAY();
        vm.warp(availableAt);

        vm.expectEmit(true, true, false, true, address(router));
        emit PassportRouter.InvoiceRefunded(INV1, agent, AMOUNT6);
        router.refund(INV1);

        assertEq(usdc.balanceOf(agent), AGENT_BALANCE);
        assertEq(router.usdcCollected(), 0);
        (,, bool refunded) = router.payments(INV1);
        assertTrue(refunded);

        vm.expectRevert(PassportRouter.AlreadyRefunded.selector);
        router.refund(INV1);

        vm.expectRevert(PassportRouter.NoPayment.selector);
        router.refund(INV2);
    }

    function test_refundRevertsBeforeDelay() public {
        vm.prank(agent);
        router.pay(INV1, SELLER, AMOUNT6);
        uint64 availableAt = uint64(block.timestamp) + router.REFUND_DELAY();

        vm.expectRevert(abi.encodeWithSelector(PassportRouter.RefundTooEarly.selector, availableAt));
        router.refund(INV1);
        assertEq(router.usdcCollected(), AMOUNT6);

        vm.warp(availableAt - 1);
        vm.expectRevert(abi.encodeWithSelector(PassportRouter.RefundTooEarly.selector, availableAt));
        router.refund(INV1);

        vm.warp(availableAt);
        router.refund(INV1);
        assertEq(usdc.balanceOf(agent), AGENT_BALANCE);
    }

    function test_refundNonOwnerReverts() public {
        vm.prank(agent);
        router.pay(INV1, SELLER, AMOUNT6);

        vm.prank(bob);
        vm.expectRevert(PassportRouter.NotOwner.selector);
        router.refund(INV1);

        assertEq(router.usdcCollected(), AMOUNT6);
        assertEq(usdc.balanceOf(agent), AGENT_BALANCE - AMOUNT6);
    }

    function test_transferOwnership() public {
        vm.expectEmit(true, true, false, true, address(router));
        emit PassportRouter.OwnerTransferred(address(this), bob);
        router.transferOwnership(bob);
        assertEq(router.owner(), bob);

        vm.expectRevert(PassportRouter.NotOwner.selector);
        router.pause();

        vm.prank(bob);
        router.pause();
        assertTrue(router.paused());

        vm.prank(bob);
        vm.expectRevert(PassportRouter.ZeroAddress.selector);
        router.transferOwnership(address(0));

        vm.prank(agent);
        vm.expectRevert(PassportRouter.NotOwner.selector);
        router.transferOwnership(agent);
    }

    // 9. A malicious token cannot re-enter pay().
    function test_reentrancyIsBlocked() public {
        EvilUSDC evil = new EvilUSDC();
        PassportRouter router2 =
            new PassportRouter(address(this), address(endpoint), address(evil), STELLAR_EID, STELLAR_PEER, OPTIONS);
        vm.deal(address(this), 1 ether);
        router2.fundGas{value: FLOAT}();

        evil.mint(agent, AGENT_BALANCE);
        vm.prank(agent);
        evil.approve(address(router2), type(uint256).max);

        evil.arm(router2, INV2, SELLER, AMOUNT6);

        vm.prank(agent);
        router2.pay(INV1, SELLER, AMOUNT6);

        assertTrue(evil.attempted(), "re-entry was tried");
        assertFalse(evil.reentrySucceeded(), "re-entry must fail");
        assertTrue(router2.used(INV1));
        assertFalse(router2.used(INV2));
        assertEq(endpoint.sendCount(), 1);
    }

    // 10. Direct ETH transfer tops up the float and emits GasFunded.
    function test_receiveEmitsGasFunded() public {
        vm.deal(bob, 1 ether);
        uint256 floatBefore = router.ethFloat();

        vm.expectEmit(true, false, false, true, address(router));
        emit PassportRouter.GasFunded(bob, 0.001 ether);
        vm.prank(bob);
        (bool ok,) = address(router).call{value: 0.001 ether}("");
        assertTrue(ok);

        assertEq(router.ethFloat(), floatBefore + 0.001 ether);
    }

    function test_constructorGuards() public {
        vm.expectRevert(PassportRouter.ZeroAddress.selector);
        new PassportRouter(address(0), address(endpoint), address(usdc), STELLAR_EID, STELLAR_PEER, OPTIONS);

        vm.expectRevert(PassportRouter.ZeroAddress.selector);
        new PassportRouter(address(this), address(0), address(usdc), STELLAR_EID, STELLAR_PEER, OPTIONS);

        vm.expectRevert(PassportRouter.ZeroAddress.selector);
        new PassportRouter(address(this), address(endpoint), address(0), STELLAR_EID, STELLAR_PEER, OPTIONS);

        vm.expectRevert(PassportRouter.BadEid.selector);
        new PassportRouter(address(this), address(endpoint), address(usdc), 0, STELLAR_PEER, OPTIONS);

        vm.expectRevert(PassportRouter.BadOptions.selector);
        new PassportRouter(address(this), address(endpoint), address(usdc), STELLAR_EID, STELLAR_PEER, "");
    }
}
