// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

/// @dev The part of the Flap Portal that is used. Enums come back as uint8, so a value added later still decodes.
interface IFlapPortal {
    struct TokenState {
        uint8 status;
        uint256 reserve;
        uint256 circulatingSupply;
        uint256 price;
        uint8 tokenVersion;
        uint256 r;
        uint256 h;
        uint256 k;
        uint256 dexSupplyThresh;
        address quoteTokenAddress;
        bool nativeToQuoteSwapEnabled;
        bytes32 extensionID;
        uint256 taxRate;
        address pool;
        uint256 progress;
        uint8 lpFeeProfile;
        uint8 dexId;
    }

    struct ExactInputParams {
        address inputToken;
        address outputToken;
        uint256 inputAmount;
        uint256 minOutputAmount;
        bytes permitData;
    }

    function getTokenV7(address token) external view returns (TokenState memory);
    function swapExactInput(ExactInputParams calldata params) external payable returns (uint256);
}

interface IERC20Min {
    function balanceOf(address) external view returns (uint256);
    function transfer(address, uint256) external returns (bool);
}

interface IWrapped is IERC20Min {
    function deposit() external payable;
}

interface IPair {
    function token0() external view returns (address);
    function token1() external view returns (address);
    function getReserves() external view returns (uint112, uint112, uint32);
    function swap(uint256 out0, uint256 out1, address to, bytes calldata data) external;
}

