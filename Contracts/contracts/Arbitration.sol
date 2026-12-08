// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

enum Ruling {
    NONE,
    UPHELD,
    DISMISSED,
    NO_QUORUM
}

interface IArbitrator {
    function disputeFee() external view returns (uint96);

    function isAvailable(address hunter, address company) external view returns (bool);

    function createDispute(uint256 reportId, address hunter, address company, bytes32 evidenceHash)
        external
        payable
        returns (uint256 disputeId);
}

interface IArbitrable {
    function rule(uint256 disputeId, uint256 reportId, Ruling ruling) external;
}
