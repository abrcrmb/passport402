// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {ILayerZeroEndpointV2} from "../../src/interfaces/ILayerZeroEndpointV2.sol";

/// @notice Test-only LayerZero EndpointV2 mock. It records quote/send inputs
/// and can revert on demand.
contract MockEndpointV2 is ILayerZeroEndpointV2 {
    uint32 public override eid;

    uint256 public nativeFee;
    uint256 public lzTokenFee;
    uint256 public refundAmount;
    bool public revertQuote;
    bool public revertSend;

    bytes32 public nextGuid;
    uint64 public nonce;

    uint32 public lastDstEid;
    bytes32 public lastReceiver;
    bytes public lastMessage;
    bytes public lastOptions;
    bool public lastPayInLzToken;
    address public lastRefundAddress;
    uint256 public lastValue;
    uint256 public sendCount;

    constructor(uint32 _eid) {
        eid = _eid;
    }

    function setNativeFee(uint256 _fee) external {
        nativeFee = _fee;
    }

    function setRevertQuote(bool _revert) external {
        revertQuote = _revert;
    }

    function setRevertSend(bool _revert) external {
        revertSend = _revert;
    }

    function setRefundAmount(uint256 _amount) external {
        refundAmount = _amount;
    }

    function setNextGuid(bytes32 _guid) external {
        nextGuid = _guid;
    }

    function quote(MessagingParams calldata, address) external view override returns (MessagingFee memory) {
        if (revertQuote) revert("MockEndpoint: quote reverted");
        return MessagingFee({nativeFee: nativeFee, lzTokenFee: lzTokenFee});
    }

    function send(MessagingParams calldata _params, address _refundAddress)
        external
        payable
        override
        returns (MessagingReceipt memory)
    {
        if (revertSend) revert("MockEndpoint: send reverted");
        require(msg.value >= nativeFee, "MockEndpoint: low fee");

        lastDstEid = _params.dstEid;
        lastReceiver = _params.receiver;
        lastMessage = _params.message;
        lastOptions = _params.options;
        lastPayInLzToken = _params.payInLzToken;
        lastRefundAddress = _refundAddress;
        lastValue = msg.value;
        sendCount += 1;
        nonce += 1;

        bytes32 guid = nextGuid;
        if (guid == bytes32(0)) {
            guid = keccak256(abi.encode(nonce, _params.dstEid, _params.message));
        } else {
            nextGuid = bytes32(0);
        }

        if (refundAmount > 0 && refundAmount <= msg.value) {
            (bool ok,) = payable(_refundAddress).call{value: refundAmount}("");
            require(ok, "MockEndpoint: refund failed");
        }

        return
            MessagingReceipt({
                guid: guid, nonce: nonce, fee: MessagingFee({nativeFee: nativeFee, lzTokenFee: lzTokenFee})
            });
    }
}
