// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

interface IRegistryForHunter {
    function submitReport(uint256 bountyId, bytes32 commitment) external payable returns (uint256);
    function withdraw() external;
}

contract RejectingHunter {
    IRegistryForHunter public immutable registry;

    constructor(address registry_) {
        registry = IRegistryForHunter(registry_);
    }

    function submit(uint256 bountyId, bytes32 commitment) external payable {
        registry.submitReport{value: msg.value}(bountyId, commitment);
    }

    function withdraw() external {
        registry.withdraw();
    }

    receive() external payable {
        revert("no ETH accepted");
    }
}
