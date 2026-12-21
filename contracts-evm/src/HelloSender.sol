// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {ILayerZeroEndpointV2} from "./interfaces/ILayerZeroEndpointV2.sol";

/// @notice Spike S2 only: minimal EVM sender to a Stellar OApp (proof ran on Arbitrum Sepolia).
/// Not part of the Passport 402 product.
contract HelloSender {
    ILayerZeroEndpointV2 public immutable endpoint;
    uint32 public immutable stellarEid;
    bytes32 public stellarPeer;
    bytes public options;

    event HelloSent(uint32 dstEid, bytes32 receiver, bytes32 guid, uint64 nonce, bytes message);

    constructor(address _endpoint, uint32 _stellarEid, bytes32 _stellarPeer, bytes memory _options) {
        endpoint = ILayerZeroEndpointV2(_endpoint);
        stellarEid = _stellarEid;
        stellarPeer = _stellarPeer;
        options = _options;
    }

    function setPeer(bytes32 peer) external {
        stellarPeer = peer;
    }

    function quoteHello(
        bytes calldata message
    ) external view returns (ILayerZeroEndpointV2.MessagingFee memory) {
        return
            endpoint.quote(
                ILayerZeroEndpointV2.MessagingParams({
                    dstEid: stellarEid,
                    receiver: stellarPeer,
                    message: message,
                    options: options,
                    payInLzToken: false
                }),
                address(this)
            );
    }

    function sendHello(bytes calldata message) external payable returns (bytes32 guid) {
        ILayerZeroEndpointV2.MessagingParams memory p = ILayerZeroEndpointV2.MessagingParams({
            dstEid: stellarEid,
            receiver: stellarPeer,
            message: message,
            options: options,
            payInLzToken: false
        });
        ILayerZeroEndpointV2.MessagingFee memory fee = endpoint.quote(p, address(this));
        require(msg.value >= fee.nativeFee, "LowFee");
        ILayerZeroEndpointV2.MessagingReceipt memory r = endpoint.send{value: fee.nativeFee}(p, payable(msg.sender));
        guid = r.guid;
        emit HelloSent(stellarEid, stellarPeer, r.guid, r.nonce, message);
    }

    receive() external payable {}
}
