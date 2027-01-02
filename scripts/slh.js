import { slh_dsa_sha2_128s } from '@noble/post-quantum/slh-dsa.js'
export const make = seed => { const k = slh_dsa_sha2_128s.keygen(seed); return { open: k.publicKey, secret: k.secretKey } }
export const sign = (message, secret) => slh_dsa_sha2_128s.sign(message, secret)
