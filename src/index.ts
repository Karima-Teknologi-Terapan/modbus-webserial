export * from "./client.js";
export * from "./core/frames.js";
export * from "./core/crc16.js";
export * from "./core/errors.js";
export type {
  ReadRegisterResult,
  WriteRegisterResult,
  ReadCoilResult,
  WriteCoilResult,
  WriteMultipleResult,
  MaskWriteResult,
  WriteFileResult,
  ReadFifoResult,
} from "./core/types.js";
export type { WebSerialOptions, WebSerialConfig, CrcPolicy } from "./transport/webserial.js";
export { DEFAULTS as defaultConfig } from "./transport/webserial.js";

declare const __VERSION__: string;
declare const __GIT_HASH__: string;
declare const __BUILD_TIME__: string;
export const BUILD_INFO = {
  version: __VERSION__,
  commit: __GIT_HASH__,
  buildTime: __BUILD_TIME__,
} as const;
