import { describe, it, expect } from "vite-plus/test";
import { ModbusRTU } from "../src/client.js";
import {
  FC_READ_COILS,
  FC_WRITE_SINGLE_COIL,
  FC_WRITE_MULTIPLE_COILS,
  FC_READ_DISCRETE_INPUTS,
  FC_READ_INPUT_REGISTERS,
  FC_READ_HOLDING_REGISTERS,
  FC_WRITE_SINGLE_HOLDING_REGISTER,
  FC_WRITE_MULTIPLE_HOLDING_REGISTERS,
  FC_MASK_WRITE_REGISTER,
  FC_READ_WRITE_MULTIPLE_REGISTERS,
  FC_READ_FILE_RECORD,
  FC_WRITE_FILE_RECORD,
  FC_READ_FIFO_QUEUE,
} from "../src/core/types.js";
import { crc16 } from "../src/core/crc16.js";

// -----------------------------------------------------------
//  Mock transport for testing high-level helpers
//  - This mock simulates a Modbus RTU server and allows us to
//    test the client methods without needing a real device.
// -----------------------------------------------------------
class MockTransport {
  public coils: Array<boolean> = Array(64).fill(false);
  public discrete: Array<boolean> = Array(64).fill(true);
  public hregs: Array<number> = Array.from({ length: 64 }, (_, i) => i);
  public iregs: Array<number> = Array.from({ length: 64 }, () => 0xaa_aa);
  public files: Array<Array<number>> = Array.from({ length: 8 }, () => Array<number>(32).fill(0));
  public fifo: Array<number> = [];
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion
  public port = {} as SerialPort;

  /* ------- timeout support for set/getTimeout tests ------- */
  private _timeout = 500;
  setTimeout(ms: number) {
    this._timeout = ms;
  }
  getTimeout() {
    return this._timeout;
  }
  getPort() {
    return this.port;
  }

