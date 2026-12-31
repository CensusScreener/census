// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

/// @title Probe
/// @notice Never deployed. Census runs this code inside a read-only call, in the place of a wallet that already holds the token,
///         to see what would happen if that wallet sold a little and bought it back. Nothing is sent to the chain.
interface IERC20Like {
    function balanceOf(address) external view returns (uint256);
}

interface IPairLike {
    function token0() external view returns (address);
    function getReserves() external view returns (uint112, uint112, uint32);
    function swap(uint256, uint256, address, bytes calldata) external;
}

interface IPoolV3Like {
    function token0() external view returns (address);
    function swap(address, bool, int256, uint160, bytes calldata) external returns (int256, int256);
}

struct PoolKey {
    address currency0;
    address currency1;
    uint24 fee;
    int24 tickSpacing;
    address hooks;
}

struct SwapParams {
    bool zeroForOne;
    int256 amountSpecified;
    uint160 sqrtPriceLimitX96;
}

interface IManagerLike {
    function unlock(bytes calldata) external returns (bytes memory);
    function swap(PoolKey calldata, SwapParams calldata, bytes calldata) external returns (int256);
    function sync(address) external;
    function settle() external payable returns (uint256);
    function take(address, address, uint256) external;
}

struct ExactInputParams {
    address inputToken;
    address outputToken;
    uint256 inputAmount;
    uint256 minOutputAmount;
    bytes permitData;
}

interface IPortalLike {
    function swapExactInput(ExactInputParams calldata) external payable returns (uint256);
}

contract Probe {
    uint8 private constant V2 = 2;
    uint8 private constant V3 = 3;
    uint8 private constant V4 = 4;
    uint8 private constant FLAP = 5;

    struct Plan {
        uint8 kind;
        address pool; // pair, pool, manager or portal
        address token;
        address quote; // zero for the chain coin
        PoolKey key;
        uint256 amount;
    }

    struct Leg {
        bool ok;
        uint256 sent;
        uint256 arrived;
        uint256 got;
        bytes why;
    }

    /// Sells `amount`, then buys with everything that came out.
    function run(Plan calldata p) external returns (Leg memory sale, Leg memory buy) {
        try this.leg(p, p.token, p.quote, p.amount) returns (uint256 sent, uint256 arrived, uint256 got) {
            sale = Leg(got > 0, sent, arrived, got, "");
        } catch (bytes memory why) {
            sale.why = why;
            return (sale, buy);
        }
        if (sale.got == 0) return (sale, buy);
        try this.leg(p, p.quote, p.token, sale.got) returns (uint256 sent, uint256 arrived, uint256 got) {
            buy = Leg(got > 0, sent, arrived, got, "");
        } catch (bytes memory why) {
            buy.why = why;
        }
    }

    /// `arrived` for a sale is what the pool really received. For a purchase it is what the pool gave out.
    function leg(Plan calldata p, address from, address to, uint256 amount) external returns (uint256 sent, uint256 arrived, uint256 got) {
        require(msg.sender == address(this));
        uint256 mine = _bal(to, address(this));
        uint256 theirs = p.token == address(0) ? 0 : _bal(p.token, p.pool);
        if (p.kind == V2) _v2(p.pool, from, to, amount);
        else if (p.kind == V3) IPoolV3Like(p.pool).swap(address(this), IPoolV3Like(p.pool).token0() == from, int256(amount), _limit(IPoolV3Like(p.pool).token0() == from), abi.encode(from));
        else if (p.kind == V4) IManagerLike(p.pool).unlock(abi.encode(p.key, from == p.key.currency0, amount));
        else _flap(p.pool, from, to, amount);
        got = _bal(to, address(this)) - mine;
        uint256 after_ = _bal(p.token, p.pool);
        sent = amount;
        arrived = after_ > theirs ? after_ - theirs : theirs - after_;
    }

    function _limit(bool zeroForOne) private pure returns (uint160) {
        return zeroForOne ? 4295128740 : 1461446703485210103287273052203988822378723970341;
    }

    function _v2(address pair, address from, address to, uint256 amount) private {
        uint256 before_ = _bal(from, pair);
        _send(from, pair, amount);
        uint256 came = _bal(from, pair) - before_;
        (uint112 r0, uint112 r1,) = IPairLike(pair).getReserves();
        bool zero = IPairLike(pair).token0() == from;
        (uint256 rin, uint256 rout) = zero ? (uint256(r0), uint256(r1)) : (uint256(r1), uint256(r0));
        uint16[6] memory fees = [uint16(20), 25, 30, 50, 100, 300];
        for (uint256 i; i < 6; i++) {
            uint256 x = came * (10000 - fees[i]);
            uint256 out = (x * rout) / (rin * 10000 + x);
            try IPairLike(pair).swap(zero ? 0 : out, zero ? out : 0, address(this), "") {
                return;
            } catch (bytes memory why) {
                if (i == 5) assembly { revert(add(why, 32), mload(why)) }
            }
        }
        to;
    }

    function _flap(address portal, address from, address to, uint256 amount) private {
        if (from == address(0)) {
            IPortalLike(portal).swapExactInput{value: amount}(ExactInputParams(from, to, amount, 0, ""));
        } else {
            (bool ok,) = from.call(abi.encodeWithSignature("approve(address,uint256)", portal, amount));
            require(ok, "approve");
            IPortalLike(portal).swapExactInput(ExactInputParams(from, to, amount, 0, ""));
        }
    }

    function unlockCallback(bytes calldata data) external returns (bytes memory) {
        (PoolKey memory key, bool zeroForOne, uint256 amount) = abi.decode(data, (PoolKey, bool, uint256));
        IManagerLike m = IManagerLike(msg.sender);
        address from = zeroForOne ? key.currency0 : key.currency1;
        // A coin that takes a cut on the way arrives smaller, so it is sent first and only what arrived is sold.
        uint256 came;
        if (from == address(0)) {
            came = m.settle{value: amount}();
        } else {
            m.sync(from);
            _send(from, address(m), amount);
            came = m.settle();
        }
        int256 delta = m.swap(key, SwapParams(zeroForOne, -int256(came), _limit(zeroForOne)), "");
        int128 d0 = int128(delta >> 128);
        int128 d1 = int128(delta);
        int128 paid = zeroForOne ? d0 : d1;
        int128 out = zeroForOne ? d1 : d0;
        if (uint256(uint128(-paid)) < came) m.take(from, address(this), came - uint256(uint128(-paid)));
        if (out > 0) m.take(zeroForOne ? key.currency1 : key.currency0, address(this), uint256(uint128(out)));
        return "";
    }

    function _bal(address t, address who) private view returns (uint256) {
        return t == address(0) ? who.balance : IERC20Like(t).balanceOf(who);
    }

    function _send(address t, address to, uint256 amount) private {
        (bool ok, bytes memory r) = t.call(abi.encodeWithSignature("transfer(address,uint256)", to, amount));
        if (!ok) assembly { revert(add(r, 32), mload(r)) }
        require(r.length == 0 || abi.decode(r, (bool)), "transfer refused");
    }

    receive() external payable {}

    /// The callback of every V3 family: pay what the pool asks for.
    fallback() external payable {
        (int256 a0, int256 a1,) = abi.decode(msg.data[4:], (int256, int256, bytes));
        (,, bytes memory d) = abi.decode(msg.data[4:], (int256, int256, bytes));
        address from = abi.decode(d, (address));
        _send(from, msg.sender, uint256(a0 > 0 ? a0 : a1));
    }
}
