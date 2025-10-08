// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

/**
 * Minimal Chainlink CCIP Client library types and helpers
 * Sufficient for building messages used by BasicTokenSender.
 * Matches the encoding expected by Chainlink's GenericExtraArgsV2.
 */
library Client {
    struct EVMTokenAmount {
        address token;
        uint256 amount;
    }

    struct GenericExtraArgsV2 {
        uint256 gasLimit;
        bool allowOutOfOrderExecution;
    }

    struct EVM2AnyMessage {
        bytes receiver; // abi-encoded address for EVM chains
        bytes data; // calldata to receiver (empty for pure token transfer)
        EVMTokenAmount[] tokenAmounts; // tokens to send cross-chain
        bytes extraArgs; // encoded GenericExtraArgsV2
        address feeToken; // address(0) for native, or LINK token address
    }

    function _argsToBytes(
        GenericExtraArgsV2 memory extraArgs
    ) internal pure returns (bytes memory) {
        // Encoding compatible with CCIP's GenericExtraArgsV2
        return abi.encode(extraArgs);
    }
}
