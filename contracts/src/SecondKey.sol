// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

/// @title  SecondKey
/// @notice Gives a wallet a second key that is made to hold up against quantum computers. Once it is there, a change to a
///         Census page of that wallet counts only when this key has signed it too, and the signature is checked here.
/// @dev    The key is SLH-DSA-SHA2-128s (FIPS 205), checked by the function X Layer has built in for it. No owner, no pause,
///         no upgrade, and the contract takes no money. Everything is signed, so anybody may send it and pay the network fee.
contract SecondKey {
    /// @notice X Layer's own check: 32 bytes of key, 32 bytes of message, 7,856 bytes of signature.
    address public constant CHECK = 0x786C617965720000000000000000000000000101;
    uint256 public constant SIGNATURE_LENGTH = 7856;
    /// @notice How long everybody can see that a key is about to be removed without its own signature.
    uint64 public constant WAIT = 7 days;

    bytes32 private constant ADD = keccak256("Census SecondKey: add");
    bytes32 private constant SEAL = keccak256("Census SecondKey: seal");
    bytes32 private constant REMOVE = keccak256("Census SecondKey: remove");
    bytes32 private constant STOP = keccak256("Census SecondKey: stop");

    struct Held {
        bytes32 key;
        uint64 since;
        /// @dev When the key may be removed without its signature. Zero while nobody has asked.
        uint64 lostAt;
        /// @dev Goes up with everything that is signed, so nothing can be sent twice.
        uint64 count;
    }

    mapping(address wallet => Held) private held;
    /// @notice When a wallet's second key signed this content for this page. Zero if it never did. By sealId().
    mapping(bytes32 => uint64) public sealedAt;

    event KeyAdded(address indexed wallet, bytes32 key);
    event KeyRemoved(address indexed wallet, bytes32 key, bool lost);
    event LossReported(address indexed wallet, uint64 removableAt);
    event LossStopped(address indexed wallet);
    event Sealed(address indexed wallet, bytes32 indexed page, bytes32 content, bytes32 key);

    error HasKey();
    error NoKey();
    error NoContent();
    error WrongWallet();
    error WrongKey();
    error AlreadyReported();
    error NotReported();
    error TooEarly();

    // ---------------------------------------------------------------- what can be done

    /// @notice Adds a second key. The wallet signs a text that names the key, and the key signs that it belongs to the wallet.
    function add(address wallet, bytes32 key, bytes calldata walletSig, bytes calldata keySig) external {
        Held storage h = held[wallet];
        if (h.key != 0) revert HasKey();
        if (key == 0) revert NoKey();
        uint64 n = h.count++;
        _wallet(wallet, addText(key, n), walletSig);
        _key(key, _digest(ADD, wallet, 0, key, n), keySig);
        h.key = key;
        h.since = uint64(block.timestamp);
        emit KeyAdded(wallet, key);
    }

    /// @notice Writes down that the second key of `wallet` signed `content` for `page`.
    function seal(address wallet, bytes32 page, bytes32 content, bytes calldata keySig) external {
        Held storage h = held[wallet];
        bytes32 key = h.key;
        if (key == 0) revert NoKey();
        if (content == 0) revert NoContent();
        _key(key, _digest(SEAL, wallet, page, content, h.count++), keySig);
        sealedAt[sealId(wallet, key, page, content)] = uint64(block.timestamp);
        emit Sealed(wallet, page, content, key);
    }

    /// @notice Removes the key at once. Needs both, the wallet and the key.
    function remove(address wallet, bytes calldata walletSig, bytes calldata keySig) external {
        Held storage h = held[wallet];
        bytes32 key = h.key;
        if (key == 0) revert NoKey();
        uint64 n = h.count++;
        _wallet(wallet, removeText(key, n), walletSig);
        _key(key, _digest(REMOVE, wallet, 0, key, n), keySig);
        _clear(h);
        emit KeyRemoved(wallet, key, false);
    }

    /// @notice The key is lost: the wallet alone asks to remove it. It happens after seven days, unless the key says stop.
    function reportLoss(address wallet, bytes calldata walletSig) external {
        Held storage h = held[wallet];
        bytes32 key = h.key;
        if (key == 0) revert NoKey();
        if (h.lostAt != 0) revert AlreadyReported();
        _wallet(wallet, lossText(key, h.count++), walletSig);
        h.lostAt = uint64(block.timestamp) + WAIT;
        emit LossReported(wallet, h.lostAt);
    }

    /// @notice The key is not lost, somebody else used the wallet. The key alone stops the removal.
    function stopLoss(address wallet, bytes calldata keySig) external {
        Held storage h = held[wallet];
        if (h.lostAt == 0) revert NotReported();
        _key(h.key, _digest(STOP, wallet, 0, h.key, h.count++), keySig);
        h.lostAt = 0;
        emit LossStopped(wallet);
    }

    /// @notice Removes a key that was reported lost seven days ago and was not heard of since. Anybody may call it.
    function finishLoss(address wallet) external {
        Held storage h = held[wallet];
        bytes32 key = h.key;
        if (h.lostAt == 0) revert NotReported();
        if (block.timestamp < h.lostAt) revert TooEarly();
        _clear(h);
        emit KeyRemoved(wallet, key, true);
    }

    // ---------------------------------------------------------------- what can be read

    function keyOf(address wallet) external view returns (bytes32 key, uint64 since, uint64 lostAt, uint64 count) {
        Held storage h = held[wallet];
        return (h.key, h.since, h.lostAt, h.count);
    }

    /// @notice The same page number as in the burn contract.
    function pageId(uint64 chain, bytes32 token) external pure returns (bytes32) {
        return keccak256(abi.encode(chain, token));
    }

    function sealId(address wallet, bytes32 key, bytes32 page, bytes32 content) public pure returns (bytes32) {
        return keccak256(abi.encode(wallet, key, page, content));
    }

    /// @notice Is this signature right for this key? Anybody can ask, for any message.
    function check(bytes32 key, bytes32 message, bytes calldata sig) public view returns (bool ok) {
        if (sig.length != SIGNATURE_LENGTH) return false;
        bytes memory input = abi.encodePacked(key, message, sig);
        address at = CHECK;
        assembly ("memory-safe") {
            // Only a full word with the value 1 is a yes. On a chain without the function the answer is empty, and that is a no.
            let went := staticcall(gas(), at, add(input, 32), mload(input), 0, 32)
            ok := and(and(went, eq(returndatasize(), 32)), eq(mload(0), 1))
        }
    }

    // What the second key signs, for its next signature.
    function addDigest(address wallet, bytes32 key) external view returns (bytes32) { return _digest(ADD, wallet, 0, key, held[wallet].count); }
    function sealDigest(address wallet, bytes32 page, bytes32 content) external view returns (bytes32) { return _digest(SEAL, wallet, page, content, held[wallet].count); }
    function removeDigest(address wallet) external view returns (bytes32) { return _digest(REMOVE, wallet, 0, held[wallet].key, held[wallet].count); }
    function stopDigest(address wallet) external view returns (bytes32) { return _digest(STOP, wallet, 0, held[wallet].key, held[wallet].count); }

    // What the wallet signs, in words it can show.
    function addText(bytes32 key, uint64 n) public view returns (bytes memory) {
        return _text("Add a second key to this wallet. From now on my Census pages change only when this key signs too.", key, n);
    }
    function removeText(bytes32 key, uint64 n) public view returns (bytes memory) {
        return _text("Remove the second key from this wallet. My Census pages then need only the wallet again.", key, n);
    }
    function lossText(bytes32 key, uint64 n) public view returns (bytes memory) {
        return _text("I have lost the second key of this wallet. Remove it in seven days, unless the key says stop.", key, n);
    }

    // ---------------------------------------------------------------- inside

    function _clear(Held storage h) private {
        h.key = 0;
        h.since = 0;
        h.lostAt = 0;
    }

    function _digest(bytes32 what, address wallet, bytes32 page, bytes32 value, uint64 n) private view returns (bytes32) {
        return keccak256(abi.encode(what, block.chainid, address(this), wallet, page, value, n));
    }

    function _key(bytes32 key, bytes32 digest, bytes calldata sig) private view {
        if (!check(key, digest, sig)) revert WrongKey();
    }

    function _wallet(address wallet, bytes memory text, bytes calldata sig) private pure {
        if (sig.length != 65 || wallet == address(0)) revert WrongWallet();
        bytes32 hash = keccak256(abi.encodePacked("\x19Ethereum Signed Message:\n", _decimal(text.length), text));
        uint8 v = uint8(sig[64]);
        if (v < 27) v += 27;
        // The count makes every signature good for one time only, so a mirrored one has no use.
        if (ecrecover(hash, v, bytes32(sig[:32]), bytes32(sig[32:64])) != wallet) revert WrongWallet();
    }

    function _text(string memory what, bytes32 key, uint64 n) private view returns (bytes memory) {
        return abi.encodePacked(
            "Census\n\n", what,
            "\n\nKey: ", _hex(uint256(key), 32),
            "\nContract: ", _hex(uint160(address(this)), 20),
            "\nChain: ", _decimal(block.chainid),
            "\nNumber: ", _decimal(n),
            "\n\nThis is a signature, not a transaction. It moves nothing and costs nothing."
        );
    }

    function _hex(uint256 v, uint256 size) private pure returns (bytes memory s) {
        bytes16 digits = "0123456789abcdef";
        s = new bytes(2 + size * 2);
        s[0] = "0";
        s[1] = "x";
        for (uint256 i = s.length; i > 2; v >>= 4) s[--i] = digits[v & 15];
    }

    function _decimal(uint256 v) private pure returns (bytes memory s) {
        uint256 n = 1;
        for (uint256 x = v; x > 9; x /= 10) n++;
        s = new bytes(n);
        for (; n > 0; v /= 10) s[--n] = bytes1(uint8(48 + (v % 10)));
    }
}
