// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {IArbitrable, IArbitrator, Ruling} from "../Arbitration.sol";

contract MockArbitrator is IArbitrator {
    uint96 public fee;
    bool public available = true;
    uint256 public lastDisputeId;
    uint256 public received;

    constructor(uint96 fee_) {
        fee = fee_;
    }

    function setFee(uint96 fee_) external {
        fee = fee_;
    }

    function setAvailable(bool available_) external {
        available = available_;
    }

    function disputeFee() external view returns (uint96) {
        return fee;
    }

    function isAvailable(address, address) external view returns (bool) {
        return available;
    }

    function createDispute(uint256, address, address, bytes32) external payable returns (uint256) {
        received += msg.value;
        lastDisputeId += 1;
        return lastDisputeId;
    }

    function giveRuling(address arbitrable, uint256 disputeId, uint256 reportId, Ruling ruling) external {
        IArbitrable(arbitrable).rule(disputeId, reportId, ruling);
    }
}
