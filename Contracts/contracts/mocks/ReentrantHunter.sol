// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

interface IRegistry {
    function submitReport(uint256 bountyId, bytes32 commitment) external payable returns (uint256);
    function withdraw() external;
}

contract ReentrantHunter {
    IRegistry public immutable registry;
    uint256 public reentries;
    bool public reentryFailed;

    constructor(address registry_) {
        registry = IRegistry(registry_);
    }

    function submit(uint256 bountyId, bytes32 commitment) external payable {
        registry.submitReport{value: msg.value}(bountyId, commitment);
    }

    function attack() external {
        registry.withdraw();
    }

    receive() external payable {
        if (reentries == 0) {
            reentries = 1;
            try registry.withdraw() {} catch {
                reentryFailed = true;
            }
        }
    }
}
