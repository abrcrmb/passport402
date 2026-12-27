// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// @title PassportOwnerMultisig
/// @notice Small fixed-owner multisig for Passport 402 owner powers.
/// Owners and the threshold are set once at deployment and cannot be changed.
/// Any owner can propose a call, any other owner confirms it, and once the
/// threshold is reached an owner executes it. The multisig calls the target
/// with its own address, so it can own `PassportRouter` and use owner-only
/// functions such as `refund`, `pause`, `setPeer` and `setOptions`.
contract PassportOwnerMultisig {
    address[] private _owners;
    mapping(address => bool) public isOwner;
    uint256 public threshold;
    uint256 public nextId = 1;

    struct Transaction {
        address target;
        uint256 value;
        bytes data;
        uint256 confirmations;
        bool executed;
    }

    mapping(uint256 => Transaction) public transactions;
    mapping(uint256 => mapping(address => bool)) public confirmed;

    event Proposed(uint256 indexed id, address indexed owner, address indexed target, uint256 value, bytes data);
    event Confirmed(uint256 indexed id, address indexed owner, uint256 confirmations);
    event Executed(uint256 indexed id, address indexed owner, bytes result);
    event Received(address indexed from, uint256 amount);

    error NotOwner();
    error BadOwners();
    error BadThreshold();
    error UnknownTransaction();
    error AlreadyConfirmed();
    error AlreadyExecuted();
    error ThresholdNotMet();
    error ExecutionFailed(bytes result);
    error TransferFailed();

    modifier onlyOwner() {
        if (!isOwner[msg.sender]) revert NotOwner();
        _;
    }

    constructor(address[] memory initialOwners, uint256 initialThreshold) {
        if (initialOwners.length == 0) revert BadOwners();
        for (uint256 i = 0; i < initialOwners.length; i++) {
            address owner = initialOwners[i];
            if (owner == address(0) || isOwner[owner]) revert BadOwners();
            isOwner[owner] = true;
            _owners.push(owner);
        }
        if (initialThreshold == 0 || initialThreshold > initialOwners.length) {
            revert BadThreshold();
        }
        threshold = initialThreshold;
    }

    receive() external payable {
        emit Received(msg.sender, msg.value);
    }

    function owners() external view returns (address[] memory) {
        return _owners;
    }

    /// @notice Propose a call. The proposer counts as the first confirmation.
    function propose(address target, uint256 value, bytes calldata data) external onlyOwner returns (uint256 id) {
        if (target == address(0)) revert BadOwners();
        id = nextId++;
        transactions[id] = Transaction({target: target, value: value, data: data, confirmations: 1, executed: false});
        confirmed[id][msg.sender] = true;
        emit Proposed(id, msg.sender, target, value, data);
    }

    /// @notice Add one confirmation from another owner.
    function confirm(uint256 id) external onlyOwner {
        Transaction storage txn = transactions[id];
        if (txn.target == address(0)) revert UnknownTransaction();
        if (txn.executed) revert AlreadyExecuted();
        if (confirmed[id][msg.sender]) revert AlreadyConfirmed();

        confirmed[id][msg.sender] = true;
        txn.confirmations += 1;
        emit Confirmed(id, msg.sender, txn.confirmations);
    }

    /// @notice Execute a call once it has at least `threshold` confirmations.
    function execute(uint256 id) external onlyOwner {
        Transaction storage txn = transactions[id];
        if (txn.target == address(0)) revert UnknownTransaction();
        if (txn.executed) revert AlreadyExecuted();
        if (txn.confirmations < threshold) revert ThresholdNotMet();

        txn.executed = true;
        (bool ok, bytes memory result) = txn.target.call{value: txn.value}(txn.data);
        if (!ok) revert ExecutionFailed(result);
        emit Executed(id, msg.sender, result);
    }
}
