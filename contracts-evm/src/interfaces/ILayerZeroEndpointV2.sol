// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// @notice Minimal LayerZero V2 EndpointV2 interface (EVM side).
interface ILayerZeroEndpointV2 {
    struct MessagingParams {
        uint32 dstEid;
        bytes32 receiver;
        bytes message;
        bytes options;
        bool payInLzToken;
    }

    struct MessagingFee {
        uint256 nativeFee;
        uint256 lzTokenFee;
    }

    struct MessagingReceipt {
        bytes32 guid;
        uint64 nonce;
        MessagingFee fee;
    }

    function quote(MessagingParams calldata _params, address _sender) external view returns (MessagingFee memory);

    function send(MessagingParams calldata _params, address _refundAddress)
        external
        payable
        returns (MessagingReceipt memory);

    function eid() external view returns (uint32);
}
