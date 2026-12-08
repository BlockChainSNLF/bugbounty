import { buildModule } from "@nomicfoundation/hardhat-ignition/modules";
import { parseEther } from "viem";

export default buildModule("PlatformModule", (m) => {
  const disputeFee = m.getParameter("disputeFee", parseEther("0.01"));
  const votingPeriod = m.getParameter("votingPeriod", 3 * 24 * 60 * 60);
  const minPanel = m.getParameter("minPanel", 3);
  const stakeBps = m.getParameter("stakeBps", 200);
  const disputeWindow = m.getParameter("disputeWindow", 3 * 24 * 60 * 60);

  const disputeManager = m.contract("DisputeManager", [disputeFee, votingPeriod, minPanel]);
  const registry = m.contract("BountyRegistry", [disputeManager, stakeBps, disputeWindow]);
  m.call(disputeManager, "setArbitrable", [registry, true]);

  return { disputeManager, registry };
});
