// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {Ownable2Step} from "@openzeppelin/contracts/access/Ownable2Step.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";

import {IArbitrable, IArbitrator, Ruling} from "./Arbitration.sol";

contract DisputeManager is IArbitrator, Ownable2Step, ReentrancyGuard {
    struct Params {
        uint96 disputeFee;
        uint32 votingPeriod;
        uint8 minPanel;
    }

    struct Arbitrator {
        uint64 sinceSeq;
        uint64 removedSeq;
    }

    struct Dispute {
        address arbitrable;
        uint256 reportId;
        address hunter;
        address company;
        uint64 openedSeq;
        uint64 deadline;
        uint32 eligible;
        uint32 quorum;
        uint32 upheld;
        uint32 dismissed;
        uint96 pot;
        uint96 paidOut;
        Ruling ruling;
    }

    uint96 public constant MAX_DISPUTE_FEE = 0.1 ether;
    uint32 public constant MIN_VOTING_PERIOD = 60;
    uint32 public constant MAX_VOTING_PERIOD = 30 days;
    uint8 public constant MIN_PANEL = 3;
    uint8 public constant MAX_PANEL = 15;

    uint8 public constant VOTE_UPHELD = 1;
    uint8 public constant VOTE_DISMISSED = 2;
    uint8 public constant VOTE_CLAIMED = 10;

    uint8 public constant CREDIT_FEE_SHARE = 1;
    uint8 public constant CREDIT_FEE_REFUND = 2;

    Params public params;
    uint64 public roleSeq;
    uint32 public activeCount;

    mapping(address => bool) public isArbitrable;
    mapping(address => Arbitrator) public arbitrators;
    mapping(uint256 => Dispute) public disputes;
    uint256 public disputeCount;
    mapping(uint256 => mapping(address => uint8)) public voteOf;
    mapping(address => uint256) public credits;

    event ParamsUpdated(uint96 disputeFee, uint32 votingPeriod, uint8 minPanel);
    event ArbitrableSet(address indexed arbitrable, bool allowed);
    event ArbitratorAdded(address indexed arbitrator, uint64 seq);
    event ArbitratorRemoved(address indexed arbitrator, uint64 seq);
    event DisputeCreated(
        uint256 indexed disputeId,
        address indexed arbitrable,
        uint256 indexed reportId,
        address hunter,
        address company,
        bytes32 evidenceHash,
        uint64 openedSeq,
        uint32 eligible,
        uint32 quorum,
        uint64 deadline,
        uint96 pot
    );
    event VoteCast(uint256 indexed disputeId, address indexed arbitrator, bool upheld);
    event DisputeResolved(uint256 indexed disputeId, Ruling ruling, uint32 upheld, uint32 dismissed);
    event FeeClaimed(uint256 indexed disputeId, address indexed arbitrator, uint256 amount);
    event Credited(address indexed account, uint256 amount, uint8 reason);
    event Withdrawn(address indexed account, uint256 amount);

    error InvalidParams();
    error NotArbitrable();
    error AlreadyActive();
    error NotActive();
    error PanelTooSmall();
    error UnknownDispute();
    error AlreadyResolved();
    error VotingClosed();
    error NotEligible();
    error AlreadyVoted();
    error TooEarly();
    error NothingToClaim();
    error NothingToWithdraw();
    error TransferFailed();

    modifier onlyArbitrable() {
        if (!isArbitrable[msg.sender]) revert NotArbitrable();
        _;
    }

    constructor(uint96 disputeFee_, uint32 votingPeriod, uint8 minPanel) Ownable(msg.sender) {
        _setParams(disputeFee_, votingPeriod, minPanel);
    }

    function setParams(uint96 disputeFee_, uint32 votingPeriod, uint8 minPanel) external onlyOwner {
        _setParams(disputeFee_, votingPeriod, minPanel);
    }

    function setArbitrable(address arbitrable, bool allowed) external onlyOwner {
        if (arbitrable == address(0)) revert InvalidParams();
        isArbitrable[arbitrable] = allowed;
        emit ArbitrableSet(arbitrable, allowed);
    }

    function addArbitrator(address account) external onlyOwner {
        if (account == address(0)) revert InvalidParams();
        if (isActive(account)) revert AlreadyActive();
        uint64 seq = ++roleSeq;
        arbitrators[account] = Arbitrator({sinceSeq: seq, removedSeq: 0});
        activeCount += 1;
        emit ArbitratorAdded(account, seq);
    }

    function removeArbitrator(address account) external onlyOwner {
        if (!isActive(account)) revert NotActive();
        uint64 seq = ++roleSeq;
        arbitrators[account].removedSeq = seq;
        activeCount -= 1;
        emit ArbitratorRemoved(account, seq);
    }

    function disputeFee() external view returns (uint96) {
        return params.disputeFee;
    }

    function isActive(address account) public view returns (bool) {
        Arbitrator storage a = arbitrators[account];
        return a.sinceSeq != 0 && a.removedSeq == 0;
    }

    function eligibleCount(address hunter, address company) public view returns (uint32 eligible) {
        eligible = activeCount;
        if (isActive(hunter)) eligible -= 1;
        if (company != hunter && isActive(company)) eligible -= 1;
    }

    function isAvailable(address hunter, address company) external view returns (bool) {
        return eligibleCount(hunter, company) >= params.minPanel;
    }

    function canVote(uint256 disputeId, address account) public view returns (bool) {
        Dispute storage d = disputes[disputeId];
        if (account == d.hunter || account == d.company) return false;
        Arbitrator storage a = arbitrators[account];
        if (a.sinceSeq == 0 || a.sinceSeq > d.openedSeq) return false;
        return a.removedSeq == 0 || a.removedSeq > d.openedSeq;
    }

    function createDispute(uint256 reportId, address hunter, address company, bytes32 evidenceHash)
        external
        payable
        onlyArbitrable
        returns (uint256 disputeId)
    {
        uint32 eligible = eligibleCount(hunter, company);
        if (eligible < params.minPanel) revert PanelTooSmall();

        disputeId = ++disputeCount;
        uint32 quorum = eligible / 2 + 1;
        uint64 deadline = uint64(block.timestamp) + params.votingPeriod;
        disputes[disputeId] = Dispute({
            arbitrable: msg.sender,
            reportId: reportId,
            hunter: hunter,
            company: company,
            openedSeq: roleSeq,
            deadline: deadline,
            eligible: eligible,
            quorum: quorum,
            upheld: 0,
            dismissed: 0,
            pot: uint96(msg.value),
            paidOut: 0,
            ruling: Ruling.NONE
        });

        emit DisputeCreated(
            disputeId,
            msg.sender,
            reportId,
            hunter,
            company,
            evidenceHash,
            roleSeq,
            eligible,
            quorum,
            deadline,
            uint96(msg.value)
        );
    }

    function vote(uint256 disputeId, bool upheld) external {
        Dispute storage d = _dispute(disputeId);
        if (d.ruling != Ruling.NONE) revert AlreadyResolved();
        if (block.timestamp > d.deadline) revert VotingClosed();
        if (!canVote(disputeId, msg.sender)) revert NotEligible();
        if (voteOf[disputeId][msg.sender] != 0) revert AlreadyVoted();

        if (upheld) {
            voteOf[disputeId][msg.sender] = VOTE_UPHELD;
            d.upheld += 1;
        } else {
            voteOf[disputeId][msg.sender] = VOTE_DISMISSED;
            d.dismissed += 1;
        }
        emit VoteCast(disputeId, msg.sender, upheld);
    }

    function resolve(uint256 disputeId) external nonReentrant {
        Dispute storage d = _dispute(disputeId);
        if (d.ruling != Ruling.NONE) revert AlreadyResolved();
        bool decided = d.upheld >= d.quorum || d.dismissed >= d.quorum;
        if (!decided && block.timestamp <= d.deadline) revert TooEarly();

        Ruling ruling;
        if (uint256(d.upheld) + d.dismissed < d.quorum) {
            ruling = Ruling.NO_QUORUM;
            d.paidOut = d.pot;
            _credit(d.hunter, d.pot, CREDIT_FEE_REFUND);
        } else if (d.upheld > d.dismissed) {
            ruling = Ruling.UPHELD;
        } else {
            ruling = Ruling.DISMISSED;
        }
        d.ruling = ruling;

        emit DisputeResolved(disputeId, ruling, d.upheld, d.dismissed);
        IArbitrable(d.arbitrable).rule(disputeId, d.reportId, ruling);
    }

    function claimFee(uint256 disputeId) external {
        Dispute storage d = _dispute(disputeId);
        if (d.ruling != Ruling.UPHELD && d.ruling != Ruling.DISMISSED) revert NothingToClaim();
        uint8 cast = voteOf[disputeId][msg.sender];
        if (cast != VOTE_UPHELD && cast != VOTE_DISMISSED) revert NothingToClaim();

        voteOf[disputeId][msg.sender] = cast + VOTE_CLAIMED;
        uint96 share = d.pot / (d.upheld + d.dismissed);
        d.paidOut += share;
        _credit(msg.sender, share, CREDIT_FEE_SHARE);
        emit FeeClaimed(disputeId, msg.sender, share);
    }

    function withdraw() external nonReentrant {
        uint256 amount = credits[msg.sender];
        if (amount == 0) revert NothingToWithdraw();
        credits[msg.sender] = 0;
        (bool ok,) = payable(msg.sender).call{value: amount}("");
        if (!ok) revert TransferFailed();
        emit Withdrawn(msg.sender, amount);
    }

    function _setParams(uint96 disputeFee_, uint32 votingPeriod, uint8 minPanel) private {
        if (disputeFee_ == 0 || disputeFee_ > MAX_DISPUTE_FEE) revert InvalidParams();
        if (votingPeriod < MIN_VOTING_PERIOD || votingPeriod > MAX_VOTING_PERIOD) revert InvalidParams();
        if (minPanel < MIN_PANEL || minPanel > MAX_PANEL) revert InvalidParams();
        params = Params({disputeFee: disputeFee_, votingPeriod: votingPeriod, minPanel: minPanel});
        emit ParamsUpdated(disputeFee_, votingPeriod, minPanel);
    }

    function _credit(address account, uint256 amount, uint8 reason) private {
        credits[account] += amount;
        emit Credited(account, amount, reason);
    }

    function _dispute(uint256 disputeId) private view returns (Dispute storage d) {
        d = disputes[disputeId];
        if (d.arbitrable == address(0)) revert UnknownDispute();
    }
}
