export class RangeNotSatisfiableError extends Error {}

export function parseByteRange(header, size) {
  if (!header) return null;
  if (!Number.isSafeInteger(size) || size <= 0) {
    throw new RangeNotSatisfiableError('Invalid resource size');
  }

  const match = /^bytes=(\d*)-(\d*)(?:,.*)?$/i.exec(header.trim());
  if (!match || (!match[1] && !match[2])) {
    throw new RangeNotSatisfiableError('Invalid byte range');
  }

  let start;
  let end;

  if (!match[1]) {
    const suffixLength = Number.parseInt(match[2], 10);
    if (!Number.isSafeInteger(suffixLength) || suffixLength <= 0) {
      throw new RangeNotSatisfiableError('Invalid suffix range');
    }
    start = Math.max(size - suffixLength, 0);
    end = size - 1;
  } else {
    start = Number.parseInt(match[1], 10);
    end = match[2] ? Number.parseInt(match[2], 10) : size - 1;
  }

  if (
    !Number.isSafeInteger(start) ||
    !Number.isSafeInteger(end) ||
    start < 0 ||
    start >= size ||
    end < start
  ) {
    throw new RangeNotSatisfiableError('Range is outside the resource');
  }

  return { start, end: Math.min(end, size - 1) };
}
