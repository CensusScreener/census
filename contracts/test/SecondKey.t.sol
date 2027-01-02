// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {Test} from "forge-std/Test.sol";
import {SecondKey} from "../src/SecondKey.sol";

/// @dev Stands in for the function of X Layer, which a test node does not have: right when the signature begins with the
///      hash of key and message. The real one is asked in test/live/second-key.ts.
contract Stand {
    fallback(bytes calldata d) external returns (bytes memory) {
        require(d.length == 64 + 7856, "length");
        return abi.encode(uint256(bytes32(d[64:96]) == keccak256(d[:64]) ? 1 : 0));
    }
}
contract Silent { fallback() external {} }
contract Short { fallback(bytes calldata) external returns (bytes memory) { return hex"01"; } }
contract Two { fallback(bytes calldata) external returns (bytes memory) { return abi.encode(uint256(2)); } }
contract Angry { fallback() external { revert(); } }

contract SecondKeyTest is Test {
    SecondKey s;
    uint256 constant PK = 0xA11CE;
    uint256 constant THIEF = 0xBAD;
    address me;
    bytes32 constant KEY = keccak256("key");
    bytes32 constant OTHER = keccak256("other");
    bytes32 constant PAGE = keccak256("page");
    bytes32 constant TEXT = keccak256("content");

    function setUp() public {
        vm.warp(1_800_000_000);
        s = new SecondKey();
        me = vm.addr(PK);
        vm.etch(s.CHECK(), address(new Stand()).code);
    }

    function pq(bytes32 key, bytes32 m) internal pure returns (bytes memory b) {
        b = new bytes(7856);
        bytes32 x = keccak256(abi.encodePacked(key, m));
        assembly { mstore(add(b, 32), x) }
    }
    function dec(uint256 v) internal pure returns (string memory) { return vm.toString(v); }
    function ec(uint256 pk, bytes memory text) internal pure returns (bytes memory) {
        (uint8 v, bytes32 r, bytes32 x) = vm.sign(pk, keccak256(abi.encodePacked("\x19Ethereum Signed Message:\n", dec(text.length), text)));
        return abi.encodePacked(r, x, v);
    }
    function count() internal view returns (uint64 n) { (,,, n) = s.keyOf(me); }
    function key() internal view returns (bytes32 k) { (k,,,) = s.keyOf(me); }
    function add() internal { s.add(me, KEY, ec(PK, s.addText(KEY, count())), pq(KEY, s.addDigest(me, KEY))); }

    // ---------------------------------------------------------------- adding

    function test_add() public {
        bytes memory w = ec(PK, s.addText(KEY, 0));
        bytes memory k = pq(KEY, s.addDigest(me, KEY));
        vm.expectEmit();
        emit SecondKey.KeyAdded(me, KEY);
        vm.prank(address(0x999)); // whoever pays the fee has no say
        s.add(me, KEY, w, k);
        (bytes32 a, uint64 since, uint64 lost, uint64 n) = s.keyOf(me);
        assertEq(a, KEY); assertEq(since, 1_800_000_000); assertEq(lost, 0); assertEq(n, 1);
        vm.expectRevert(SecondKey.HasKey.selector);
        s.add(me, OTHER, w, k);
    }
    function test_add_needs_the_wallet_and_the_key() public {
        bytes memory w = ec(PK, s.addText(KEY, 0));
        bytes memory k = pq(KEY, s.addDigest(me, KEY));
        bytes memory thief = ec(THIEF, s.addText(KEY, 0));
        vm.expectRevert(SecondKey.WrongWallet.selector);
        s.add(me, KEY, thief, k);
        bytes memory no = pq(OTHER, s.addDigest(me, KEY));
        vm.expectRevert(SecondKey.WrongKey.selector);
        s.add(me, KEY, w, no);
        vm.expectRevert(SecondKey.WrongWallet.selector);
        s.add(me, OTHER, w, k);
        vm.expectRevert(SecondKey.WrongWallet.selector);
        s.add(address(0), KEY, w, k);
        vm.expectRevert(SecondKey.NoKey.selector);
        s.add(me, 0, w, k);
        assertEq(key(), 0); assertEq(count(), 0);
    }
    function test_wallet_signature_of_the_wrong_length_or_shape() public {
        bytes memory k = pq(KEY, s.addDigest(me, KEY));
        vm.expectRevert(SecondKey.WrongWallet.selector);
        s.add(me, KEY, "", k);
        vm.expectRevert(SecondKey.WrongWallet.selector);
        s.add(me, KEY, new bytes(64), k);
        vm.expectRevert(SecondKey.WrongWallet.selector);
        s.add(me, KEY, new bytes(65), k);
    }
    function test_wallets_that_count_v_from_zero() public {
        bytes memory w = ec(PK, s.addText(KEY, 0));
        w[64] = bytes1(uint8(w[64]) - 27);
        s.add(me, KEY, w, pq(KEY, s.addDigest(me, KEY)));
        assertEq(key(), KEY);
    }

    // ---------------------------------------------------------------- sealing

    function test_seal() public {
        add();
        bytes memory k = pq(KEY, s.sealDigest(me, PAGE, TEXT));
        vm.expectEmit();
        emit SecondKey.Sealed(me, PAGE, TEXT, KEY);
        vm.prank(address(0x999));
        s.seal(me, PAGE, TEXT, k);
        assertEq(s.sealedAt(s.sealId(me, KEY, PAGE, TEXT)), 1_800_000_000);
        assertEq(s.sealedAt(s.sealId(me, KEY, PAGE, OTHER)), 0);
        vm.expectRevert(SecondKey.WrongKey.selector);
        s.seal(me, PAGE, TEXT, k); // once only
    }
    function test_a_seal_fits_one_page_one_content_one_wallet() public {
        add();
        bytes memory k = pq(KEY, s.sealDigest(me, PAGE, TEXT));
        vm.expectRevert(SecondKey.WrongKey.selector);
        s.seal(me, OTHER, TEXT, k);
        vm.expectRevert(SecondKey.WrongKey.selector);
        s.seal(me, PAGE, OTHER, k);
        vm.expectRevert(SecondKey.NoKey.selector);
        s.seal(address(0x5), PAGE, TEXT, k);
        vm.expectRevert(SecondKey.NoContent.selector);
        s.seal(me, PAGE, 0, k);
        bytes memory thief = pq(OTHER, s.sealDigest(me, PAGE, TEXT));
        vm.expectRevert(SecondKey.WrongKey.selector);
        s.seal(me, PAGE, TEXT, thief);
    }
    function test_another_contract_or_chain_is_another_signature() public {
        add();
        SecondKey b = new SecondKey();
        b.add(me, KEY, ec(PK, b.addText(KEY, 0)), pq(KEY, b.addDigest(me, KEY)));
        assertTrue(b.sealDigest(me, PAGE, TEXT) != s.sealDigest(me, PAGE, TEXT));
        bytes32 here = s.sealDigest(me, PAGE, TEXT);
        vm.chainId(5);
        assertTrue(here != s.sealDigest(me, PAGE, TEXT));
    }
    function test_old_seals_do_not_count_for_a_new_key() public {
        add();
        s.seal(me, PAGE, TEXT, pq(KEY, s.sealDigest(me, PAGE, TEXT)));
        s.remove(me, ec(PK, s.removeText(KEY, count())), pq(KEY, s.removeDigest(me)));
        s.add(me, OTHER, ec(PK, s.addText(OTHER, count())), pq(OTHER, s.addDigest(me, OTHER)));
        assertEq(s.sealedAt(s.sealId(me, OTHER, PAGE, TEXT)), 0);
    }

    // ---------------------------------------------------------------- removing

    function test_remove_needs_both() public {
        add();
        bytes memory w = ec(PK, s.removeText(KEY, 1));
        bytes memory k = pq(KEY, s.removeDigest(me));
        bytes memory no = pq(OTHER, s.removeDigest(me));
        vm.expectRevert(SecondKey.WrongKey.selector);
        s.remove(me, w, no);
        bytes memory thief = ec(THIEF, s.removeText(KEY, 1));
        vm.expectRevert(SecondKey.WrongWallet.selector);
        s.remove(me, thief, k);
        vm.expectEmit();
        emit SecondKey.KeyRemoved(me, KEY, false);
        s.remove(me, w, k);
        assertEq(key(), 0); assertEq(count(), 2);
        vm.expectRevert(SecondKey.NoKey.selector);
        s.remove(me, w, k);
    }
    function test_nothing_can_be_sent_again_after_coming_back() public {
        bytes memory w = ec(PK, s.addText(KEY, 0));
        bytes memory k = pq(KEY, s.addDigest(me, KEY));
        s.add(me, KEY, w, k);
        s.remove(me, ec(PK, s.removeText(KEY, 1)), pq(KEY, s.removeDigest(me)));
        vm.expectRevert(SecondKey.WrongWallet.selector);
        s.add(me, KEY, w, k);
    }

    // ---------------------------------------------------------------- a lost key, and a thief who says it is lost

    function test_a_lost_key_goes_after_seven_days() public {
        add();
        bytes memory w = ec(PK, s.lossText(KEY, 1));
        vm.expectEmit();
        emit SecondKey.LossReported(me, 1_800_000_000 + 7 days);
        s.reportLoss(me, w);
        vm.expectRevert(SecondKey.AlreadyReported.selector);
        s.reportLoss(me, w);
        vm.warp(1_800_000_000 + 7 days - 1);
        vm.expectRevert(SecondKey.TooEarly.selector);
        s.finishLoss(me);
        vm.warp(1_800_000_000 + 7 days);
        s.finishLoss(me);
        assertEq(key(), 0);
        vm.expectRevert(SecondKey.NotReported.selector);
        s.finishLoss(me);
        add();
        assertEq(key(), KEY);
    }
    function test_a_thief_with_the_wallet_is_stopped_by_the_key() public {
        add();
        s.reportLoss(me, ec(PK, s.lossText(KEY, 1)));
        // the key still counts while the seven days run
        s.seal(me, PAGE, TEXT, pq(KEY, s.sealDigest(me, PAGE, TEXT)));
        bytes memory no = pq(OTHER, s.stopDigest(me));
        vm.expectRevert(SecondKey.WrongKey.selector);
        s.stopLoss(me, no);
        s.stopLoss(me, pq(KEY, s.stopDigest(me)));
        vm.warp(block.timestamp + 30 days);
        vm.expectRevert(SecondKey.NotReported.selector);
        s.finishLoss(me);
        assertEq(key(), KEY);
        vm.expectRevert(SecondKey.NotReported.selector);
        s.stopLoss(me, no);
    }
    function test_only_the_wallet_reports_a_loss() public {
        add();
        bytes memory thief = ec(THIEF, s.lossText(KEY, 1));
        vm.expectRevert(SecondKey.WrongWallet.selector);
        s.reportLoss(me, thief);
        vm.expectRevert(SecondKey.NoKey.selector);
        s.reportLoss(address(0x5), thief);
    }

    // ---------------------------------------------------------------- the check itself

    function test_only_a_clear_yes_is_a_yes() public {
        bytes memory good = pq(KEY, TEXT);
        assertTrue(s.check(KEY, TEXT, good));
        assertFalse(s.check(KEY, OTHER, good));
        assertFalse(s.check(KEY, TEXT, ""));
        assertFalse(s.check(KEY, TEXT, new bytes(7855)));
        assertFalse(s.check(KEY, TEXT, abi.encodePacked(good, uint8(0))));
        address at = s.CHECK();
        vm.etch(at, "");
        assertFalse(s.check(KEY, TEXT, good), "a chain without it");
        vm.etch(at, address(new Silent()).code);
        assertFalse(s.check(KEY, TEXT, good), "an empty answer");
        vm.etch(at, address(new Short()).code);
        assertFalse(s.check(KEY, TEXT, good), "a short answer");
        vm.etch(at, address(new Two()).code);
        assertFalse(s.check(KEY, TEXT, good), "another number");
        vm.etch(at, address(new Angry()).code);
        assertFalse(s.check(KEY, TEXT, good), "a failure");
    }
    function test_texts() public view {
        assertEq(string(s.addText(KEY, 10)), string.concat("Census\n\nAdd a second key to this wallet. From now on my Census pages change only when this key signs too.\n\nKey: ", vm.toString(KEY), "\nContract: ", vm.toLowercase(vm.toString(address(s))), "\nChain: 31337\nNumber: 10\n\nThis is a signature, not a transaction. It moves nothing and costs nothing."));
    }
    function testFuzz_strangers_change_nothing(address wallet, bytes32 k, bytes32 page, bytes calldata a, bytes calldata b) public {
        add();
        try s.add(wallet, k, a, b) { fail(); } catch {}
        try s.seal(wallet, page, TEXT, b) { fail(); } catch {}
        try s.seal(me, page, TEXT, b) { fail(); } catch {}
        try s.remove(me, a, b) { fail(); } catch {}
        try s.reportLoss(me, a) { fail(); } catch {}
        try s.stopLoss(me, b) { fail(); } catch {}
        try s.finishLoss(me) { fail(); } catch {}
        assertEq(key(), KEY); assertEq(count(), 1);
    }
    function test_takes_no_money() public {
        (bool ok,) = address(s).call{value: 1}("");
        assertFalse(ok);
    }
}
