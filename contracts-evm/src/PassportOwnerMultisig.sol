// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// @title PassportOwnerMultisig
/// @notice Small multisig for Passport 402 owner powers.
/// Any owner can propose a call, any other owner confirms it, and once the
/// threshold is reached an owner executes it. The multisig calls the target
/// with its own address, so it can own `PassportRouter` and use owner-only
/// functions such as `refund`, `pause`, `setPeer` and `setOptions`. Owner
/// rotation (`addOwner`, `removeOwner`, `setThreshold`) is allowed only through
/// a confirmed self-call, so it needs the same threshold as any other action.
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
    event OwnerAdded(address indexed owner);
    event OwnerRemoved(address indexed owner);
    event ThresholdChanged(uint256 previousThreshold, uint256 newThreshold);

    error NotOwner();
    error NotSelf();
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

    modifier onlySelf() {
        if (msg.sender != address(this)) revert NotSelf();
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

    /// @notice Add one owner. Call only through a confirmed self-call proposal.
    function addOwner(address owner) external onlySelf {
        if (owner == address(0) || isOwner[owner]) revert BadOwners();
        isOwner[owner] = true;
        _owners.push(owner);
        emit OwnerAdded(owner);
    }

    /// @notice Remove one owner. The remaining owners must still meet the threshold.
    /// Call only through a confirmed self-call proposal.
    function removeOwner(address owner) external onlySelf {
        if (!isOwner[owner]) revert BadOwners();
        if (_owners.length - 1 < threshold) revert BadThreshold();
        isOwner[owner] = false;
        for (uint256 i = 0; i < _owners.length; i++) {
            if (_owners[i] == owner) {
                _owners[i] = _owners[_owners.length - 1];
                _owners.pop();
                break;
            }
        }
        emit OwnerRemoved(owner);
    }

    /// @notice Change the confirmation threshold. Call only through a confirmed self-call proposal.
    function setThreshold(uint256 newThreshold) external onlySelf {
        if (newThreshold == 0 || newThreshold > _owners.length) revert BadThreshold();
        emit ThresholdChanged(threshold, newThreshold);
        threshold = newThreshold;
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
