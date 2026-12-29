/**
 * UF2 image parser, encoder, and RP2040 flash/bootrom loader for rp2040js.
 *
 * Implements Microsoft UF2 specification (512-byte blocks) for Raspberry Pi RP2040
 * (family ID 0xE48BFF56, XIP flash base 0x10000000).
 */

export const UF2_BLOCK_SIZE = 512;
export const UF2_MAGIC_START0 = 0x0a324655; // "UF2\n"
export const UF2_MAGIC_START1 = 0x9e5d5157;
export const UF2_MAGIC_END = 0x0ab16f30;

export const UF2_FLAG_NOT_MAIN_FLASH = 0x00000001;
export const UF2_FLAG_FAMILY_ID_PRESENT = 0x00002000;

export const RP2040_FAMILY_ID = 0xe48bff56;
export const RP2040_FLASH_BASE = 0x10000000;
export const RP2040_FLASH_MAX_SIZE = 16 * 1024 * 1024;

/**
 * Parse a UF2 Uint8Array/Buffer into structured blocks.
 */
export function parseUF2(input) {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  if (bytes.byteLength === 0 || bytes.byteLength % UF2_BLOCK_SIZE !== 0) {
    throw new Error(
      `Invalid UF2 size ${bytes.byteLength}: must be a non-zero multiple of ${UF2_BLOCK_SIZE} bytes`,
    );
  }

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const blockCount = bytes.byteLength / UF2_BLOCK_SIZE;
  const blocks = [];
  const familyIds = new Set();
  let minAddr = Infinity;
  let maxAddr = 0;
  let totalPayloadBytes = 0;
  let rp2040Blocks = 0;

  for (let i = 0; i < blockCount; i++) {
    const off = i * UF2_BLOCK_SIZE;
    const magicStart0 = view.getUint32(off + 0, true);
    const magicStart1 = view.getUint32(off + 4, true);
    const flags = view.getUint32(off + 8, true);
    const targetAddr = view.getUint32(off + 12, true);
    const payloadSize = view.getUint32(off + 16, true);
    const blockNo = view.getUint32(off + 20, true);
    const numBlocks = view.getUint32(off + 24, true);
    const familyId = view.getUint32(off + 28, true);
    const magicEnd = view.getUint32(off + 508, true);

    if (
      magicStart0 !== UF2_MAGIC_START0 ||
      magicStart1 !== UF2_MAGIC_START1 ||
      magicEnd !== UF2_MAGIC_END
    ) {
      throw new Error(
        `Invalid UF2 magic at block ${i}: start0=0x${magicStart0.toString(16)}, start1=0x${magicStart1.toString(16)}, end=0x${magicEnd.toString(16)}`,
      );
    }

    if (payloadSize > 476) {
      throw new Error(`Invalid UF2 payloadSize ${payloadSize} at block ${i} (max 476)`);
    }

    const hasFamilyId = (flags & UF2_FLAG_FAMILY_ID_PRESENT) !== 0;
    const isNotMainFlash = (flags & UF2_FLAG_NOT_MAIN_FLASH) !== 0;
    if (hasFamilyId) {
      familyIds.add(familyId);
    }
    const isRp2040 = !hasFamilyId || familyId === RP2040_FAMILY_ID;
    if (isRp2040 && !isNotMainFlash) {
      rp2040Blocks++;
      if (targetAddr < minAddr) minAddr = targetAddr;
      if (targetAddr + payloadSize > maxAddr) maxAddr = targetAddr + payloadSize;
      totalPayloadBytes += payloadSize;
    }

    const payload = bytes.slice(off + 32, off + 32 + payloadSize);
    blocks.push({
      blockNo,
      numBlocks,
      flags,
      targetAddr,
      payloadSize,
      familyId: hasFamilyId ? familyId : null,
      isNotMainFlash,
      isRp2040,
      payload,
    });
  }

  return {
    blocks,
    totalBlocks: blockCount,
    rp2040Blocks,
    minAddr: minAddr === Infinity ? null : minAddr,
    maxAddr: maxAddr === 0 ? null : maxAddr,
    totalPayloadBytes,
    familyIds: Array.from(familyIds).map((id) => `0x${id.toString(16).padStart(8, '0')}`),
  };
}

