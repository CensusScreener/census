// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {Test, Vm} from "forge-std/Test.sol";
import {CensusBurner, IFlapPortal} from "../src/CensusBurner.sol";
import {MockPortal, MockToken, MockWOKB, MockPair, IHook} from "./Mocks.sol";

contract Reenter is IHook {
    CensusBurner b; uint256 public tries; bytes4 public last; bool public findPoolToo;
    constructor(CensusBurner b_) { b = b_; }
    function onMove(address, address, uint256) external {
        ++tries;
        try b.burn{value: 0.01 ether}(CensusBurner.Order(1, 196, bytes32(uint256(7)), 0, 0, address(0), false, 0, type(uint64).max)) { last = 0x11111111; }
        catch (bytes memory e) { last = bytes4(e); }
        try b.findPool() { findPoolToo = true; } catch {}
    }
    receive() external payable {}
}
contract NoRefund { function go(CensusBurner b, CensusBurner.Order calldata o) external payable { b.burn{value: msg.value}(o); } }
contract Bomb { receive() external payable { assembly { revert(0, 1000000) } } }
contract BigAnswer { receive() external payable { assembly { return(0, 200000) } } }

contract CensusBurnerTest is Test {
    CensusBurner b; MockPortal portal; MockToken coin; MockWOKB wokb;
    address constant DEAD = 0x000000000000000000000000000000000000dEaD;
    address alice = makeAddr("alice"); address bob = makeAddr("bob");
    bytes32 constant TOKEN = bytes32(uint256(uint160(0x1234567890123456789012345678901234567890)));
    uint256 constant PAGE_PRICE = 1 ether; uint256 constant ASK = 0.02 ether; uint256 constant CALL = 0.02 ether; uint256 constant PART = 0.01 ether;

    function setUp() public {
        wokb = new MockWOKB(); portal = new MockPortal(wokb, 400); coin = portal.token();
        b = new CensusBurner(address(coin), address(portal), address(wokb), PAGE_PRICE, ASK, CALL, PART);
        vm.deal(alice, 1000 ether); vm.deal(bob, 1000 ether);
    }
    function order(uint8 kind) internal pure returns (CensusBurner.Order memory o) {
        o.kind = kind; o.chain = 196; o.token = TOKEN; o.deadline = type(uint64).max; if (kind == 2) o.ref = keccak256("question");
    }
    function graduate() internal { vm.deal(address(this), 1000 ether); portal.swapExactInput{value: 400 ether}(IFlapPortal.ExactInputParams(address(0), address(coin), 400 ether, 0, "")); assertEq(portal.status(), 4); }
    receive() external payable {}
    function clean() internal view { assertEq(address(b).balance, 0, "okb left"); assertEq(coin.balanceOf(address(b)), 0, "coins left"); assertEq(wokb.balanceOf(address(b)), 0, "wokb left"); }

    // ---- what it is for
    function test_whole_page_on_the_curve() public {
        vm.prank(alice); (uint256 id, uint256 out) = b.burn{value: PAGE_PRICE}(order(1));
        assertEq(id, 1); assertGt(out, 0); assertEq(coin.balanceOf(DEAD), out); assertEq(b.missing(196, TOKEN), 0);
        assertEq(b.totalOkb(), PAGE_PRICE); assertEq(b.totalBurned(), out); clean();
    }
    function test_event_says_everything() public {
        CensusBurner.Order memory o = order(2);
        vm.recordLogs(); vm.prank(alice); (uint256 id, uint256 out) = b.burn{value: ASK}(o);
        Vm.Log[] memory l = vm.getRecordedLogs(); bool seen;
        for (uint256 i; i < l.length; ++i) if (l[i].topics[0] == CensusBurner.Burned.selector) {
            seen = true; assertEq(uint256(l[i].topics[1]), id); assertEq(l[i].topics[2], b.pageId(196, TOKEN)); assertEq(address(uint160(uint256(l[i].topics[3]))), alice);
            (uint8 k, uint64 c, bytes32 t, bytes32 ref, bytes32 payer, uint256 okb, uint256 burned) = abi.decode(l[i].data, (uint8, uint64, bytes32, bytes32, bytes32, uint256, uint256));
            assertEq(k, 2); assertEq(c, 196); assertEq(t, TOKEN); assertEq(ref, o.ref); assertEq(payer, bytes32(uint256(uint160(alice)))); assertEq(okb, ASK); assertEq(burned, out);
        }
        assertTrue(seen);
    }
    function test_question_and_call_take_exactly_their_price() public {
        uint256 a = alice.balance; vm.prank(alice); b.burn{value: 5 ether}(order(2)); assertEq(a - alice.balance, ASK);
        a = alice.balance; vm.prank(alice); b.burn{value: 5 ether}(order(3)); assertEq(a - alice.balance, CALL); clean();
    }
    function test_solana_token() public {
        CensusBurner.Order memory o = order(1); o.chain = b.SOLANA(); o.token = keccak256("mint"); vm.prank(alice); b.burn{value: 0.1 ether}(o);
        assertEq(b.missing(o.chain, o.token), 0.9 ether); assertEq(b.missing(196, o.token), 1 ether);
    }

    // ---- together
    function test_many_wallets_fill_a_page_and_the_last_never_overpays() public {
        vm.prank(alice); b.burn{value: 0.6 ether}(order(1));
        uint256 x = bob.balance; vm.prank(bob); b.burn{value: 0.7 ether}(order(1)); assertEq(x - bob.balance, 0.4 ether); assertEq(b.missing(196, TOKEN), 0);
        vm.prank(alice); vm.expectRevert(CensusBurner.AlreadyPaid.selector); b.burn{value: 0.4 ether}(order(1)); clean();
    }
    function test_two_last_parts_at_once_keep_their_rate_protection() public {
        vm.prank(alice); b.burn{value: 0.8 ether}(order(1));
        CensusBurner.Order memory o = order(1); uint256 snap = vm.snapshotState(); vm.prank(bob); (, uint256 full) = b.burn{value: 0.2 ether}(o); vm.revertToState(snap);
        o.minOut = full * 99 / 100; // quoted for 0.2, but somebody else pays 0.15 of it first
        vm.prank(alice); b.burn{value: 0.15 ether}(order(1));
        uint256 x = bob.balance; vm.prank(bob); (, uint256 out) = b.burn{value: 0.2 ether}(o);
        assertEq(x - bob.balance, 0.05 ether); assertGe(out * 4, o.minOut); clean();
    }
    function test_part_below_the_minimum() public {
        vm.prank(alice); vm.expectRevert(abi.encodeWithSelector(CensusBurner.WrongAmount.selector, PART)); b.burn{value: PART - 1}(order(1));
        vm.prank(alice); b.burn{value: PAGE_PRICE - 5}(order(1));
        vm.prank(alice); vm.expectRevert(abi.encodeWithSelector(CensusBurner.WrongAmount.selector, 5)); b.burn{value: 4}(order(1));
    }

    // ---- curve, move to the pool, pool
    function test_works_after_the_move_with_every_pair_fee() public {
        uint16[4] memory fees = [uint16(25), 30, 50, 100];
        for (uint256 i; i < 4; ++i) {
            setUp(); portal.setPairFee(fees[i]); graduate(); uint256 d = coin.balanceOf(DEAD);
            vm.prank(alice); (, uint256 out) = b.burn{value: 0.5 ether}(order(1)); assertEq(b.pool(), address(portal.pair())); assertEq(coin.balanceOf(DEAD) - d, out); clean();
        }
    }
    function test_a_pair_fee_nobody_expected_reverts_and_keeps_the_money() public {
        portal.setPairFee(300); graduate(); uint256 a = alice.balance; vm.prank(alice); vm.expectRevert(CensusBurner.SwapFailed.selector); b.burn{value: 0.5 ether}(order(1)); assertEq(alice.balance, a);
    }
    function test_the_burn_that_fills_the_curve_spends_the_change_in_the_pool() public {
        vm.deal(address(this), 1000 ether);
        // stop just before the end
        uint256 lo = 1 ether; uint256 hi = 200 ether;
        for (uint256 i; i < 60; ++i) { uint256 mid = (lo + hi) / 2; uint256 s = vm.snapshotState(); portal.swapExactInput{value: mid}(IFlapPortal.ExactInputParams(address(0), address(coin), mid, 0, "")); bool done = portal.status() == 4; vm.revertToState(s); if (done) hi = mid; else lo = mid; }
        portal.swapExactInput{value: lo - 0.005 ether}(IFlapPortal.ExactInputParams(address(0), address(coin), lo - 0.005 ether, 0, "")); assertEq(portal.status(), 1);
        uint256 a = alice.balance; vm.prank(alice); (, uint256 out) = b.burn{value: ASK}(order(2));
        assertEq(portal.status(), 4); assertEq(a - alice.balance, ASK, "whole price spent"); assertGt(out, 0); assertEq(b.pool(), address(portal.pair())); clean();
    }
    function test_pool_that_is_not_our_pair_is_never_stored() public {
        graduate(); portal.setPoolOverride(address(new MockPair(address(1), address(wokb), 30)));
        vm.prank(alice); b.burn{value: 0.5 ether}(order(1)); assertEq(b.pool(), address(0)); clean(); // went through the portal instead
    }
    function test_the_pool_is_kept_once_found() public {
        graduate(); b.findPool(); address p = b.pool(); assertEq(p, address(portal.pair()));
        portal.setPoolOverride(address(new MockPair(address(coin), address(wokb), 30))); portal.setStatus(0);
        vm.prank(alice); b.burn{value: 0.5 ether}(order(1)); assertEq(b.pool(), p);
    }

    // ---- tax
    function testFuzz_tax_is_measured_not_assumed(uint16 tax, uint96 amount) public {
        uint256 t = bound(tax, 0, 1000); uint256 v = bound(amount, PART, PAGE_PRICE); graduate(); coin.setTax(t, address(portal.pair()));
        uint256 d = coin.balanceOf(DEAD); vm.recordLogs(); vm.prank(alice); (, uint256 out) = b.burn{value: v}(order(1));
        assertEq(coin.balanceOf(DEAD) - d, out); assertGt(out, 0); clean();
    }
    function test_a_coin_that_keeps_everything_reverts() public {
        graduate(); coin.setTax(10_000, address(portal.pair())); vm.prank(alice); vm.expectRevert(abi.encodeWithSelector(CensusBurner.TooLittle.selector, 0, 0)); b.burn{value: 1 ether}(order(1));
    }

    // ---- bad prices
    function test_sandwich_is_refused() public {
        graduate(); uint256 s = vm.snapshotState(); vm.prank(alice); (, uint256 fair) = b.burn{value: 1 ether}(order(1)); vm.revertToState(s);
        portal.swapExactInput{value: 30 ether}(IFlapPortal.ExactInputParams(address(0), address(coin), 30 ether, 0, "")); // the attacker buys first
        CensusBurner.Order memory o = order(1); o.minOut = fair * 97 / 100; uint256 a = alice.balance; vm.prank(alice); vm.expectPartialRevert(CensusBurner.TooLittle.selector); b.burn{value: 1 ether}(o); assertEq(alice.balance, a);
    }
    function test_late_order_is_refused() public { CensusBurner.Order memory o = order(1); vm.warp(1000); o.deadline = 999; vm.prank(alice); vm.expectRevert(CensusBurner.Expired.selector); b.burn{value: 1 ether}(o); }
    function test_silly_minimum_reverts() public { CensusBurner.Order memory o = order(1); o.minOut = type(uint256).max; vm.prank(alice); vm.expectRevert(); b.burn{value: 2 ether}(o); }

    // ---- wrong input
    function test_wrong_inputs() public {
        CensusBurner.Order memory o = order(1); vm.startPrank(alice);
        o.token = 0; vm.expectRevert(CensusBurner.WrongToken.selector); b.burn{value: 1 ether}(o);
        o.token = keccak256("not an evm address"); vm.expectRevert(CensusBurner.WrongToken.selector); b.burn{value: 1 ether}(o);
        o = order(1); o.chain = 0; vm.expectRevert(CensusBurner.WrongToken.selector); b.burn{value: 1 ether}(o);
        o = order(4); vm.expectRevert(CensusBurner.UnknownKind.selector); b.burn{value: 1 ether}(o);
        o = order(0); vm.expectRevert(CensusBurner.UnknownKind.selector); b.burn{value: 1 ether}(o);
        o = order(2); vm.expectRevert(abi.encodeWithSelector(CensusBurner.WrongAmount.selector, ASK)); b.burn{value: ASK - 1}(o);
        o.ref = 0; vm.expectRevert(CensusBurner.RefMissing.selector); b.burn{value: ASK}(o);
        vm.expectRevert(abi.encodeWithSelector(CensusBurner.WrongAmount.selector, PART)); b.burn(order(1));
    }
    function make(address c, address p, address w, uint256 a, uint256 q, uint256 k, uint256 m) external returns (CensusBurner) { return new CensusBurner(c, p, w, a, q, k, m); }
    function test_constructor_refuses_a_wrong_coin() public {
        vm.expectRevert(); this.make(address(wokb), address(portal), address(wokb), 1, 1, 1, 1);
        vm.expectRevert(CensusBurner.WrongToken.selector); this.make(alice, address(portal), address(wokb), 1, 1, 1, 1);
        portal.setStatus(5); vm.expectRevert(CensusBurner.NotTradable.selector); this.make(address(coin), address(portal), address(wokb), 1, 1, 1, 1);
        portal.setStatus(1); portal.setQuote(address(1)); vm.expectRevert(CensusBurner.NotTradable.selector); this.make(address(coin), address(portal), address(wokb), 1, 1, 1, 1);
        portal.setQuote(address(0)); vm.expectRevert(abi.encodeWithSelector(CensusBurner.WrongAmount.selector, 1)); this.make(address(coin), address(portal), address(wokb), 1, 1, 1, 2);
        assertEq(address(this.make(address(coin), address(portal), address(wokb), 1, 1, 1, 1).census()), address(coin));
    }

    // ---- replay
    function test_a_reference_counts_once_per_payer() public {
        vm.prank(alice); b.burn{value: ASK}(order(2));
        vm.prank(alice); vm.expectRevert(CensusBurner.RefAlreadyUsed.selector); b.burn{value: ASK}(order(2));
        vm.prank(bob); b.burn{value: ASK}(order(2)); // copying somebody's reference does not block them, and buys nothing on the site
    }

    // ---- paying for somebody
    function test_relayed_payment_shows_both_and_refunds_the_person() public {
        CensusBurner.Order memory o = order(1); o.payer = keccak256("solana wallet"); o.refundTo = alice; vm.recordLogs();
        uint256 a = alice.balance; vm.prank(bob); b.burn{value: 1.5 ether}(o); assertEq(alice.balance - a, 0.5 ether);
        Vm.Log[] memory l = vm.getRecordedLogs(); for (uint256 i; i < l.length; ++i) if (l[i].topics[0] == CensusBurner.Burned.selector) { (,,,, bytes32 payer,,) = abi.decode(l[i].data, (uint8, uint64, bytes32, bytes32, bytes32, uint256, uint256)); assertEq(payer, o.payer); assertEq(address(uint160(uint256(l[i].topics[3]))), bob); }
    }

    function test_exact_order_is_refused_whole_instead_of_giving_change() public {
        vm.prank(alice); b.burn{value: 0.6 ether}(order(1)); CensusBurner.Order memory o = order(1); o.exact = true; uint256 x = bob.balance;
        vm.prank(bob); vm.expectRevert(abi.encodeWithSelector(CensusBurner.ChangeRefused.selector, 0.1 ether)); b.burn{value: 0.5 ether}(o); assertEq(bob.balance, x);
        vm.prank(bob); b.burn{value: 0.4 ether}(o); assertEq(b.missing(196, TOKEN), 0);
    }

    // ---- attacks
    function test_reentering_through_the_coin() public { Reenter r = new Reenter(b); vm.deal(address(r), 1 ether); coin.setHook(r); vm.prank(alice); b.burn{value: 0.5 ether}(order(1)); assertGt(r.tries(), 0); assertEq(r.last(), CensusBurner.Reentered.selector); assertFalse(r.findPoolToo()); assertEq(b.burnCount(), 1); clean(); }
    function test_reentering_through_the_portal() public { Reenter r = new Reenter(b); vm.deal(address(r), 1 ether); portal.setHook(r); vm.prank(alice); b.burn{value: 0.5 ether}(order(1)); assertEq(r.last(), CensusBurner.Reentered.selector); assertEq(b.burnCount(), 1); clean(); }
    function test_coin_that_says_no() public { coin.setReturnsFalse(true); uint256 a = alice.balance; vm.prank(alice); vm.expectRevert(); b.burn{value: 1 ether}(order(1)); assertEq(alice.balance, a); }
    function test_coin_that_returns_nothing_still_works() public { coin.setReturnsNothing(true); vm.prank(alice); (, uint256 out) = b.burn{value: 0.5 ether}(order(1)); assertEq(coin.balanceOf(DEAD), out); clean(); }
    function test_refund_that_fails_reverts_everything() public {
        NoRefund n = new NoRefund(); vm.deal(address(this), 10 ether); vm.expectRevert(CensusBurner.TransferFailed.selector); n.go{value: 2 ether}(b, order(1)); assertEq(b.burnCount(), 0);
        CensusBurner.Order memory o = order(1); o.refundTo = address(new Bomb()); vm.prank(alice); vm.expectRevert(CensusBurner.TransferFailed.selector); b.burn{value: 2 ether}(o);
    }
    function test_large_answer_costs_the_receiver_only_its_own_gas() public { CensusBurner.Order memory o = order(1); o.refundTo = address(new BigAnswer()); uint256 g = gasleft(); vm.prank(alice); b.burn{value: 2 ether}(o); assertLt(g - gasleft(), 1_200_000); assertEq(o.refundTo.balance, 1 ether); }
    function test_okb_cannot_be_left_here() public { vm.prank(alice); (bool ok,) = address(b).call{value: 1 ether}(""); assertFalse(ok); vm.deal(address(portal), 10 ether); vm.prank(address(portal)); (ok,) = address(b).call{value: 1 ether}(""); assertFalse(ok); }
    function test_forced_okb_and_stray_coins_change_nothing() public {
        vm.deal(address(b), 3 ether); graduate(); coin.transfer(address(b), 1000 ether);
        uint256 a = alice.balance; vm.prank(alice); b.burn{value: 2 ether}(order(1)); assertEq(a - alice.balance, 1 ether); assertEq(address(b).balance, 3 ether); assertEq(coin.balanceOf(address(b)), 1000 ether); assertEq(b.totalOkb(), 1 ether);
    }
    function test_there_is_no_owner_function() public {
        string[8] memory f = ["owner()", "withdraw()", "setPool(address)", "pause()", "transferOwnership(address)", "sweep(address)", "setPrice(uint256)", "upgradeTo(address)"];
        for (uint256 i; i < 8; ++i) { (bool ok,) = address(b).call(abi.encodeWithSignature(f[i], alice)); assertFalse(ok); }
    }

    // ---- fuzz
    function testFuzz_parts_add_up(uint96[8] memory parts, bool moved) public {
        if (moved) graduate(); uint256 paid; uint256 dead = coin.balanceOf(DEAD); uint256 sum;
        for (uint256 i; i < 8; ++i) {
            uint256 left = PAGE_PRICE - paid; if (left == 0) break; uint256 v = bound(parts[i], left < PART ? left : PART, 2 ether); address who = i % 2 == 0 ? alice : bob; uint256 x = who.balance;
            vm.prank(who); (, uint256 out) = b.burn{value: v}(order(1)); uint256 took = x - who.balance; assertEq(took, v < left ? v : left); paid += took; sum += out;
        }
        assertEq(b.paidFor(b.pageId(196, TOKEN)), paid); assertLe(paid, PAGE_PRICE); assertEq(coin.balanceOf(DEAD) - dead, sum); assertEq(b.totalOkb(), paid); clean();
    }
    function testFuzz_minimum_is_respected(uint96 value, uint256 min, bool moved) public {
        if (moved) graduate(); uint256 v = bound(value, PART, 3 ether); CensusBurner.Order memory o = order(1); o.minOut = bound(min, 0, 1e30); uint256 spent = v < PAGE_PRICE ? v : PAGE_PRICE;
        vm.prank(alice); try b.burn{value: v}(o) returns (uint256, uint256 out) { assertGe(out * v, o.minOut * spent); } catch (bytes memory e) { assertEq(bytes4(e), CensusBurner.TooLittle.selector); }
    }
}