  calls: Array<Uint8Array> = [];
  async transact(frame: Uint8Array): Promise<Uint8Array> {
    this.calls.push(frame);

    const id = frame[0];
    const fc = frame[1];
    const addr = (frame[2] << 8) | frame[3];

    // oxlint-disable-next-line unicorn/consistent-function-scoping
    const ok = (body: Array<number>) => {
      const bytes = Uint8Array.from(body);
      const crc = crc16(bytes);
      return Uint8Array.from([...bytes, crc & 0xff, crc >> 8]);
    };

    // oxlint-disable-next-line unicorn/consistent-function-scoping
    const bitPack = (bits: Array<boolean>) => {
      const out: Array<number> = [];
      for (let i = 0; i < bits.length; i += 8) {
        let b = 0;
        for (let j = 0; j < 8 && i + j < bits.length; j++) {
          if (bits[i + j]) {
            b |= 1 << j;
          }
        }
        out.push(b);
      }
      return out;
    };

    switch (fc) {
      /* ------- coils & discrete bits ------------------------------ */
      case FC_READ_COILS: {
        const qty = (frame[4] << 8) | frame[5];
        const slice = this.coils.slice(addr, addr + qty);
        return ok([id, fc, bitPack(slice).length, ...bitPack(slice)]);
      }
      case FC_READ_DISCRETE_INPUTS: {
        const qty = (frame[4] << 8) | frame[5];
        const slice = this.discrete.slice(addr, addr + qty);
        return ok([id, fc, bitPack(slice).length, ...bitPack(slice)]);
      }
      case FC_WRITE_SINGLE_COIL: {
        const val = (frame[4] << 8) | frame[5]; // 0xFF00 or 0x0000
        this.coils[addr] = val === 0xff_00;
        return ok(Array.from(frame.slice(0, 6))); // echo
      }
      case FC_WRITE_MULTIPLE_COILS: {
        const qty = (frame[4] << 8) | frame[5];
        for (let i = 0; i < qty; i++) {
          const byte = frame[7 + (i >> 3)];
          this.coils[addr + i] = !!((byte >> (i & 7)) & 1);
        }
        return ok([id, fc, frame[2], frame[3], frame[4], frame[5]]);
      }

      /* ------- registers ----------------------------------------- */
      case FC_READ_HOLDING_REGISTERS: {
        const qty = (frame[4] << 8) | frame[5];
        const words = this.hregs.slice(addr, addr + qty);
        const bytes: Array<number> = [];
        words.forEach((w) => bytes.push(w >> 8, w & 0xff));
        return ok([id, fc, bytes.length, ...bytes]);
      }
      case FC_READ_INPUT_REGISTERS: {
        const qty = (frame[4] << 8) | frame[5];
        const words = this.iregs.slice(addr, addr + qty);
        const bytes: Array<number> = [];
        words.forEach((w) => bytes.push(w >> 8, w & 0xff));
        return ok([id, fc, bytes.length, ...bytes]);
      }
      case FC_WRITE_SINGLE_HOLDING_REGISTER: {
        const val = (frame[4] << 8) | frame[5];
        this.hregs[addr] = val;
        return ok(Array.from(frame.slice(0, 6)));
      }
      case FC_WRITE_MULTIPLE_HOLDING_REGISTERS: {
        const qty = (frame[4] << 8) | frame[5];
        for (let i = 0; i < qty; i++) {
          const hi = frame[7 + i * 2];
          const lo = frame[7 + i * 2 + 1];
          this.hregs[addr + i] = (hi << 8) | lo;
        }
        return ok([id, fc, frame[2], frame[3], frame[4], frame[5]]);
      }

      case FC_MASK_WRITE_REGISTER: {
        const andMask = (frame[4] << 8) | frame[5];
        const orMask = (frame[6] << 8) | frame[7];
        const cur = this.hregs[addr] & 0xff_ff;
        const next = (cur & andMask) | (orMask & (~andMask & 0xff_ff));
        this.hregs[addr] = next & 0xff_ff;
        return ok([id, fc, frame[2], frame[3], frame[4], frame[5], frame[6], frame[7]]);
      }

      case FC_READ_WRITE_MULTIPLE_REGISTERS: {
        const readAddr = (frame[2] << 8) | frame[3];
        const readQty = (frame[4] << 8) | frame[5];
        const writeAddr = (frame[6] << 8) | frame[7];
        const writeQty = (frame[8] << 8) | frame[9];
        for (let i = 0; i < writeQty; i++) {
          const hi = frame[11 + i * 2];
          const lo = frame[12 + i * 2];
          this.hregs[writeAddr + i] = (hi << 8) | lo;
        }
        const words = this.hregs.slice(readAddr, readAddr + readQty);
        const bytes: Array<number> = [];
        words.forEach((w) => bytes.push(w >> 8, w & 0xff));
        return ok([id, fc, bytes.length, ...bytes]);
      }

      case FC_READ_FILE_RECORD: {
        const file = (frame[4] << 8) | frame[5];
        const record = (frame[6] << 8) | frame[7];
        const len = (frame[8] << 8) | frame[9];
        const data = this.files[file].slice(record, record + len);
        const bytes: Array<number> = [];
        data.forEach((w) => bytes.push(w >> 8, w & 0xff));
        const subLen = bytes.length + 1; // + reference type
        const byteCnt = bytes.length + 3; // + sub-len + ref-type
        return ok([id, fc, byteCnt, subLen, 0x06, ...bytes]);
      }

      case FC_WRITE_FILE_RECORD: {
        const file = (frame[4] << 8) | frame[5];
        const record = (frame[6] << 8) | frame[7];
        const len = (frame[8] << 8) | frame[9];
        for (let i = 0; i < len; i++) {
          const hi = frame[10 + i * 2];
          const lo = frame[11 + i * 2];
          this.files[file][record + i] = (hi << 8) | lo;
        }
        return ok([id, fc, 0x07, 0x06, frame[4], frame[5], frame[6], frame[7], frame[8], frame[9]]);
      }

      case FC_READ_FIFO_QUEUE: {
        const count = this.fifo.length;
        const byteCnt = count * 2 + 2;
        const bytes: Array<number> = [];
        this.fifo.forEach((w) => bytes.push(w >> 8, w & 0xff));
        return ok([id, fc, byteCnt >> 8, byteCnt & 0xff, count >> 8, count & 0xff, ...bytes]);
      }

      default:
        throw new Error("Mock: unhandled FC 0x" + fc.toString(16));
    }
  }

  async close() {}
}

/* helper returns BOTH objects so tests can mutate mock directly */
function makeClient() {
  const mock = new MockTransport();
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion
  const cli = Object.create(ModbusRTU.prototype) as ModbusRTU;
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion
  (cli as any).transport = mock; // bypass private for tests only
  return { cli, mock };
}

/* ------------------------------------------------------------------ *
   TESTS
 * ------------------------------------------------------------------ */
