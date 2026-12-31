import { toWord, tokenFromWord } from '../../src/burn/ids.ts'
import { SOLANA } from '../../src/config.ts'
/** To the 32 bytes the contract uses and back. */
export const fromHexToken = (a: string) => tokenFromWord(SOLANA, toWord(a))