/// Random people burning random things in random order, with buys by others and the move to the pool in between.
contract Crowd is Test {
    CensusBurner public b; MockPortal public portal; MockToken coin; uint256 public spentOutside; uint256 public paidIn; uint256 public deadBySum; uint256 public done; uint256 nonce; mapping(bytes32 => uint256) public seen; bytes32[] public pages;
    constructor(CensusBurner b_, MockPortal p) { b = b_; portal = p; coin = p.token(); vm.deal(address(this), 1e24); }
    receive() external payable {}
    function burn(uint8 kind, uint8 page, uint96 v, uint16 minShare) external {
        CensusBurner.Order memory o; o.kind = uint8(bound(kind, 1, 3)); o.chain = 196; o.token = bytes32(uint256(bound(page, 1, 4))); o.ref = bytes32(++nonce); o.deadline = type(uint64).max; o.minOut = minShare; uint256 value = bound(v, 1, 1.5 ether);
        uint256 x = address(this).balance;
        try b.burn{value: value}(o) returns (uint256, uint256 out) { uint256 t = x - address(this).balance; paidIn += t; deadBySum += out; ++done; if (o.kind == 1) { bytes32 id = b.pageId(196, o.token); if (seen[id] == 0) pages.push(id); seen[id] += t; } } catch { assertEq(address(this).balance, x); }
    }
    function others(uint96 v) external { uint256 value = bound(v, 0.01 ether, 40 ether); try portal.swapExactInput{value: value}(IFlapPortal.ExactInputParams(address(0), address(coin), value, 0, "")) {} catch {} }
    function pageCount() external view returns (uint256) { return pages.length; }
}
contract CensusBurnerInvariant is Test {
    CensusBurner b; MockPortal portal; MockWOKB wokb; Crowd crowd; address constant DEAD = 0x000000000000000000000000000000000000dEaD;
    function setUp() public { wokb = new MockWOKB(); portal = new MockPortal(wokb, 400); b = new CensusBurner(address(portal.token()), address(portal), address(wokb), 1 ether, 0.02 ether, 0.02 ether, 0.01 ether); crowd = new Crowd(b, portal); targetContract(address(crowd)); }
    function invariant_holds_nothing() public view { assertEq(address(b).balance, 0); assertEq(portal.token().balanceOf(address(b)), 0); assertEq(wokb.balanceOf(address(b)), 0); }
    function invariant_books_match() public view { assertEq(b.totalOkb(), crowd.paidIn()); assertEq(b.totalBurned(), crowd.deadBySum()); assertEq(portal.token().balanceOf(DEAD), b.totalBurned()); assertEq(b.burnCount(), crowd.done()); }
    function invariant_no_page_is_overpaid() public view { uint256 n = crowd.pageCount(); for (uint256 i; i < n; ++i) { bytes32 p = crowd.pages(i); assertLe(b.paidFor(p), 1 ether); assertEq(b.paidFor(p), crowd.seen(p)); } }
}