describe("ModbusRTU high-level helpers (mock transport)", () => {
  /* --- Client factory --------------------------------------------- */
  it("setID / getID reflect the current slave address", () => {
    const { cli } = makeClient();

    cli.setID(17); // 0x11
    expect(cli.getID()).toBe(17);

    cli.setID(247); // max legal unit-id
    expect(cli.getID()).toBe(247);
  });

  it("setTimeout propagates to transport", () => {
    const { cli, mock } = makeClient();
    cli.setTimeout(2000);
    expect(cli.getTimeout()).toBe(2000);
    expect(mock.getTimeout()).toBe(2000);
  });

  it("getPort exposes underlying SerialPort", () => {
    const { cli, mock } = makeClient();
    expect(cli.getPort()).toBe(mock.port);
  });

  /* --- Holding registers ------------------------------------------- */
  it("reads holding registers", async () => {
    const { cli, mock } = makeClient();
    mock.hregs[0] = 0x12_34;
    mock.hregs[1] = 0x56_78;
    const res = await cli.readHoldingRegisters(0, 2);
    expect(res.data).toEqual([0x12_34, 0x56_78]);
  });

  it("writes single holding register", async () => {
    const { cli, mock } = makeClient();
    await cli.writeRegister(5, 0xbe_ef);
    expect(mock.hregs[5]).toBe(0xbe_ef);
  });

  it("writes multiple holding registers", async () => {
    const { cli, mock } = makeClient();
    await cli.writeRegisters(0x10, [0xaa_aa, 0xbb_bb]);
    expect(mock.hregs[0x10]).toBe(0xaa_aa);
    expect(mock.hregs[0x11]).toBe(0xbb_bb);
  });

  /* --- Coils -------------------------------------------------------- */
  it("reads coils", async () => {
    const { cli, mock } = makeClient();
    mock.coils[0] = true;
    mock.coils[3] = true;
    const res = await cli.readCoils(0, 8);
    expect(res.data.slice(0, 8)).toEqual([true, false, false, true, false, false, false, false]);
  });

  it("writes single coil", async () => {
    const { cli, mock } = makeClient();
    await cli.writeCoil(2, true);
    expect(mock.coils[2]).toBe(true);
  });

  it("writes multiple coils", async () => {
    const { cli, mock } = makeClient();
    await cli.writeCoils(0x10, [true, false, true]);
    expect(mock.coils.slice(0x10, 0x13)).toEqual([true, false, true]);
  });

  /* --- Input registers --------------------------------------------- */
  it("reads input registers", async () => {
    const { cli, mock } = makeClient();
    mock.iregs[0x10] = 0x0b_ad;
    const res = await cli.readInputRegisters(0x10, 1);
    expect(res.data).toEqual([0x0b_ad]);
  });

  /* --- Discrete inputs --------------------------------------------- */
  it("reads discrete inputs", async () => {
    const { cli, mock } = makeClient();
    mock.discrete[5] = false;
    const res = await cli.readDiscreteInputs(0, 8);
    expect(res.data.slice(0, 8)).toEqual([true, true, true, true, true, false, true, true]);
  });

  /* --- Optional data access functions ------------------------------ */

  it("maskWriteRegister modifies register using masks", async () => {
    const { cli, mock } = makeClient();
    mock.hregs[0x50] = 0x12_34;
    await cli.maskWriteRegister(0x50, 0x0f_0f, 0xf0_f0);
    const expected = (0x12_34 & 0x0f_0f) | (0xf0_f0 & (~0x0f_0f & 0xff_ff));
    expect(mock.hregs[0x50]).toBe(expected & 0xff_ff);
  });

  it("readWriteRegisters writes and reads registers", async () => {
    const { cli, mock } = makeClient();
    mock.hregs[0] = 0x11_11;
    mock.hregs[1] = 0x22_22;
    const res = await cli.readWriteRegisters(0, 2, 0x10, [0xaa_aa, 0x55_55]);
    expect(mock.hregs[0x10]).toBe(0xaa_aa);
    expect(mock.hregs[0x11]).toBe(0x55_55);
    expect(res.data).toEqual([0x11_11, 0x22_22]);
  });

  it("readFileRecord retrieves words from mock file", async () => {
    const { cli, mock } = makeClient();
    mock.files[1][3] = 0x12_34;
    mock.files[1][4] = 0x56_78;
    const res = await cli.readFileRecord(1, 3, 2);
    expect(res.data).toEqual([0x12_34, 0x56_78]);
  });

  it("writeFileRecord stores words into mock file", async () => {
    const { cli, mock } = makeClient();
    await cli.writeFileRecord(2, 0, [0x11_11, 0x22_22]);
    expect(mock.files[2][0]).toBe(0x11_11);
    expect(mock.files[2][1]).toBe(0x22_22);
  });

  it("readFifoQueue returns queued words", async () => {
    const { cli, mock } = makeClient();
    mock.fifo = [0x11_11, 0x22_22, 0x33_33];
    const res = await cli.readFifoQueue(0);
    expect(res.data).toEqual([0x11_11, 0x22_22, 0x33_33]);
  });
});
