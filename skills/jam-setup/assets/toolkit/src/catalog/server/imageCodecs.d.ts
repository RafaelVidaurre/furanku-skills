// The parts of the two pure-JavaScript image codecs that imageCopyWorker.ts uses.
declare module "pngjs" {
  export class PNG {
    constructor(options: { width: number; height: number })
    width: number
    height: number
    data: Buffer
    static sync: { read(buffer: Buffer): PNG; write(png: PNG): Buffer }
  }
}
declare module "jpeg-js" {
  interface RawImage { width: number; height: number; data: Uint8Array }
  const jpeg: {
    decode(bytes: Uint8Array, options: { useTArray: true; formatAsRGBA: true; maxResolutionInMP?: number; maxMemoryUsageInMB?: number }): RawImage
    encode(image: RawImage, quality: number): { data: Buffer; width: number; height: number }
  }
  export default jpeg
}