/**
 * Encode raw binary bytes into a valid RP2040 UF2 image (256-byte payloads per block).
 */
export function encodeUF2(
  payloadBytes,
  baseAddr = RP2040_FLASH_BASE,
  familyId = RP2040_FAMILY_ID,
  chunkSize = 256,
) {
  const src = payloadBytes instanceof Uint8Array ? payloadBytes : new Uint8Array(payloadBytes);
  const numBlocks = Math.max(1, Math.ceil(src.length / chunkSize));
  const out = new Uint8Array(numBlocks * UF2_BLOCK_SIZE);
  const view = new DataView(out.buffer);

  for (let i = 0; i < numBlocks; i++) {
    const off = i * UF2_BLOCK_SIZE;
    const start = i * chunkSize;
    const end = Math.min(src.length, start + chunkSize);
    const len = end - start;

    view.setUint32(off + 0, UF2_MAGIC_START0, true);
    view.setUint32(off + 4, UF2_MAGIC_START1, true);
    view.setUint32(off + 8, UF2_FLAG_FAMILY_ID_PRESENT, true);
    view.setUint32(off + 12, (baseAddr + start) >>> 0, true);
    view.setUint32(off + 16, len, true);
    view.setUint32(off + 20, i, true);
    view.setUint32(off + 24, numBlocks, true);
    view.setUint32(off + 28, familyId >>> 0, true);
    out.set(src.subarray(start, end), off + 32);
    view.setUint32(off + 508, UF2_MAGIC_END, true);
  }

  return out;
}

/**
 * Load parsed or raw UF2 blocks into an rp2040js RP2040 instance's XIP flash.
 * Note: call rp2040.loadBootrom(...) BEFORE loadUF2IntoRP2040 because loadBootrom()
 * invokes rp2040.reset(), which erases flash to 0xFF!
 */
export function loadUF2IntoRP2040(rp2040, uf2Input) {
  const parsed = uf2Input instanceof Uint8Array || ArrayBuffer.isView(uf2Input)
    ? parseUF2(uf2Input)
    : uf2Input;

  let blocksLoaded = 0;
  let bytesLoaded = 0;
  let skippedBlocks = 0;

  for (const block of parsed.blocks) {
    if (block.isNotMainFlash || !block.isRp2040) {
      skippedBlocks++;
      continue;
    }
    const flashOffset = (block.targetAddr - RP2040_FLASH_BASE) >>> 0;
    if (flashOffset + block.payloadSize > rp2040.flash.length) {
      skippedBlocks++;
      continue;
    }
    rp2040.flash.set(block.payload, flashOffset);
    blocksLoaded++;
    bytesLoaded += block.payloadSize;
  }

  // Inspect standard RP2040 boot2 (0x10000000..0x100000FF) and app vector table (0x10000100)
  const word0 = rp2040.flashView.getUint32(0x00, true);
  const word1 = rp2040.flashView.getUint32(0x04, true);
  const boot2Crc = rp2040.flashView.getUint32(0xfc, true);
  const vt0Sp = rp2040.flashView.getUint32(0x100, true);
  const vt0Reset = rp2040.flashView.getUint32(0x104, true);

  const hasBootStage2 = word0 !== 0xffffffff && boot2Crc !== 0xffffffff && (vt0Sp & 0xff000000) === 0x20000000;
  const vectorTableAddr = hasBootStage2 ? RP2040_FLASH_BASE + 0x100 : RP2040_FLASH_BASE;
  const initialSp = hasBootStage2 ? vt0Sp : word0;
  const resetVector = hasBootStage2 ? vt0Reset : word1;

  return {
    totalBlocks: parsed.totalBlocks,
    blocksLoaded,
    skippedBlocks,
    bytesLoaded,
    minAddr: parsed.minAddr !== null ? `0x${parsed.minAddr.toString(16)}` : null,
    maxAddr: parsed.maxAddr !== null ? `0x${parsed.maxAddr.toString(16)}` : null,
    familyIds: parsed.familyIds,
    hasBootStage2,
    vectorTableAddr: `0x${vectorTableAddr.toString(16)}`,
    initialSp: `0x${initialSp.toString(16).padStart(8, '0')}`,
    resetVector: `0x${resetVector.toString(16).padStart(8, '0')}`,
  };
}

