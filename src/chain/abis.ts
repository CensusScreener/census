import { parseAbi, parseAbiItem, toEventSelector } from 'viem'

export const erc20 = parseAbi([
  'function name() view returns (string)', 'function symbol() view returns (string)', 'function decimals() view returns (uint8)',
  'function totalSupply() view returns (uint256)', 'function balanceOf(address) view returns (uint256)', 'function owner() view returns (address)',
  'function contractURI() view returns (string)', 'event Transfer(address indexed from, address indexed to, uint256 value)',
])
export const v2pool = parseAbi([
  'function token0() view returns (address)', 'function token1() view returns (address)', 'function factory() view returns (address)',
  'function getReserves() view returns (uint112,uint112,uint32)', 'function totalSupply() view returns (uint256)', 'function stable() view returns (bool)',
  'event Swap(address indexed sender, uint256 amount0In, uint256 amount1In, uint256 amount0Out, uint256 amount1Out, address indexed to)',
])
export const v2factory = parseAbi(['function getPair(address,address) view returns (address)', 'function getPool(address,address,bool) view returns (address)', 'function getFee(address,bool) view returns (uint256)'])
export const v3factory = parseAbi(['function getPool(address,address,uint24) view returns (address)'])
export const slipFactory = parseAbi(['function getPool(address,address,int24) view returns (address)'])
export const v3pool = parseAbi([
  'function token0() view returns (address)', 'function token1() view returns (address)', 'function factory() view returns (address)', 'function fee() view returns (uint24)',
  'function tickSpacing() view returns (int24)', 'function slot0() view returns (uint160,int24)', 'function liquidity() view returns (uint128)',
])
export const v4abi = parseAbi([
  'function poolKeys(bytes25) view returns (address currency0, address currency1, uint24 fee, int24 tickSpacing, address hooks)',
  'function ownerOf(uint256) view returns (address)',
])
export const stateView = parseAbi([
  'function getSlot0(bytes32) view returns (uint160 sqrtPriceX96, int24 tick, uint24 protocolFee, uint24 lpFee)', 'function getLiquidity(bytes32) view returns (uint128)',
  'function getTickBitmap(bytes32,int16) view returns (uint256)', 'function getTickLiquidity(bytes32,int24) view returns (uint128 gross, int128 net)',
])

export const flapPortal = parseAbi([
  'struct TokenStateV7 { uint8 status; uint256 reserve; uint256 circulatingSupply; uint256 price; uint8 tokenVersion; uint256 r; uint256 h; uint256 k; uint256 dexSupplyThresh; address quoteTokenAddress; bool nativeToQuoteSwapEnabled; bytes32 extensionID; uint256 taxRate; address pool; uint256 progress; uint8 lpFeeProfile; uint8 dexId; }',
  'function getTokenV7(address token) view returns (TokenStateV7 state)',
])
export const xenoAbi = parseAbi([
  'function progress(address token) view returns (uint160 sqrtPriceX96, uint256 raised, uint256 raiseTarget, uint256 curveTokensLeft, bool migrated)',
  'function creatorOf(address token) view returns (address)',
  'struct PoolKey { address currency0; address currency1; uint24 fee; int24 tickSpacing; address hooks; }',
  'function poolKeyOf(address token) view returns (PoolKey key)',
  'function poolIdOf(address token) view returns (bytes32)',
])

const ev = (s: string) => parseAbiItem(s) as any
export const events = {
  transfer: ev('event Transfer(address indexed from, address indexed to, uint256 value)'),
  v2swap: ev('event Swap(address indexed sender, uint256 amount0In, uint256 amount1In, uint256 amount0Out, uint256 amount1Out, address indexed to)'),
  aeroSwap: ev('event Swap(address indexed sender, address indexed to, uint256 amount0In, uint256 amount1In, uint256 amount0Out, uint256 amount1Out)'),
  v3swap: ev('event Swap(address indexed sender, address indexed recipient, int256 amount0, int256 amount1, uint160 sqrtPriceX96, uint128 liquidity, int24 tick)'),
  pancakeSwap: ev('event Swap(address indexed sender, address indexed recipient, int256 amount0, int256 amount1, uint160 sqrtPriceX96, uint128 liquidity, int24 tick, uint128 protocolFeesToken0, uint128 protocolFeesToken1)'),
  v4swap: ev('event Swap(bytes32 indexed id, address indexed sender, int128 amount0, int128 amount1, uint160 sqrtPriceX96, uint128 liquidity, int24 tick, uint24 fee)'),
  v4init: ev('event Initialize(bytes32 indexed id, address indexed currency0, address indexed currency1, uint24 fee, int24 tickSpacing, address hooks, uint160 sqrtPriceX96, int24 tick)'),
  v4liquidity: ev('event ModifyLiquidity(bytes32 indexed id, address indexed sender, int24 tickLower, int24 tickUpper, int256 liquidityDelta, bytes32 salt)'),
  pairCreated: ev('event PairCreated(address indexed token0, address indexed token1, address pair, uint256 n)'),
  poolCreated: ev('event PoolCreated(address indexed token0, address indexed token1, uint24 indexed fee, int24 tickSpacing, address pool)'),
  flapCreated: ev('event TokenCreated(uint256 ts, address creator, uint256 nonce, address token, string name, string symbol, string meta)'),
  flapBought: ev('event TokenBought(uint256 ts, address token, address buyer, uint256 amount, uint256 eth, uint256 fee, uint256 postPrice)'),
  flapSold: ev('event TokenSold(uint256 ts, address token, address seller, uint256 amount, uint256 eth, uint256 fee, uint256 postPrice)'),
  flapDex: ev('event LaunchedToDEX(address token, address pool, uint256 amount, uint256 eth)'),
  flapQuote: ev('event TokenQuoteSet(address token, address quoteToken)'),
  xenoLaunched: ev('event Launched(address indexed token, address indexed creator, address indexed quote, bytes32 poolId, address payout, uint24 feePpm, uint24 creatorFeePpm, uint24 padFeePpm, uint256 raiseTarget, string name, string symbol, string metadataURI)'),
  xenoTrade: ev('event Trade(address indexed token, address indexed trader, address sender, bool isBuy, uint256 quoteAmount, uint256 tokenAmount, uint256 creatorFee, uint256 padFee, uint160 sqrtPriceX96, uint256 raised)'),
  xenoMigrated: ev('event Migrated(address indexed token, bytes32 indexed poolId, uint256 quoteLocked, uint256 tokensLocked, uint128 liquidity)'),
}
export const topic = Object.fromEntries(Object.entries(events).map(([k, v]) => [k, toEventSelector(v)])) as Record<keyof typeof events, string>
