// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {IFlapPortal, IERC20Min, IWrapped, IPair} from "../src/CensusBurner.sol";

interface IHook { function onMove(address from, address to, uint256 amount) external; }

/// Coin with a tax on what leaves or enters its pool, like the real one, and switches to make it hostile.
contract MockToken {
    string public name = "Coin";
    mapping(address => uint256) public balanceOf;
    uint256 public totalSupply;
    uint256 public taxBps;
    address public pair;
    address public taxTo = address(0xFEE);
    IHook public hook;
    bool public returnsFalse;
    bool public returnsNothing;

    constructor(address to, uint256 supply) { balanceOf[to] = supply; totalSupply = supply; }
    function setTax(uint256 b, address p) external { taxBps = b; pair = p; }
    function setHook(IHook h) external { hook = h; }
    function setReturnsFalse(bool b) external { returnsFalse = b; }
    function setReturnsNothing(bool b) external { returnsNothing = b; }

    function transfer(address to, uint256 amount) external returns (bool) {
        if (returnsFalse) return false;
        balanceOf[msg.sender] -= amount;
        uint256 tax = (msg.sender == pair || to == pair) && pair != address(0) ? amount * taxBps / 10_000 : 0;
        balanceOf[to] += amount - tax;
        balanceOf[taxTo] += tax;
        if (address(hook) != address(0)) hook.onMove(msg.sender, to, amount);
        if (returnsNothing && to == 0x000000000000000000000000000000000000dEaD) assembly { return(0, 0) }
        return true;
    }
}

contract MockWOKB {
    mapping(address => uint256) public balanceOf;
    function deposit() external payable { balanceOf[msg.sender] += msg.value; }
    function transfer(address to, uint256 a) external returns (bool) { balanceOf[msg.sender] -= a; balanceOf[to] += a; return true; }
}

contract MockPair {
    address public token0;
    address public token1;
    uint112 r0;
    uint112 r1;
    uint256 public feeBps;

    constructor(address a, address b, uint256 fee) { (token0, token1) = a < b ? (a, b) : (b, a); feeBps = fee; }
    function getReserves() external view returns (uint112, uint112, uint32) { return (r0, r1, 0); }
    function sync() public { r0 = uint112(IERC20Min(token0).balanceOf(address(this))); r1 = uint112(IERC20Min(token1).balanceOf(address(this))); }

    function swap(uint256 out0, uint256 out1, address to, bytes calldata) external {
        require(out0 < r0 && out1 < r1, "LIQUIDITY");
        uint256 k = uint256(r0) * r1;
        if (out0 > 0) IERC20Min(token0).transfer(to, out0);
        if (out1 > 0) IERC20Min(token1).transfer(to, out1);
        uint256 b0 = IERC20Min(token0).balanceOf(address(this));
        uint256 b1 = IERC20Min(token1).balanceOf(address(this));
        uint256 in0 = b0 > r0 - out0 ? b0 - (r0 - out0) : 0;
        uint256 in1 = b1 > r1 - out1 ? b1 - (r1 - out1) : 0;
        require((b0 * 10_000 - in0 * feeBps) * (b1 * 10_000 - in1 * feeBps) >= k * 1e8, "K");
        sync();
    }
}

/// Curve with Flap's shape and numbers: (x + h)(y + r) = k, 80% sold, change given back, then a pair with the rest.
contract MockPortal {
    uint256 constant H = 108002126 ether;
    uint256 constant R = 28.25 ether;
    uint256 constant SUPPLY = 1e27;
    uint256 constant TO_SELL = 8e26;
    MockToken public token;
    MockWOKB public wokb;
    MockPair public pair;
    uint8 public status = 1;
    address public quote;
    uint256 public sold;
    uint256 public reserve;
    uint256 public feeBps;
    uint256 public pairFee = 30;
    address public poolOverride;
    IHook public hook;

    constructor(MockWOKB w, uint256 fee) { wokb = w; feeBps = fee; token = new MockToken(address(this), SUPPLY); }
    function setQuote(address q) external { quote = q; }
    function setStatus(uint8 s) external { status = s; }
    function setPairFee(uint256 f) external { pairFee = f; }
    function setPoolOverride(address p) external { poolOverride = p; }
    function setHook(IHook h) external { hook = h; }

    function getTokenV7(address t) external view returns (IFlapPortal.TokenState memory s) {
        require(t == address(token), "TokenNotFound");
        s.status = status; s.quoteTokenAddress = quote; s.pool = poolOverride != address(0) ? poolOverride : address(pair);
    }

    function _k() internal pure returns (uint256) { return (SUPPLY + H) / 1e9 * R; } // scaled by 1e9

    function _soldAt(uint256 y) internal pure returns (uint256) { return SUPPLY + H - _k() * 1e9 / (y + R); }

    function swapExactInput(IFlapPortal.ExactInputParams calldata p) external payable returns (uint256 out) {
        require(p.inputToken == address(0) && msg.value == p.inputAmount, "input");
        if (address(hook) != address(0)) hook.onMove(msg.sender, address(this), msg.value);
        if (status == 4) { // trades through the pool for the sender, like the real one
            MockPair q = pair;
            wokb.deposit{value: msg.value}();
            (uint112 a, uint112 b,) = q.getReserves();
            bool z = q.token0() == address(wokb);
            uint256 inp = msg.value * (10_000 - 30);
            out = z ? inp * b / (uint256(a) * 10_000 + inp) : inp * a / (uint256(b) * 10_000 + inp);
            wokb.transfer(address(q), msg.value);
            q.swap(z ? 0 : out, z ? out : 0, msg.sender, "");
            return out;
        }
        require(status == 1, "status");
        uint256 net = msg.value - msg.value * feeBps / 10_000;
        uint256 after_ = _soldAt(reserve + net);
        uint256 cost = msg.value;
        if (after_ >= TO_SELL) {
            uint256 need = _k() * 1e9 / (SUPPLY + H - TO_SELL) - R - reserve;
            cost = need * 10_000 / (10_000 - feeBps) + 1;
            if (cost > msg.value) cost = msg.value;
            net = need; after_ = TO_SELL;
        }
        out = after_ - sold; sold = after_; reserve += net;
        token.transfer(msg.sender, out);
        require(out >= p.minOutputAmount, "slippage");
        if (sold == TO_SELL) {
            pair = new MockPair(address(token), address(wokb), pairFee);
            uint256 okb = reserve > address(this).balance ? address(this).balance : reserve;
            wokb.deposit{value: okb}(); wokb.transfer(address(pair), okb);
            token.transfer(address(pair), SUPPLY - TO_SELL);
            pair.sync(); status = 4;
        }
        if (msg.value > cost) { (bool ok,) = msg.sender.call{value: msg.value - cost}(""); require(ok, "change"); }
    }
}