/// @title  CensusBurner
/// @notice Takes OKB, buys $CENSUS with it and delivers what was bought to the dead wallet, all in one transaction, and
///         records what the burn was for. Pages can be paid by many wallets, each part burning at once.
/// @dev    No owner, no pause, no upgrade and no way to change a price, a route or a receiver after deployment. What is not
///         spent goes back in the same transaction. Works while $CENSUS trades on Flap's curve and after it moved to its pool.
contract CensusBurner {
    // ---------------------------------------------------------------- types

    uint8 public constant PAGE = 1;
    uint8 public constant QUESTION = 2;
    uint8 public constant CALL = 3;

    /// @notice Where burned $CENSUS goes. Nobody has a key to it.
    address public constant DEAD = 0x000000000000000000000000000000000000dEaD;
    /// @notice The number that stands for Solana. Every other chain uses its own chain id.
    uint64 public constant SOLANA = 792703809;

    struct Order {
        uint8 kind; // PAGE, QUESTION or CALL
        uint64 chain; // chain of the token the burn is about
        bytes32 token; // that token: an EVM address in the low 20 bytes, or the 32 bytes of a Solana mint
        bytes32 ref; // hash of the question, or the id of a payment prepared on the site. Required for questions.
        bytes32 payer; // who is paying, if not the sender. Zero = the sender.
        address refundTo; // receives what is not spent. Zero = the sender.
        bool exact; // refuse the burn instead of giving change, for people paying from another chain
        uint256 minOut; // least $CENSUS that must arrive at DEAD if all of msg.value is spent, scaled down when less is spent
        uint64 deadline; // unix seconds
    }

    // ---------------------------------------------------------------- storage

    IERC20Min public immutable census;
    IFlapPortal public immutable portal;
    IWrapped public immutable wokb;
    /// @notice Prices in OKB (18 decimals), fixed at deployment.
    uint256 public immutable pagePrice;
    uint256 public immutable questionPrice;
    uint256 public immutable callPrice;
    /// @notice The smallest part of a page, unless less than that is missing.
    uint256 public immutable minPart;

    /// @notice The pool $CENSUS trades in once it has left the curve. Read from the portal once, then kept.
    address public pool;
    uint256 public burnCount;
    uint256 public totalOkb;
    uint256 public totalBurned;
    /// @notice OKB burned so far for a page, by pageId().
    mapping(bytes32 page => uint256) public paidFor;
    /// @notice True when this payer has already used this reference for this kind.
    mapping(bytes32 key => bool) public refUsed;
    bool private transient _entered;

    // ---------------------------------------------------------------- events and errors

    /// @param sender Who sent the transaction.
    /// @param payer  Who the sender says is paying. Equal to the sender unless an Order named somebody else, so a reader
    ///               must not take it as proof when the two differ.
    event Burned(
        uint256 indexed id,
        bytes32 indexed page,
        address indexed sender,
        uint8 kind,
        uint64 chain,
        bytes32 token,
        bytes32 ref,
        bytes32 payer,
        uint256 okb,
        uint256 burned
    );
    event PagePaid(bytes32 indexed page, uint64 chain, bytes32 token);
    event PoolFound(address pool);

    error Reentered();
    error Expired();
    error UnknownKind();
    error WrongToken();
    error WrongAmount(uint256 needed);
    error AlreadyPaid();
    error RefMissing();
    error RefAlreadyUsed();
    error TooLittle(uint256 arrived, uint256 wanted);
    error NotSpent(uint256 spent, uint256 wanted);
    error SwapFailed();
    error TransferFailed();
    error NotTradable();
    error UnexpectedOkb();
    error ChangeRefused(uint256 change);

    // ---------------------------------------------------------------- setup

    constructor(
        address census_,
        address portal_,
        address wokb_,
        uint256 pagePrice_,
        uint256 questionPrice_,
        uint256 callPrice_,
        uint256 minPart_
    ) {
        if (census_.code.length == 0 || portal_.code.length == 0 || wokb_.code.length == 0) revert WrongToken();
        if (questionPrice_ == 0 || callPrice_ == 0 || minPart_ == 0 || pagePrice_ < minPart_) revert WrongAmount(1);
        census = IERC20Min(census_);
        portal = IFlapPortal(portal_);
        wokb = IWrapped(wokb_);
        pagePrice = pagePrice_;
        questionPrice = questionPrice_;
        callPrice = callPrice_;
        minPart = minPart_;
        // The coin must be one the portal knows, trading against OKB. A wrong address stops here.
        IFlapPortal.TokenState memory s = IFlapPortal(portal_).getTokenV7(census_);
        if ((s.status != 1 && s.status != 4) || s.quoteTokenAddress != address(0)) revert NotTradable();
    }

    /// @dev OKB arrives only as change from the portal, inside a burn.
    receive() external payable {
        if (!_entered || msg.sender != address(portal)) revert UnexpectedOkb();
    }

    // ---------------------------------------------------------------- burning

    /// @notice Buys $CENSUS with the OKB sent and burns it for what the order names.
    ///         A page takes any part up to what is missing. A question or a call takes exactly its price. The rest goes back.
    function burn(Order calldata o) external payable returns (uint256 id, uint256 burned) {
        if (_entered) revert Reentered();
        _entered = true;
        if (block.timestamp > o.deadline) revert Expired();
        if (o.token == 0 || (o.chain != SOLANA && uint256(o.token) >> 160 != 0) || o.chain == 0) revert WrongToken();

        bytes32 payer = o.payer == 0 ? bytes32(uint256(uint160(msg.sender))) : o.payer;
        bytes32 page = pageId(o.chain, o.token);
        uint256 spend = _due(o.kind, page);
        _useRef(o.kind, payer, o.ref);

        uint256 before = address(this).balance - msg.value;
        uint256 deadBefore = census.balanceOf(DEAD);
        _buyAndBurn(spend);
        burned = census.balanceOf(DEAD) - deadBefore;
        uint256 spent = before + msg.value - address(this).balance;

        if (o.kind != PAGE && spent != spend) revert NotSpent(spent, spend);
        // minOut was quoted for all of msg.value. When less was needed, the same rate is asked for the smaller amount.
        uint256 wanted = spent == msg.value ? o.minOut : _mulDivUp(o.minOut, spent, msg.value);
        if (burned == 0 || burned < wanted) revert TooLittle(burned, wanted);

        id = _record(o, page, payer, spent, burned);
        if (msg.value > spent) {
            if (o.exact) revert ChangeRefused(msg.value - spent);
            _send(o.refundTo == address(0) ? msg.sender : o.refundTo, msg.value - spent);
        }
        _entered = false;
    }

    /// @notice Stores the pool $CENSUS moved to. Anyone can call it, and the first burn after the move does it by itself.
    function findPool() external returns (address) {
        if (_entered) revert Reentered();
        return _pool();
    }

    // ---------------------------------------------------------------- reading

    function pageId(uint64 chain, bytes32 token) public pure returns (bytes32) {
        return keccak256(abi.encode(chain, token));
    }

    /// @notice OKB still missing until this token's page is paid.
    function missing(uint64 chain, bytes32 token) external view returns (uint256) {
        return pagePrice - paidFor[pageId(chain, token)];
    }

    // ---------------------------------------------------------------- inside

    function _due(uint8 kind, bytes32 page) private view returns (uint256 spend) {
        if (kind == PAGE) {
            uint256 left = pagePrice - paidFor[page];
            if (left == 0) revert AlreadyPaid();
            spend = msg.value < left ? msg.value : left;
            if (spend < minPart && spend != left) revert WrongAmount(left < minPart ? left : minPart);
        } else if (kind == QUESTION) {
            spend = questionPrice;
        } else if (kind == CALL) {
            spend = callPrice;
        } else {
            revert UnknownKind();
        }
        if (msg.value < spend) revert WrongAmount(spend);
    }

    function _record(Order calldata o, bytes32 page, bytes32 payer, uint256 spent, uint256 burned)
        private
        returns (uint256 id)
    {
        id = ++burnCount;
        totalOkb += spent;
        totalBurned += burned;
        emit Burned(id, page, msg.sender, o.kind, o.chain, o.token, o.ref, payer, spent, burned);
        if (o.kind != PAGE) return id;
        uint256 paid = paidFor[page] + spent;
        paidFor[page] = paid;
        if (paid >= pagePrice) emit PagePaid(page, o.chain, o.token);
    }

    function _useRef(uint8 kind, bytes32 payer, bytes32 ref) private {
        if (ref == 0) {
            if (kind == QUESTION) revert RefMissing();
            return;
        }
        bytes32 key = keccak256(abi.encode(kind, payer, ref));
        if (refUsed[key]) revert RefAlreadyUsed();
        refUsed[key] = true;
    }

    /// @dev On the curve the portal hands the tokens to this contract, which passes on exactly what it was given. The buy that
    ///      fills the curve gives change; the change is then spent in the new pool.
    function _buyAndBurn(uint256 amount) private {
        address p = _pool();
        if (p == address(0)) {
            uint256 okbBefore = address(this).balance;
            uint256 had = census.balanceOf(address(this));
            portal.swapExactInput{value: amount}(
                IFlapPortal.ExactInputParams(address(0), address(census), amount, 0, "")
            );
            uint256 got = census.balanceOf(address(this)) - had;
            if (got > 0) _move(address(census), DEAD, got);
            uint256 used = okbBefore - address(this).balance;
            if (used >= amount) return;
            p = _pool();
            if (p == address(0)) return; // stays unspent: given back to the payer
            amount -= used;
        }
        _swapInPool(p, amount);
    }

    /// @dev Buys in the pair with DEAD as the receiver. Pairs on this chain charge 0.25% or 0.3%; the pair itself refuses an
    ///      output that is too high, so the best fee is tried first and nothing has to be configured.
    function _swapInPool(address p, uint256 amount) private {
        (uint112 r0, uint112 r1,) = IPair(p).getReserves();
        bool okbIs0 = IPair(p).token0() == address(wokb);
        (uint256 rIn, uint256 rOut) = okbIs0 ? (uint256(r0), uint256(r1)) : (uint256(r1), uint256(r0));
        wokb.deposit{value: amount}();
        _move(address(wokb), p, amount);
        uint16[4] memory feeBps = [uint16(25), 30, 50, 100];
        for (uint256 i; i < 4; ++i) {
            uint256 inAfterFee = amount * (10_000 - feeBps[i]);
            uint256 out = inAfterFee * rOut / (rIn * 10_000 + inAfterFee);
            if (out == 0) break;
            try IPair(p).swap(okbIs0 ? 0 : out, okbIs0 ? out : 0, DEAD, "") {
                return;
            } catch {}
        }
        revert SwapFailed();
    }

    /// @dev The pool is taken from the portal once and only if it is a pair of $CENSUS and wrapped OKB. Any other kind of pool
    ///      keeps going through the portal, which also trades coins that have left the curve.
    function _pool() private returns (address p) {
        p = pool;
        if (p != address(0)) return p;
        IFlapPortal.TokenState memory s = portal.getTokenV7(address(census));
        if (s.status != 4 || s.pool.code.length == 0 || !_isPair(s.pool)) return address(0);
        pool = p = s.pool;
        emit PoolFound(p);
    }

    function _isPair(address p) private view returns (bool) {
        address a = _readAddress(p, IPair.token0.selector);
        address b = _readAddress(p, IPair.token1.selector);
        if (!((a == address(census) && b == address(wokb)) || (a == address(wokb) && b == address(census)))) return false;
        (bool ok, bytes memory r) = p.staticcall(abi.encodeWithSelector(IPair.getReserves.selector));
        return ok && r.length >= 96;
    }

    function _readAddress(address to, bytes4 selector) private view returns (address) {
        (bool ok, bytes memory r) = to.staticcall(abi.encodeWithSelector(selector));
        return ok && r.length == 32 ? address(uint160(uint256(bytes32(r)))) : address(0);
    }

    function _move(address token, address to, uint256 amount) private {
        (bool ok, bytes memory r) = token.call(abi.encodeCall(IERC20Min.transfer, (to, amount)));
        if (!ok || (r.length > 0 && !abi.decode(r, (bool)))) revert TransferFailed();
    }

    /// @dev Returned data is not copied, so a receiver cannot make the refund expensive with a large answer.
    function _send(address to, uint256 amount) private {
        bool ok;
        assembly ("memory-safe") {
            ok := call(gas(), to, amount, 0, 0, 0, 0)
        }
        if (!ok) revert TransferFailed();
    }

    function _mulDivUp(uint256 a, uint256 b, uint256 d) private pure returns (uint256) {
        uint256 x = a * b; // a huge minOut overflows and reverts, which is what a wrong minOut should do
        return x == 0 ? 0 : (x - 1) / d + 1;
    }
}
