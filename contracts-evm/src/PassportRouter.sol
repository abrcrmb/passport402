// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {ILayerZeroEndpointV2} from "./interfaces/ILayerZeroEndpointV2.sol";

/// @title PassportRouter
/// @notice Payment desk on Arbitrum Sepolia for Passport 402.
/// It pulls the agent's USDC, marks the invoice used, and sends one LayerZero
/// message to the Stellar settlement contract. The LayerZero fee comes from
/// the router's ETH float.
contract PassportRouter is ReentrancyGuard {
    using SafeERC20 for IERC20;

    uint8 public constant USDC_DECIMALS = 6;
    uint256 public constant MAX_SELLER_LEN = 64;
    uint8 public constant MESSAGE_VERSION = 1;

    address public owner;
    address public immutable usdc;
    address public immutable endpoint;
    uint32 public stellarEid;
    bytes32 public stellarPeer;
    bytes public options;
    mapping(bytes32 => bool) public used;
    bool public paused;

    event InvoicePaid(
        bytes32 indexed invoiceId, address indexed payer, string stellarSeller, uint64 amount6, bytes32 guid
    );
    event PeerSet(uint32 eid, bytes32 peer);
    event OptionsSet(bytes options);
    event GasFunded(address indexed from, uint256 amount);
    event GasWithdrawn(address indexed to, uint256 amount);
    event UsdcWithdrawn(address indexed to, uint256 amount);
    // Event names differ from the Paused error because Solidity shares one namespace.
    event RouterPaused();
    event RouterUnpaused();

    error ZeroInvoice();
    error InvoiceUsed();
    error BadAmount();
    error BadSeller();
    error Paused();
    error LowGasFloat();
    error TransferFailed();
    error NotOwner();
    error PeerNotSet();
    error BadEid();
    error BadOptions();
    error ZeroAddress();

    modifier onlyOwner() {
        if (msg.sender != owner) revert NotOwner();
        _;
    }

    constructor(
        address initialOwner,
        address _endpoint,
        address _usdc,
        uint32 _stellarEid,
        bytes32 _stellarPeer,
        bytes memory _options
    ) {
        if (initialOwner == address(0) || _endpoint == address(0) || _usdc == address(0)) {
            revert ZeroAddress();
        }
        if (_stellarEid == 0) revert BadEid();
        if (_options.length == 0) revert BadOptions();

        owner = initialOwner;
        endpoint = _endpoint;
        usdc = _usdc;
        stellarEid = _stellarEid;
        stellarPeer = _stellarPeer;
        options = _options;

        emit PeerSet(_stellarEid, _stellarPeer);
    }

    receive() external payable {
        emit GasFunded(msg.sender, msg.value);
    }

    /// @notice Pay one invoice. The agent passes only the invoice, the Stellar
    /// seller (StrKey string) and the USDC amount in 6 decimals.
    function pay(bytes32 invoiceId, string calldata stellarSeller, uint64 amount6) external nonReentrant {
        if (paused) revert Paused();
        if (invoiceId == bytes32(0)) revert ZeroInvoice();
        if (used[invoiceId]) revert InvoiceUsed();
        if (amount6 == 0) revert BadAmount();

        bytes memory sellerBytes = bytes(stellarSeller);
        uint256 sellerLen = sellerBytes.length;
        if (sellerLen == 0 || sellerLen > MAX_SELLER_LEN) revert BadSeller();

        bytes32 peer = stellarPeer;
        if (peer == bytes32(0)) revert PeerNotSet();

        used[invoiceId] = true;

        IERC20(usdc).safeTransferFrom(msg.sender, address(this), uint256(amount6));

        bytes memory message = encodeMessage(invoiceId, sellerBytes, amount6, msg.sender);
        ILayerZeroEndpointV2.MessagingParams memory p = ILayerZeroEndpointV2.MessagingParams({
            dstEid: stellarEid, receiver: peer, message: message, options: options, payInLzToken: false
        });

        ILayerZeroEndpointV2.MessagingFee memory fee = ILayerZeroEndpointV2(endpoint).quote(p, address(this));
        if (address(this).balance < fee.nativeFee) revert LowGasFloat();

        ILayerZeroEndpointV2.MessagingReceipt memory receipt =
            ILayerZeroEndpointV2(endpoint).send{value: fee.nativeFee}(p, payable(address(this)));

        emit InvoicePaid(invoiceId, msg.sender, stellarSeller, amount6, receipt.guid);
    }

    /// @notice Quote the LayerZero native fee for a payment with these inputs.
    function quotePay(bytes32 invoiceId, string calldata stellarSeller, uint64 amount6)
        external
        view
        returns (uint256 nativeFee)
    {
        bytes memory message = encodeMessage(invoiceId, bytes(stellarSeller), amount6, msg.sender);
        ILayerZeroEndpointV2.MessagingParams memory p = ILayerZeroEndpointV2.MessagingParams({
            dstEid: stellarEid, receiver: stellarPeer, message: message, options: options, payInLzToken: false
        });
        return ILayerZeroEndpointV2(endpoint).quote(p, address(this)).nativeFee;
    }

    function ethFloat() external view returns (uint256) {
        return address(this).balance;
    }

    function usdcCollected() external view returns (uint256) {
        return IERC20(usdc).balanceOf(address(this));
    }

    function setPeer(uint32 eid, bytes32 peer) external onlyOwner {
        if (eid == 0) revert BadEid();
        if (peer == bytes32(0)) revert PeerNotSet();
        stellarEid = eid;
        stellarPeer = peer;
        emit PeerSet(eid, peer);
    }

    function setOptions(bytes calldata _options) external onlyOwner {
        if (_options.length == 0) revert BadOptions();
        options = _options;
        emit OptionsSet(_options);
    }

    function pause() external onlyOwner {
        paused = true;
        emit RouterPaused();
    }

    function unpause() external onlyOwner {
        paused = false;
        emit RouterUnpaused();
    }

    function fundGas() external payable {
        if (msg.value == 0) revert BadAmount();
        emit GasFunded(msg.sender, msg.value);
    }

    function withdrawGas(address to, uint256 amount) external onlyOwner {
        if (to == address(0)) revert ZeroAddress();
        if (amount == 0) revert BadAmount();
        (bool ok,) = payable(to).call{value: amount}("");
        if (!ok) revert TransferFailed();
        emit GasWithdrawn(to, amount);
    }

    function withdrawUSDC(address to, uint256 amount) external onlyOwner {
        if (to == address(0)) revert ZeroAddress();
        if (amount == 0) revert BadAmount();
        IERC20(usdc).safeTransfer(to, amount);
        emit UsdcWithdrawn(to, amount);
    }

    /// @notice Fixed packed message (big-endian, no ABI):
    /// version(1) | invoiceId(32) | seller_len(1) | seller(seller_len) |
    /// amount6(8) | payer(20). Total length = 62 + seller_len.
    function encodeMessage(bytes32 invoiceId, bytes memory seller, uint64 amount6, address payer)
        internal
        pure
        returns (bytes memory message)
    {
        uint256 sellerLen = seller.length;
        message = new bytes(62 + sellerLen);

        message[0] = bytes1(MESSAGE_VERSION);

        for (uint256 i = 0; i < 32; i++) {
            message[1 + i] = invoiceId[i];
        }

        message[33] = bytes1(uint8(sellerLen));

        for (uint256 i = 0; i < sellerLen; i++) {
            message[34 + i] = seller[i];
        }

        uint256 offset = 34 + sellerLen;
        for (uint256 i = 0; i < 8; i++) {
            message[offset + i] = bytes1(uint8(amount6 >> (8 * (7 - i))));
        }

        offset += 8;
        bytes20 payerBytes = bytes20(payer);
        for (uint256 i = 0; i < 20; i++) {
            message[offset + i] = payerBytes[i];
        }
    }
}
