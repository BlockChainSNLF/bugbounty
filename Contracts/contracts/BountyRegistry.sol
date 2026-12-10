// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {Ownable2Step} from "@openzeppelin/contracts/access/Ownable2Step.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";

import {IArbitrable, IArbitrator, Ruling} from "./Arbitration.sol";

contract BountyRegistry is IArbitrable, Ownable2Step, ReentrancyGuard {
    enum ReportStatus {
        NONE,
        PENDING,
        ACCEPTED,
        REJECTED,
        DISPUTED,
        REJECTION_FINAL,
        NO_DECISION
    }

    struct Params {
        uint16 stakeBps;
        uint32 disputeWindow;
    }

    struct Bounty {
        address company;
        address arbitrator;
        uint16 stakeBps;
        uint32 disputeWindow;
        uint96 reward;
        uint96 disputeFee;
        uint256 escrow;
        uint256 reserved;
        uint32 responseWindow;
    }

    struct Report {
        uint256 bountyId;
        address hunter;
        ReportStatus status;
        uint8 rounds;
        uint64 rejectedAt;
        uint96 stake;
        uint256 disputeId;
        bytes32 commitment;
        uint64 responseDeadline;
    }

    uint8 public constant MAX_ROUNDS = 2;
    uint16 public constant MIN_STAKE_BPS = 100;
    uint16 public constant MAX_STAKE_BPS = 1000;
    uint32 public constant MIN_DISPUTE_WINDOW = 60;
    uint32 public constant MAX_DISPUTE_WINDOW = 30 days;
    uint32 public constant MIN_RESPONSE_WINDOW = 60;
    uint32 public constant MAX_RESPONSE_WINDOW = 30 days;

    uint8 public constant CREDIT_REWARD = 1;
    uint8 public constant CREDIT_STAKE_REFUND = 2;
    uint8 public constant CREDIT_ESCROW = 3;

    Params public params;
    address public currentArbitrator;
    /// Stakes of rejections that became final. They don't go to the company (it would profit from
    /// rejecting) nor to the arbitrators (they would profit from dismissing); the owner collects them.
    uint256 public treasury;

    mapping(address => bool) public isApprovedCompany;
    mapping(uint256 => Bounty) public bounties;
    uint256 public bountyCount;
    mapping(uint256 => Report) public reports;
    uint256 public reportCount;
    mapping(bytes32 => bool) public usedCommitment;
    mapping(address => uint256) public credits;

    event ParamsUpdated(uint16 stakeBps, uint32 disputeWindow);
    event ArbitratorSet(address indexed arbitrator);
    event CompanyApproved(address indexed company);
    event CompanyRevoked(address indexed company);
    event BountyCreated(
        uint256 indexed bountyId,
        address indexed company,
        address arbitrator,
        bytes32 metadataHash,
        uint96 reward,
        uint96 disputeFee,
        uint16 stakeBps,
        uint32 disputeWindow,
        uint32 responseWindow
    );
    event EscrowUpdated(uint256 indexed bountyId, uint256 escrow, uint256 reserved);
    event ReportSubmitted(
        uint256 indexed reportId,
        uint256 indexed bountyId,
        address indexed hunter,
        bytes32 commitment,
        uint96 stake,
        uint64 responseDeadline
    );
    event ReportAccepted(uint256 indexed reportId, uint256 indexed bountyId, address indexed hunter, uint256 amount);
    event ReportRejected(
        uint256 indexed reportId, uint256 indexed bountyId, bytes32 reasonHash, uint64 disputeDeadline
    );
    event ReportDisputed(uint256 indexed reportId, uint256 indexed disputeId, uint8 round);
    event RejectionFinalized(uint256 indexed reportId, uint256 stakeToTreasury);
    event Ruled(
        uint256 indexed reportId,
        uint256 indexed disputeId,
        Ruling ruling,
        ReportStatus newStatus,
        uint64 newDisputeDeadline
    );
    event Credited(address indexed account, uint256 amount, uint8 reason);
    event Withdrawn(address indexed account, uint256 amount);
    event TreasuryWithdrawn(address indexed to, uint256 amount);

    error NotApprovedCompany();
    error NotCompany();
    error NotHunter();
    error NotArbitrator();
    error UnknownBounty();
    error UnknownReport();
    error InvalidParams();
    error InvalidAmount();
    error InsufficientFreeEscrow();
    error CommitmentUsed();
    error WrongStatus();
    error NoRoundsLeft();
    error WindowOpen();
    error PanelUnavailable();
    error NothingToWithdraw();
    error TransferFailed();

    constructor(address arbitrator, uint16 stakeBps, uint32 disputeWindow) Ownable(msg.sender) {
        _setArbitrator(arbitrator);
        _setParams(stakeBps, disputeWindow);
    }

    function setParams(uint16 stakeBps, uint32 disputeWindow) external onlyOwner {
        _setParams(stakeBps, disputeWindow);
    }

    function setArbitrator(address arbitrator) external onlyOwner {
        _setArbitrator(arbitrator);
    }

    function withdrawTreasury(address to, uint256 amount) external onlyOwner nonReentrant {
        if (to == address(0)) revert InvalidParams();
        if (amount == 0 || amount > treasury) revert InvalidAmount();
        treasury -= amount;
        (bool ok,) = payable(to).call{value: amount}("");
        if (!ok) revert TransferFailed();
        emit TreasuryWithdrawn(to, amount);
    }

    function approveCompany(address company) external onlyOwner {
        isApprovedCompany[company] = true;
        emit CompanyApproved(company);
    }

    function revokeCompany(address company) external onlyOwner {
        isApprovedCompany[company] = false;
        emit CompanyRevoked(company);
    }

    function claimOf(uint256 bountyId) public view returns (uint256) {
        Bounty storage b = bounties[bountyId];
        return uint256(b.reward) + b.disputeFee;
    }

    function stakeOf(uint256 bountyId) public view returns (uint256) {
        Bounty storage b = bounties[bountyId];
        return (claimOf(bountyId) * b.stakeBps) / 10_000;
    }

    function freeEscrow(uint256 bountyId) public view returns (uint256) {
        Bounty storage b = bounties[bountyId];
        return b.escrow - b.reserved;
    }

    function commitmentOf(uint256 bountyId, address hunter, bytes32 contentHash) public view returns (bytes32) {
        return keccak256(abi.encode(block.chainid, address(this), bountyId, hunter, contentHash));
    }

    function createBounty(uint96 reward, uint32 responseWindow, bytes32 metadataHash)
        external
        payable
        returns (uint256 bountyId)
    {
        if (!isApprovedCompany[msg.sender]) revert NotApprovedCompany();
        if (reward == 0) revert InvalidAmount();
        if (responseWindow < MIN_RESPONSE_WINDOW || responseWindow > MAX_RESPONSE_WINDOW) revert InvalidParams();
        address arbitrator = currentArbitrator;
        uint96 fee = IArbitrator(arbitrator).disputeFee();
        if (msg.value < uint256(reward) + fee) revert InvalidAmount();

        bountyId = ++bountyCount;
        Params memory p = params;
        bounties[bountyId] = Bounty({
            company: msg.sender,
            arbitrator: arbitrator,
            stakeBps: p.stakeBps,
            disputeWindow: p.disputeWindow,
            reward: reward,
            disputeFee: fee,
            escrow: msg.value,
            reserved: 0,
            responseWindow: responseWindow
        });

        emit BountyCreated(
            bountyId, msg.sender, arbitrator, metadataHash, reward, fee, p.stakeBps, p.disputeWindow, responseWindow
        );
        emit EscrowUpdated(bountyId, msg.value, 0);
    }

    function fundBounty(uint256 bountyId) external payable {
        Bounty storage b = _companyBounty(bountyId);
        if (msg.value == 0) revert InvalidAmount();
        b.escrow += msg.value;
        emit EscrowUpdated(bountyId, b.escrow, b.reserved);
    }

    function withdrawFromBounty(uint256 bountyId, uint256 amount) external {
        Bounty storage b = _companyBounty(bountyId);
        if (amount == 0) revert InvalidAmount();
        if (amount > b.escrow - b.reserved) revert InsufficientFreeEscrow();
        b.escrow -= amount;
        _credit(b.company, amount, CREDIT_ESCROW);
        emit EscrowUpdated(bountyId, b.escrow, b.reserved);
    }

    /// @dev The commitment is derived from msg.sender, so copying someone else's pending
    /// transaction (front-running) produces a different commitment that matches no report content.
    function submitReport(uint256 bountyId, bytes32 contentHash) external payable returns (uint256 reportId) {
        Bounty storage b = bounties[bountyId];
        if (b.company == address(0)) revert UnknownBounty();
        if (msg.sender == b.company) revert NotHunter();
        if (contentHash == bytes32(0)) revert InvalidParams();
        bytes32 commitment = commitmentOf(bountyId, msg.sender, contentHash);
        if (usedCommitment[commitment]) revert CommitmentUsed();
        if (msg.value != stakeOf(bountyId)) revert InvalidAmount();
        uint256 claim = claimOf(bountyId);
        if (b.escrow - b.reserved < claim) revert InsufficientFreeEscrow();

        usedCommitment[commitment] = true;
        b.reserved += claim;
        reportId = ++reportCount;
        uint64 responseDeadline = uint64(block.timestamp) + b.responseWindow;
        reports[reportId] = Report({
            bountyId: bountyId,
            hunter: msg.sender,
            status: ReportStatus.PENDING,
            rounds: 0,
            rejectedAt: 0,
            stake: uint96(msg.value),
            disputeId: 0,
            commitment: commitment,
            responseDeadline: responseDeadline
        });

        emit ReportSubmitted(reportId, bountyId, msg.sender, commitment, uint96(msg.value), responseDeadline);
        emit EscrowUpdated(bountyId, b.escrow, b.reserved);
    }

    function acceptReport(uint256 reportId) external {
        Report storage r = _report(reportId);
        Bounty storage b = _companyBounty(r.bountyId);
        if (r.status != ReportStatus.PENDING && r.status != ReportStatus.REJECTED) revert WrongStatus();

        r.status = ReportStatus.ACCEPTED;
        b.escrow -= b.reward;
        b.reserved -= claimOf(r.bountyId);
        uint256 amount = uint256(b.reward) + r.stake;
        _credit(r.hunter, amount, CREDIT_REWARD);

        emit ReportAccepted(reportId, r.bountyId, r.hunter, amount);
        emit EscrowUpdated(r.bountyId, b.escrow, b.reserved);
    }

    function rejectReport(uint256 reportId, bytes32 reasonHash) external {
        Report storage r = _report(reportId);
        Bounty storage b = _companyBounty(r.bountyId);
        if (r.status != ReportStatus.PENDING) revert WrongStatus();

        r.status = ReportStatus.REJECTED;
        r.rejectedAt = uint64(block.timestamp);
        emit ReportRejected(reportId, r.bountyId, reasonHash, uint64(block.timestamp) + b.disputeWindow);
    }

    function openDispute(uint256 reportId, bytes32 evidenceHash) external payable nonReentrant {
        Report storage r = _report(reportId);
        if (msg.sender != r.hunter) revert NotHunter();
        // A rejected report can be disputed, and so can a pending one the company left
        // unanswered past the bounty's response deadline.
        bool unanswered = r.status == ReportStatus.PENDING && block.timestamp > r.responseDeadline;
        if (r.status != ReportStatus.REJECTED && !unanswered) revert WrongStatus();
        if (r.rounds >= MAX_ROUNDS) revert NoRoundsLeft();
        Bounty storage b = bounties[r.bountyId];
        if (msg.value != b.disputeFee) revert InvalidAmount();

        r.status = ReportStatus.DISPUTED;
        r.rounds += 1;
        uint256 disputeId =
            IArbitrator(b.arbitrator).createDispute{value: msg.value}(reportId, r.hunter, b.company, evidenceHash);
        r.disputeId = disputeId;

        emit ReportDisputed(reportId, disputeId, r.rounds);
    }

    function finalizeRejection(uint256 reportId) external {
        Report storage r = _report(reportId);
        if (r.status != ReportStatus.REJECTED) revert WrongStatus();
        Bounty storage b = bounties[r.bountyId];
        if (block.timestamp <= uint256(r.rejectedAt) + b.disputeWindow) revert WindowOpen();
        if (!IArbitrator(b.arbitrator).isAvailable(r.hunter, b.company)) revert PanelUnavailable();

        r.status = ReportStatus.REJECTION_FINAL;
        b.reserved -= claimOf(r.bountyId);
        treasury += r.stake;

        emit RejectionFinalized(reportId, r.stake);
        emit EscrowUpdated(r.bountyId, b.escrow, b.reserved);
    }

    function rule(uint256 disputeId, uint256 reportId, Ruling ruling) external {
        Report storage r = _report(reportId);
        Bounty storage b = bounties[r.bountyId];
        if (msg.sender != b.arbitrator) revert NotArbitrator();
        if (r.status != ReportStatus.DISPUTED || r.disputeId != disputeId) revert WrongStatus();

        uint256 claim = claimOf(r.bountyId);
        uint64 newDeadline = 0;

        if (ruling == Ruling.UPHELD) {
            r.status = ReportStatus.ACCEPTED;
            b.escrow -= claim;
            b.reserved -= claim;
            uint256 amount = claim + r.stake;
            _credit(r.hunter, amount, CREDIT_REWARD);
            emit ReportAccepted(reportId, r.bountyId, r.hunter, amount);
        } else if (ruling == Ruling.DISMISSED) {
            r.status = ReportStatus.REJECTION_FINAL;
            b.reserved -= claim;
            treasury += r.stake;
        } else if (ruling == Ruling.NO_QUORUM) {
            if (r.rounds < MAX_ROUNDS) {
                r.status = ReportStatus.REJECTED;
                r.rejectedAt = uint64(block.timestamp);
                newDeadline = uint64(block.timestamp) + b.disputeWindow;
            } else {
                r.status = ReportStatus.NO_DECISION;
                b.reserved -= claim;
                _credit(r.hunter, r.stake, CREDIT_STAKE_REFUND);
            }
        } else {
            revert WrongStatus();
        }

        emit Ruled(reportId, disputeId, ruling, r.status, newDeadline);
        emit EscrowUpdated(r.bountyId, b.escrow, b.reserved);
    }

    function withdraw() external nonReentrant {
        uint256 amount = credits[msg.sender];
        if (amount == 0) revert NothingToWithdraw();
        credits[msg.sender] = 0;
        (bool ok,) = payable(msg.sender).call{value: amount}("");
        if (!ok) revert TransferFailed();
        emit Withdrawn(msg.sender, amount);
    }

    function _setParams(uint16 stakeBps, uint32 disputeWindow) private {
        if (stakeBps < MIN_STAKE_BPS || stakeBps > MAX_STAKE_BPS) revert InvalidParams();
        if (disputeWindow < MIN_DISPUTE_WINDOW || disputeWindow > MAX_DISPUTE_WINDOW) revert InvalidParams();
        params = Params({stakeBps: stakeBps, disputeWindow: disputeWindow});
        emit ParamsUpdated(stakeBps, disputeWindow);
    }

    function _setArbitrator(address arbitrator) private {
        if (arbitrator == address(0)) revert InvalidParams();
        currentArbitrator = arbitrator;
        emit ArbitratorSet(arbitrator);
    }

    function _credit(address account, uint256 amount, uint8 reason) private {
        credits[account] += amount;
        emit Credited(account, amount, reason);
    }

    function _report(uint256 reportId) private view returns (Report storage r) {
        r = reports[reportId];
        if (r.hunter == address(0)) revert UnknownReport();
    }

    function _companyBounty(uint256 bountyId) private view returns (Bounty storage b) {
        b = bounties[bountyId];
        if (b.company == address(0)) revert UnknownBounty();
        if (msg.sender != b.company) revert NotCompany();
    }
}
