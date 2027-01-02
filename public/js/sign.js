// Wallets. EVM wallets announce themselves (EIP-6963), Solana wallets too (Wallet Standard). Nothing is asked for until somebody presses a button.
import { $, ask, data, make, store } from './site.js'
import { askKey, work } from './key.js'

const evm = new Map(), sol = new Map()
addEventListener('eip6963:announceProvider', e => { const { info, provider } = e.detail ?? {}; if (info?.uuid && provider?.request) evm.set(info.rdns || info.uuid, { id: info.rdns || info.uuid, name: String(info.name).slice(0, 40), icon: info.icon, provider }) })
dispatchEvent(new Event('eip6963:requestProvider'))

const canPay = w => w.features?.['standard:connect'] && w.features?.['solana:signMessage'] && w.chains?.some(c => String(c).startsWith('solana:'))
const register = (...l) => { for (const w of l) if (canPay(w)) sol.set(w.name, { id: w.name, name: String(w.name).slice(0, 40), icon: w.icon, wallet: w }); return () => {} }
addEventListener('wallet-standard:register-wallet', e => { try { e.detail({ register }) } catch { /* a wallet with its own ideas */ } })
dispatchEvent(new CustomEvent('wallet-standard:app-ready', { detail: { register } }))

const phone = () => /Android|iPhone|iPad|iPod/i.test(navigator.userAgent) || (navigator.maxTouchPoints > 1 && /Macintosh/.test(navigator.userAgent))
/** On a phone without a wallet in the browser, the wallet's own browser opens this very page. */
function apps(kind) {
  const url = location.href, bare = url.replace(/^https?:\/\//, '')
  const okx = { name: 'OKX Wallet', href: 'https://web3.okx.com/download?deeplink=' + encodeURIComponent('okx://wallet/dapp/url?dappUrl=' + encodeURIComponent(url)) }
  const phantom = { name: 'Phantom', href: `https://phantom.com/ul/browse/${encodeURIComponent(url)}?ref=${encodeURIComponent(location.origin)}` }
  return kind === 'evm' ? [okx, { name: 'MetaMask', href: 'https://link.metamask.io/dapp/' + bare }, phantom] : [phantom, okx, { name: 'Solflare', href: `https://solflare.com/ul/v1/browse/${encodeURIComponent(url)}?ref=${encodeURIComponent(location.origin)}` }]
}
const icon = s => (/^data:image\/(png|svg\+xml|jpeg|webp|gif)/.test(s ?? '') ? make('img', { src: s.trim(), alt: '' }) : null)

/** Shows the wallets that are there and gives back the chosen one. */
function choose(kind) {
  if (kind === 'evm') { dispatchEvent(new Event('eip6963:requestProvider')); if (!evm.size && window.ethereum?.request) evm.set('browser', { id: 'browser', name: window.ethereum.isMetaMask ? 'MetaMask' : 'Wallet in this browser', provider: window.ethereum }) }
  const list = [...(kind === 'evm' ? evm : sol).values()], last = store.get('wallet-' + kind, '')
  if (list.length === 1) return Promise.resolve(list[0])
  const known = list.find(w => w.id === last && w === used[kind]?.from)
  if (known) return Promise.resolve(known)
  return new Promise((done, fail) => {
    const box = make('dialog', {}), say = kind === 'evm' ? 'EVM' : 'Solana'
    let got = null
    const rows = list.map(w => make('button', { type: 'button', onclick: () => { got = w; box.close() } }, icon(w.icon), w.name, w.id === last ? make('small', {}, 'Used last') : null))
    const links = !list.length && phone() ? apps(kind).map(a => make('a', { href: a.href }, a.name, make('small', {}, 'Open in the app'))) : []
    box.append(make('h2', {}, list.length ? 'Which wallet?' : phone() ? 'Open this page in your wallet' : `No ${say} wallet found`), make('p', {}, list.length ? 'It asks you before anything happens.' : phone() ? 'The page opens again inside the app, where the wallet can sign.' : `Install a wallet for ${say} in this browser, then load the page again.`), make('div', { class: 'wallets' }, ...rows, ...links), make('div', { class: 'act' }, make('button', { type: 'button', class: 'btn btn--line btn--sm', onclick: () => box.close() }, 'Close')))
    box.addEventListener('close', () => { box.remove(); got ? done(got) : fail(new Error('No wallet was chosen.')) })
    document.body.append(box)
    box.showModal()
  })
}

const used = {}
const ABC = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz'
export function base58(b) { const d = [0]; for (const x of b) { let c = x; for (let i = 0; i < d.length; i++) { c += d[i] << 8; d[i] = c % 58; c = (c / 58) | 0 } while (c) { d.push(c % 58); c = (c / 58) | 0 } } let s = ''; for (const x of b) { if (x) break; s += '1' } if (b.every(x => !x)) return s; return s + d.reverse().map(i => ABC[i]).join('') }
const hex = s => '0x' + [...new TextEncoder().encode(s)].map(b => b.toString(16).padStart(2, '0')).join('')

/** Turns what wallets say into something a person understands. */
export function plain(e) {
  const m = String(e?.data?.message ?? e?.message ?? e ?? '')
  if (e?.code === 4001 || e?.code === 'ACTION_REJECTED' || /reject|denied|declin|cancel/i.test(m)) return new Error('You said no in the wallet. Nothing happened.')
  if (e?.code === -32002) return new Error('Your wallet is already waiting for an answer. Please open it.')
  if (/insufficient funds/i.test(m)) return new Error('There is not enough in this wallet for the amount and the network fee.')
  return e instanceof Error && m && m.length < 160 ? e : new Error('The wallet did not do it. Please try again.')
}

export async function connect(kind) {
  const w = await choose(kind)
  try {
    if (kind === 'evm') {
      const [address] = await w.provider.request({ method: 'eth_requestAccounts' })
      if (!address) throw new Error('The wallet did not name an address.')
      used.evm = { kind, from: w, address: address.toLowerCase(), provider: w.provider }
    } else {
      const f = w.wallet.features, { accounts } = await f['standard:connect'].connect(), acc = (accounts ?? w.wallet.accounts).find(a => a.chains.some(c => c.startsWith('solana:')))
      if (!acc) throw new Error('The wallet did not name a Solana address.')
      used.solana = { kind, from: w, address: acc.address, account: acc, features: f }
    }
  } catch (e) { throw plain(e) }
  store.set('wallet-' + kind, w.id)
  return used[kind]
}

export async function sign(w, message) {
  try {
    if (w.kind === 'evm') return await w.provider.request({ method: 'personal_sign', params: [hex(message), w.address] })
    const [r] = await w.features['solana:signMessage'].signMessage({ account: w.account, message: new TextEncoder().encode(message) })
    return base58(r.signature)
  } catch (e) { throw plain(e) }
}

/** Ask the server for the text, sign it, send it. `tell` says what is going on. */
export async function act(action, d, tell = () => {}, kind = data.token.solana ? 'solana' : 'evm') {
  tell('Opening your wallet.')
  const w = await connect(kind), t = data.token
  tell('Preparing the text.')
  const m = await ask('/act/message', { action, chain: t.chain, token: t.address, wallet: w.address, data: d })
  tell('Please sign in your wallet. It costs nothing.')
  const signature = await sign(w, m.message)
  if (action === 'pay') return { wallet: w, signature, time: m.act.time }
  if (m.second) {
    // this page has a second key: it signs the same change, and X Layer checks it before anything is written
    tell('Your second key signs too.')
    const seed = await askKey(m.second.key)
    tell('The second key is signing. This takes a few seconds.')
    const { sig } = await work(seed, m.second.digest)
    tell('X Layer is checking the signature.')
    await delivered(w, await ask('/key/seal', { act: m.act, signature, keySig: sig }), tell)
  }
  tell('Sending.')
  await ask('/act/send', { act: m.act, signature })
  return { wallet: w }
}

/** Census sends it and pays the network fee. When it cannot, the person's own wallet does. */
export async function delivered(w, r, tell = () => {}) {
  if (r.tx) return r.tx
  tell(`Please send it from your wallet. It costs a tiny network fee in ${r.chain.coin}.`)
  await onChain(w, r.chain)
  const tx = await send(w, { to: r.self.to, data: r.self.data })
  tell('Waiting for X Layer.')
  for (let i = 0; i < 60; i++) {
    await new Promise(x => setTimeout(x, 1500))
    const s = await ask('/key/seen?tx=' + tx).catch(() => null)
    if (s?.state === 'done') return tx
    if (s?.state === 'failed') throw new Error('The transaction did not go through. Nothing was changed.')
  }
  throw new Error('X Layer has not taken it yet. Please look again in a moment.')
}

/** Brings an EVM wallet to a chain, and adds the chain when the wallet has never seen it. */
export async function onChain(w, c) {
  const id = '0x' + c.id.toString(16)
  if ((await w.provider.request({ method: 'eth_chainId' })).toLowerCase() === id) return
  try { await w.provider.request({ method: 'wallet_switchEthereumChain', params: [{ chainId: id }] }) } catch (e) {
    if (e?.code === 4001 || !c.rpc) throw plain(e)
    try { await w.provider.request({ method: 'wallet_addEthereumChain', params: [{ chainId: id, chainName: c.name, nativeCurrency: { name: c.coin, symbol: c.coin, decimals: 18 }, rpcUrls: [c.rpc], blockExplorerUrls: [c.explorer] }] }) } catch (x) { throw plain(x) }
  }
  if ((await w.provider.request({ method: 'eth_chainId' })).toLowerCase() !== id) throw new Error(`Please switch your wallet to ${c.name} and try again.`)
}
export async function send(w, tx) { try { return await w.provider.request({ method: 'eth_sendTransaction', params: [{ from: w.address, ...tx }] }) } catch (e) { throw plain(e) } }
export async function sendSolana(w, b64) {
  const f = w.features['solana:signAndSendTransaction']
  if (!f) throw new Error('This wallet cannot send the payment. Phantom, Solflare and Backpack can.')
  try { const [r] = await f.signAndSendTransaction({ account: w.account, chain: 'solana:mainnet', transaction: Uint8Array.from(atob(b64), c => c.charCodeAt(0)) }); return base58(r.signature) } catch (e) { throw plain(e) }
}
void $
