// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {MockUSDC} from "./MockUSDC.sol";
import {PassportRouter} from "../../src/PassportRouter.sol";

/// @notice Test-only USDC mock that tries to re-enter pay() during transferFrom.
contract EvilUSDC is MockUSDC {
    PassportRouter public router;
    bytes32 public reentryInvoice;
    string public reentrySeller;
    uint64 public reentryAmount;

    bool public attackEnabled;
    bool public attempted;
    bool public reentrySucceeded;
    bytes public reentryRevertData;

    function arm(PassportRouter _router, bytes32 _invoice, string calldata _seller, uint64 _amount) external {
        router = _router;
        reentryInvoice = _invoice;
        reentrySeller = _seller;
        reentryAmount = _amount;
        attackEnabled = true;
        attempted = false;
        reentrySucceeded = false;
        delete reentryRevertData;
    }

    function transferFrom(address from, address to, uint256 value) public override returns (bool) {
        bool ok = super.transferFrom(from, to, value);
        if (attackEnabled && !attempted) {
            attempted = true;
            (bool success, bytes memory data) =
                address(router).call(abi.encodeCall(PassportRouter.pay, (reentryInvoice, reentrySeller, reentryAmount)));
            reentrySucceeded = success;
            reentryRevertData = data;
            attackEnabled = false;
        }
        return ok;
    }
}
