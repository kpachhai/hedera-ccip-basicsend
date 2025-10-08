// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

// import {LinkTokenInterface} from "./LinkTokenInterface.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {Client} from "./Client.sol";

/**
 * @title IRouterClient
 * @notice Simplified IRouterClient interface without custom errors
 * @dev Defined inline to avoid import issues with Hedera deployment
 */
interface IRouterClient {
    function isChainSupported(
        uint64 destChainSelector
    ) external view returns (bool supported);

    function getFee(
        uint64 destinationChainSelector,
        Client.EVM2AnyMessage memory message
    ) external view returns (uint256 fee);

    function ccipSend(
        uint64 destinationChainSelector,
        Client.EVM2AnyMessage calldata message
    ) external payable returns (bytes32);
}

/**
 * @title BasicTokenSender
 * @notice Sends tokens cross-chain via CCIP
 */
contract BasicTokenSender {
    using SafeERC20 for IERC20;

    enum PayFeesIn {
        Native,
        LINK
    }

    // Hardcoded addresses for Hedera Testnet
    // Source: https://docs.chain.link/ccip/directory/testnet/chain/hedera-testnet
    address public constant i_router =
        0x802C5F84eAD128Ff36fD6a3f8a418e339f467Ce4;
    address public constant i_link = 0x90a386d59b9A6a4795a011e8f032Fc21ED6FEFb6;

    event TokensTransferred(
        bytes32 indexed messageId,
        uint64 indexed destinationChainSelector,
        address receiver,
        address token,
        uint256 amount,
        uint256 fees
    );

    error NotEnoughBalance(uint256 currentBalance, uint256 calculatedFees);
    error NothingToWithdraw();

    receive() external payable {}

    /**
     * @notice Send tokens to another chain via CCIP
     * @param destinationChainSelector The chain selector of the destination chain
     * @param receiver The address to receive tokens on destination chain
     * @param token The token address to send
     * @param amount The amount of tokens to send
     * @param payFeesIn Whether to pay fees in LINK or native gas token
     */
    function sendTokens(
        uint64 destinationChainSelector,
        address receiver,
        address token,
        uint256 amount,
        PayFeesIn payFeesIn
    ) external returns (bytes32 messageId) {
        // Transfer tokens from sender to this contract
        IERC20(token).safeTransferFrom(msg.sender, address(this), amount);

        // Approve router to spend tokens
        IERC20(token).approve(i_router, amount);

        // Build token amounts array
        Client.EVMTokenAmount[]
            memory tokenAmounts = new Client.EVMTokenAmount[](1);
        tokenAmounts[0] = Client.EVMTokenAmount({token: token, amount: amount});

        // Build CCIP message
        Client.EVM2AnyMessage memory message = Client.EVM2AnyMessage({
            receiver: abi.encode(receiver),
            data: "", // No data, just token transfer
            tokenAmounts: tokenAmounts,
            extraArgs: Client._argsToBytes(
                Client.GenericExtraArgsV2({
                    gasLimit: 0, // No gas needed for receiver
                    allowOutOfOrderExecution: true
                })
            ),
            feeToken: payFeesIn == PayFeesIn.LINK ? i_link : address(0)
        });

        // Calculate fees
        uint256 fees = IRouterClient(i_router).getFee(
            destinationChainSelector,
            message
        );

        // Pay fees
        if (payFeesIn == PayFeesIn.LINK) {
            if (fees > IERC20(i_link).balanceOf(address(this))) {
                revert NotEnoughBalance(
                    IERC20(i_link).balanceOf(address(this)),
                    fees
                );
            }
            IERC20(i_link).approve(i_router, fees);
        } else {
            if (fees > address(this).balance) {
                revert NotEnoughBalance(address(this).balance, fees);
            }
        }

        // Send message
        messageId = IRouterClient(i_router).ccipSend{
            value: payFeesIn == PayFeesIn.LINK ? 0 : fees
        }(destinationChainSelector, message);

        emit TokensTransferred(
            messageId,
            destinationChainSelector,
            receiver,
            token,
            amount,
            fees
        );

        return messageId;
    }

    /**
     * @notice Withdraw tokens from contract (owner only in production)
     */
    function withdrawToken(address token, address to) external {
        uint256 amount = IERC20(token).balanceOf(address(this));
        if (amount == 0) revert NothingToWithdraw();
        IERC20(token).safeTransfer(to, amount);
    }

    /**
     * @notice Withdraw native tokens from contract (owner only in production)
     */
    function withdraw(address payable to) external {
        uint256 amount = address(this).balance;
        if (amount == 0) revert NothingToWithdraw();
        to.transfer(amount);
    }
}
