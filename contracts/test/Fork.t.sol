// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {Test, console2} from "forge-std/Test.sol";
import {CensusBurner, IFlapPortal, IERC20Min, IPair} from "../src/CensusBurner.sol";

interface ILaunch {
    struct V6 {
        string name; string symbol; string meta; uint8 dexThresh; bytes32 salt; uint8 migratorType; address quoteToken; uint256 quoteAmt; address beneficiary;
        bytes permitData; bytes32 extensionID; bytes extensionData; uint8 dexId; uint8 lpFeeProfile; uint16 buyTaxRate; uint16 sellTaxRate; uint64 taxDuration; uint64 antiFarmerDuration;
        uint16 mktBps; uint16 deflationBps; uint16 dividendBps; uint16 lpBps; uint256 minimumShareBalance; address dividendToken; address commissionReceiver; uint8 tokenVersion;
    }
    function newTokenV6(V6 calldata) external payable returns (address);
}

/// The real Flap contracts on X Layer, on a local copy of the chain. Coins are launched here exactly as anybody launches one.
contract ForkTest is Test {
    address constant PORTAL = 0xb30D8c4216E1f21F27444D2FfAee3ad577808678;
    address constant TAX_IMPL = 0x777782e7EbB89802E2379E5fFcF7336538f43333;
    address constant WOKB = 0xe538905cf8410324e03A5A23C1c177a474D59b2b;
    address constant DEAD = 0x000000000000000000000000000000000000dEaD;
    bytes32 constant TOKEN = bytes32(uint256(uint160(0x1234567890123456789012345678901234567890)));
    CensusBurner b; address coin; uint256 held; uint256 heldW; // what already sat on this test's address on the real chain
    address alice = makeAddr("census alice"); address bob = makeAddr("census bob");
    receive() external payable {}

    function setUp() public {
        vm.createSelectFork(vm.envOr("XLAYER_RPC", string("https://rpc.xlayer.tech")), vm.envOr("FORK_BLOCK", uint256(79944190)));
        vm.deal(address(this), 1000 ether); vm.deal(alice, 100 ether); vm.deal(bob, 100 ether);
    }
    function salt() internal pure returns (bytes32 s) {
        bytes32 init = keccak256(abi.encodePacked(hex"3d602d80600a3d3981f3363d3d373d3d3d363d73", TAX_IMPL, hex"5af43d82803e903d91602b57fd5bf3")); s = keccak256("census trial");
        while (true) { address a = address(uint160(uint256(keccak256(abi.encodePacked(bytes1(0xff), PORTAL, s, init))))); if (uint16(uint160(a)) == 0x7777) return s; s = keccak256(abi.encode(s)); }
    }
    function launch(uint16 tax) internal {
        ILaunch.V6 memory p; p.name = "Trial"; p.symbol = "TRIAL"; p.meta = "bafkreibwjuzzns6yf4wytfr5nk6vujb4yja4iejff2k76nshn2z5jkmiy4"; p.dexThresh = 1; p.salt = salt(); p.migratorType = 1; p.beneficiary = address(0xBEEF01);
        p.buyTaxRate = tax; p.sellTaxRate = tax; p.taxDuration = 3650 days; p.mktBps = 10_000; p.tokenVersion = 6;
        coin = ILaunch(PORTAL).newTokenV6(p); b = new CensusBurner(coin, PORTAL, WOKB, 1 ether, 0.02 ether, 0.02 ether, 0.01 ether); held = address(b).balance; heldW = IERC20Min(WOKB).balanceOf(address(b));
    }
    function order(uint8 kind) internal pure returns (CensusBurner.Order memory o) { o.kind = kind; o.chain = 196; o.token = TOKEN; o.deadline = type(uint64).max; if (kind == 2) o.ref = keccak256("q"); }
    function clean() internal view { assertEq(address(b).balance, held); assertEq(IERC20Min(coin).balanceOf(address(b)), 0); assertEq(IERC20Min(WOKB).balanceOf(address(b)), heldW); }
    function fill(uint256 v) internal { IFlapPortal(PORTAL).swapExactInput{value: v}(IFlapPortal.ExactInputParams(address(0), coin, v, 0, "")); }
    function burnAs(address who, uint8 kind, uint256 v) internal returns (uint256 out) { uint256 d = IERC20Min(coin).balanceOf(DEAD); uint256 g = gasleft(); vm.prank(who); (, out) = b.burn{value: v}(order(kind)); console2.log("kind, gas, burned", kind, g - gasleft(), out); assertEq(IERC20Min(coin).balanceOf(DEAD) - d, out); clean(); }

    function life(uint16 tax) internal {
        launch(tax); assertEq(IFlapPortal(PORTAL).getTokenV7(coin).status, 1);
        burnAs(alice, 1, 0.3 ether); burnAs(bob, 2, 0.02 ether); burnAs(bob, 3, 0.02 ether);
        uint256 x = bob.balance; burnAs(bob, 1, 5 ether); assertEq(x - bob.balance, 0.7 ether); assertEq(b.missing(196, TOKEN), 0);
        fill(500 ether); assertEq(IFlapPortal(PORTAL).getTokenV7(coin).status, 4);
        CensusBurner.Order memory o = order(1); o.token = bytes32(uint256(2)); vm.prank(alice); (, uint256 out) = b.burn{value: 0.5 ether}(o); assertGt(out, 0); assertTrue(b.pool() != address(0)); clean(); console2.log("after the move", out, b.pool());
        o = order(3); o.minOut = 1; vm.prank(alice); b.burn{value: 0.02 ether}(o); clean();
    }
    function test_life_of_a_coin_with_1_percent_tax() public { life(100); }
    function test_life_of_a_coin_with_10_percent_tax() public { life(1000); }
    function test_the_burn_that_fills_the_real_curve() public {
        launch(300); uint256 lo = 1 ether; uint256 hi = 200 ether;
        for (uint256 i; i < 40; ++i) { uint256 mid = (lo + hi) / 2; uint256 s = vm.snapshotState(); fill(mid); bool done = IFlapPortal(PORTAL).getTokenV7(coin).status == 4; vm.revertToState(s); if (done) hi = mid; else lo = mid; }
        fill(lo - 0.3 ether); assertEq(IFlapPortal(PORTAL).getTokenV7(coin).status, 1); uint256 x = alice.balance; burnAs(alice, 1, 1 ether); assertEq(x - alice.balance, 1 ether); assertEq(IFlapPortal(PORTAL).getTokenV7(coin).status, 4); assertTrue(b.pool() != address(0));
    }
    function test_real_coins_that_left_the_curve() public {
        address[2] memory c = [0xf86cC5595d974f8963a4992A9284cd9671507777, 0x6cC2e2BBd3F7D851c5a15e48fC83e22645F61111];
        for (uint256 i; i < 2; ++i) { coin = c[i]; b = new CensusBurner(coin, PORTAL, WOKB, 1 ether, 0.02 ether, 0.02 ether, 0.01 ether); held = address(b).balance; heldW = IERC20Min(WOKB).balanceOf(address(b)); burnAs(alice, 1, 1 ether); burnAs(bob, 2, 0.02 ether); }
    }
    function test_sandwich_on_the_real_pool() public {
        coin = 0xf86cC5595d974f8963a4992A9284cd9671507777; b = new CensusBurner(coin, PORTAL, WOKB, 1 ether, 0.02 ether, 0.02 ether, 0.01 ether); held = address(b).balance; heldW = IERC20Min(WOKB).balanceOf(address(b));
        uint256 s = vm.snapshotState(); uint256 fair = burnAs(alice, 1, 1 ether); vm.revertToState(s); fill(20 ether);
        CensusBurner.Order memory o = order(1); o.minOut = fair * 97 / 100; vm.prank(alice); vm.expectPartialRevert(CensusBurner.TooLittle.selector); b.burn{value: 1 ether}(o);
    }
}