/**
 * Parse a 16KB RP2040 bootrom from raw binary buffer (4096 uint32 words).
 */
export function bootromBufferToUint32(buf) {
  const bytes = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  const words = new Uint32Array(4096);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const count = Math.min(words.length, Math.floor(bytes.byteLength / 4));
  for (let i = 0; i < count; i++) {
    words[i] = view.getUint32(i * 4, true);
  }
  return words;
}

/**
 * Parse wokwi/rp2040js demo/bootrom.ts text into a Uint32Array(4096).
 */
export function parseBootromTs(tsText) {
  const matches = tsText.match(/0x[0-9a-fA-F]{1,8}/g);
  if (!matches || matches.length < 1024) {
    throw new Error(`Could not parse RP2040 bootrom words from source (found ${matches?.length ?? 0})`);
  }
  const words = new Uint32Array(4096);
  const count = Math.min(words.length, matches.length);
  for (let i = 0; i < count; i++) {
    words[i] = Number.parseInt(matches[i], 16) >>> 0;
  }
  return words;
}

/**
 * Install a minimal synthetic ARM Cortex-M0+ vector table at 0x00000000
 * that jumps straight to XIP flash vector table at `entryVectorTableAddr`
 * (used for bare-metal Thumb tests without requiring external bootrom binary).
 */
export function installMinimalFlashBootStub(rp2040, entryVectorTableAddr = RP2040_FLASH_BASE) {
  const rom = new Uint32Array(4096);
  // 0x00000000: Initial SP (top of SRAM)
  rom[0] = 0x20041f00;
  // 0x00000004: Reset vector -> 0x00000011 (Thumb bit set)
  rom[1] = 0x00000011;
  // 0x00000008..0x0000000F: NMI / HardFault -> BKPT #0xFF loop at 0x00000021
  rom[2] = 0x00000021;
  rom[3] = 0x00000021;

  // Tiny Thumb-1 stub at 0x00000010:
  //   0x10: LDR R0, [PC, #12]   ; 0x4803 -> loads entryVectorTableAddr from 0x20? Wait: align4(0x10+4)=0x14, +12=0x20
  //   0x12: LDR R1, [R0, #0]    ; 0x6801 -> SP from flash[0]
  //   0x14: MOV SP, R1          ; 0x468D -> SP = R1
  //   0x16: LDR R2, [R0, #4]    ; 0x6842 -> Reset vector from flash[4]
  //   0x18: BX  R2              ; 0x4710 -> jump to Reset handler
  //   0x1A: BKPT #0xFE          ; 0xBEFE
  //   0x1C: NOP                 ; 0x46C0
  //   0x1E: NOP                 ; 0x46C0
  //   0x20: BKPT #0xFF          ; 0xBEFF (HardFault/NMI trap at 0x20)
  //   0x22: B .                 ; 0xE7FE
  //   0x24: .word entryVectorTableAddr (Wait: PC+4 at 0x10 is 0x14, so offset +16 => imm8=4 => 0x4804!)
  const stubBytes = new Uint8Array(rom.buffer);
  const view = new DataView(stubBytes.buffer);
  view.setUint16(0x10, 0x4804, true); // LDR R0, [PC, #16] -> 0x14 + 16 = 0x24
  view.setUint16(0x12, 0x6801, true); // LDR R1, [R0, #0]
  view.setUint16(0x14, 0x468d, true); // MOV SP, R1 (01000110 1 0001 101)
  view.setUint16(0x16, 0x6842, true); // LDR R2, [R0, #4]
  view.setUint16(0x18, 0x4710, true); // BX R2
  view.setUint16(0x1a, 0xbefe, true); // BKPT #0xFE
  view.setUint16(0x20, 0xbeff, true); // BKPT #0xFF (fault handler)
  view.setUint16(0x22, 0xe7fe, true); // B .
  view.setUint32(0x24, entryVectorTableAddr >>> 0, true);

  rp2040.loadBootrom(rom);
}
