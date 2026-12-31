declare module 'pngjs' {
  export class PNG {
    constructor(o: { width: number; height: number })
    width: number
    height: number
    data: Buffer
    static sync: { read(b: Buffer): PNG; write(p: PNG, o?: { deflateLevel?: number }): Buffer }
  }
}
