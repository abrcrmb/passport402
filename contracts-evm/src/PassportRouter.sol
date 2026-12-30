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
/// `msg.value` when the caller sends ETH, otherwise from the router's ETH float.
contract PassportRouter is ReentrancyGuard {
    using SafeERC20 for IERC20;

    uint8 public constant USDC_DECIMALS = 6;
    uint256 public constant MAX_SELLER_LEN = 64;
    uint8 public constant MESSAGE_VERSION = 1;
    /// @notice Minimum wait after `pay` before the owner can refund. This gives
    /// a late LayerZero settlement time to arrive before a refund races it.
    uint64 public constant REFUND_DELAY = 1 days;

    /// @notice One payment record per invoice. Used by `refund` to return an
    /// undelivered payment to the exact payer and amount that paid it.
    struct PaymentRecord {
        address payer;
        uint64 amount6;
        bool refunded;
    }

    address public owner;
    address public immutable usdc;
    address public immutable endpoint;
    uint32 public stellarEid;
    bytes32 public stellarPeer;
    bytes public options;
    mapping(bytes32 => bool) public used;
    mapping(bytes32 => PaymentRecord) public payments;
    /// @notice Pay time for each invoice, used by the refund timeout rule.
    mapping(bytes32 => uint64) public paidAt;
    bool public paused;

    event InvoicePaid(
        bytes32 indexed invoiceId, address indexed payer, string stellarSeller, uint64 amount6, bytes32 guid
    );
    event PeerSet(uint32 eid, bytes32 peer);
    event OptionsSet(bytes options);
    event GasFunded(address indexed from, uint256 amount);
    event GasWithdrawn(address indexed to, uint256 amount);
    event UsdcWithdrawn(address indexed to, uint256 amount);
    event InvoiceRefunded(bytes32 indexed invoiceId, address indexed payer, uint64 amount6);
    event OwnerTransferred(address indexed previousOwner, address indexed newOwner);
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
    error NoPayment();
    error AlreadyRefunded();
    error RefundTooEarly(uint64 availableAt);
    error InsufficientLayerZeroFee(uint256 provided, uint256 required);
    error ZeroFee();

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

    /// @notice Pay one invoice. The agent passes the invoice, the Stellar
    /// seller (StrKey string) and the USDC amount in 6 decimals. Send the
    /// LayerZero fee in `msg.value` to pay it from the caller; send zero to use
    /// the router ETH float. Excess ETH is refunded to the caller.
    function pay(bytes32 invoiceId, string calldata stellarSeller, uint64 amount6) external payable nonReentrant {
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
        payments[invoiceId] = PaymentRecord({payer: msg.sender, amount6: amount6, refunded: false});
        paidAt[invoiceId] = uint64(block.timestamp);

        IERC20(usdc).safeTransferFrom(msg.sender, address(this), uint256(amount6));

        bytes memory message = encodeMessage(invoiceId, sellerBytes, amount6, msg.sender);
        ILayerZeroEndpointV2.MessagingParams memory p = ILayerZeroEndpointV2.MessagingParams({
            dstEid: stellarEid, receiver: peer, message: message, options: options, payInLzToken: false
        });

        ILayerZeroEndpointV2.MessagingFee memory fee = ILayerZeroEndpointV2(endpoint).quote(p, address(this));
        if (fee.nativeFee == 0) revert ZeroFee();
        if (msg.value > 0) {
            // Caller-funded path: any ETH sent must cover the full quoted fee.
            if (msg.value < fee.nativeFee) revert InsufficientLayerZeroFee(msg.value, fee.nativeFee);
            uint256 excess = msg.value - fee.nativeFee;
            if (excess > 0) {
                (bool refunded,) = payable(msg.sender).call{value: excess}("");
                if (!refunded) revert TransferFailed();
            }
        } else {
            // Float-funded path: only used when the caller sends no ETH.
            if (address(this).balance < fee.nativeFee) revert LowGasFloat();
        }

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

    /// @notice Return one undelivered payment to the payer that made it.
    /// Owner only (the owner is the 2-of-2 PassportOwnerMultisig in the live
    /// deployment). A refund is allowed only after REFUND_DELAY has passed
    /// since `pay`, so a late LayerZero settlement can arrive first. The
    /// operator must still check Stellar `is_paid(invoiceId)` is false and the
    /// LayerZero message cannot settle before calling this.
    /// The payer and amount come from the on-chain payment record, so a refund
    /// can never be redirected to another address or exceed what was paid.
    function refund(bytes32 invoiceId) external onlyOwner nonReentrant {
        PaymentRecord memory record = payments[invoiceId];
        if (record.payer == address(0)) revert NoPayment();
        if (record.refunded) revert AlreadyRefunded();
        uint64 availableAt = paidAt[invoiceId] + REFUND_DELAY;
        if (block.timestamp < availableAt) revert RefundTooEarly(availableAt);

        payments[invoiceId].refunded = true;
        IERC20(usdc).safeTransfer(record.payer, uint256(record.amount6));
        emit InvoiceRefunded(invoiceId, record.payer, record.amount6);
    }

    function transferOwnership(address newOwner) external onlyOwner {
        if (newOwner == address(0)) revert ZeroAddress();
        address previous = owner;
        owner = newOwner;
        emit OwnerTransferred(previous, newOwner);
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
