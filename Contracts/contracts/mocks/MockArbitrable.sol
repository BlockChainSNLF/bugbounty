// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {IArbitrable, IArbitrator, Ruling} from "../Arbitration.sol";

contract MockArbitrable is IArbitrable {
    IArbitrator public immutable arbitrator;
    uint256 public lastDisputeId;
    uint256 public lastReportId;
    Ruling public lastRuling;
    uint256 public rulings;

    constructor(address arbitrator_) {
        arbitrator = IArbitrator(arbitrator_);
    }

    function open(uint256 reportId, address hunter, address company) external payable returns (uint256) {
        return arbitrator.createDispute{value: msg.value}(reportId, hunter, company, bytes32(0));
    }

    function rule(uint256 disputeId, uint256 reportId, Ruling ruling) external {
        require(msg.sender == address(arbitrator), "only arbitrator");
        lastDisputeId = disputeId;
        lastReportId = reportId;
        lastRuling = ruling;
        rulings += 1;
    }
}
