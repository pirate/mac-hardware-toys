"""Utilities for streaming mono float32 signals through stdin/stdout.

Protocol:
- Header line: b"MSIG1 <sample_rate>\\n"
- Payload: little-endian float32 mono samples.
"""


import math
import os
from functools import wraps
import sys
from dataclasses import dataclass
from typing import BinaryIO, Iterator, Optional

import numpy as np

from lib.bootstrap import finite_float
from lib.output_bus import OutputError

MAGIC = b"MSIG1 "


class StreamFormatError(RuntimeError):
    """Raised when the input stream does not match expected format."""


def stream_command(main):
    """Report format errors even when the producer fails halfway through a stream."""
    @wraps(main)
    def run(*args, **kwargs):
        try:
            return main(*args, **kwargs)
        except KeyboardInterrupt:
            return 0
        except OutputError as exc:
            print(f"{os.path.basename(sys.argv[0])}: {exc}", file=sys.stderr)
            return 1
        except StreamFormatError as exc:
            print(f"{os.path.basename(sys.argv[0])}: {exc}", file=sys.stderr)
            return 2
    return run


def format_header(rate: float) -> bytes:
    if not math.isfinite(rate) or rate <= 0:
        raise StreamFormatError("sample rate must be finite and > 0")
    # Use the shortest exact representation, including fractional sensor rates.
    token = str(int(rate)) if float(rate).is_integer() else repr(float(rate))
    return MAGIC + token.encode("ascii") + b"\n"


def add_raw_input_args(parser):
    parser.add_argument("--raw-input", action="store_true", help="Read headerless little-endian float32 mono samples.")
    parser.add_argument("--rate", type=finite_float, help="Input sample rate in Hz (required with --raw-input).")


def add_output_mapping(parser, targets):
    for control, default in zip(("pitch", "volume"), targets):
        parser.add_argument(f"--{control}", choices=targets,
                            help=f"Output controlled by incoming {control} (default: {default}).")


def swapped_output_mapping(parser, args, targets):
    # Assign the other control automatically when only one side is changed.
    if args.pitch and args.pitch == args.volume:
        parser.error("--pitch and --volume must drive different outputs")
    return args.pitch == targets[1] or args.volume == targets[0]


@dataclass
class FloatSignalReader:
    """Incrementally read float32 mono samples from a stream."""

    stream: BinaryIO
    sample_rate: float
    carry: bytearray

    @classmethod
    def from_stdin(
        cls,
        *,
        raw: bool = False,
        sample_rate: Optional[float] = None,
    ) -> "FloatSignalReader":
        stream = sys.stdin.buffer
        rate, prefix = read_header(stream, raw=raw, sample_rate=sample_rate)
        return cls(stream=stream, sample_rate=rate, carry=bytearray(prefix))

    def iter_chunks(self, chunk_bytes: int = 16384) -> Iterator[np.ndarray]:
        """Yield chunks as float32 numpy arrays."""
        read1 = getattr(self.stream, "read1", None)
        reader = read1 if callable(read1) else self.stream.read
        # Raw input may already hold a full sample. Deliver it even
        # when the producer is paused or has closed a one-sample raw stream.
        pending, self.carry = self.carry, bytearray()
        while True:
            if len(pending) >= 4:
                aligned = len(pending) // 4 * 4
                samples = np.frombuffer(pending[:aligned], dtype="<f4")
                # Invalid sensor readings represent silence across consumers.
                if not np.isfinite(samples).all():
                    samples = np.where(np.isfinite(samples), samples, np.float32(0))
                yield samples
                pending = pending[aligned:]
            data = reader(chunk_bytes)
            if not data:
                if pending:
                    raise StreamFormatError("truncated float32 sample at end of input")
                return
            pending.extend(data)

    def iter_frames(self, size: int) -> Iterator[np.ndarray]:
        """Group samples by signal time so DSP results are independent of pipe reads."""
        yield from group_frames(self.iter_chunks(chunk_bytes=size * 4), size)

    def iter_rms(self, update_hz: float) -> Iterator[tuple[float, float]]:
        """Yield (RMS, seconds) for each complete or final partial window."""
        size = max(1, round(self.sample_rate / update_hz))
        for frame in self.iter_frames(size):
            clean = frame.astype(np.float64)
            yield float(np.sqrt(np.mean(clean * clean))), frame.size / self.sample_rate


def group_frames(chunks, size: int) -> Iterator[np.ndarray]:
    frame = np.empty(size, dtype=np.float32)
    used = 0
    for chunk in chunks:
        while chunk.size:
            count = min(chunk.size, size - used)
            frame[used:used + count] = chunk[:count]
            used += count
            chunk = chunk[count:]
            if used == size:
                yield frame
                frame = np.empty(size, dtype=np.float32)
                used = 0
    if used:
        yield frame[:used]


@dataclass
class FloatSignalWriter:
    """Write float32 mono samples to stdout."""

    stream: BinaryIO
    sample_rate: float

    @classmethod
    def to_stdout(cls, *, sample_rate: float, raw: bool = False) -> "FloatSignalWriter":
        writer = cls(stream=sys.stdout.buffer, sample_rate=float(sample_rate))
        if not raw:
            writer.write_header()
        return writer

    def write_header(self) -> None:
        self.stream.write(format_header(self.sample_rate))
        self.stream.flush()

    def write(self, samples: np.ndarray) -> None:
        arr = np.asarray(samples, dtype=np.float32)
        if arr.ndim != 1:
            arr = arr.reshape(-1)
        self.stream.write(arr.astype("<f4", copy=False).tobytes())

    def flush(self) -> None:
        self.stream.flush()


def read_header(
    stream: BinaryIO,
    *,
    raw: bool = False,
    sample_rate: Optional[float] = None,
) -> tuple[float, bytes]:
    """Read an MSIG header, or treat the stream as raw float32 data."""
    if raw:
        if sample_rate is None or not math.isfinite(sample_rate) or sample_rate <= 0:
            raise StreamFormatError("raw mode requires --rate with a finite positive sample rate")
        first = stream.read(4)
        if not first:
            raise EOFError("no input available")
        return float(sample_rate), first

    if sample_rate is not None:
        raise StreamFormatError("--rate is for --raw-input; MSIG1 supplies its own sample rate")
    prefix = stream.read(6)
    if not prefix:
        raise EOFError("no input available")

    if prefix != MAGIC:
        raise StreamFormatError("expected MSIG1 header; for raw float32 use --raw-input --rate HZ")
    token = stream.readline(65)
    if not token.endswith(b"\n") or len(token) > 64:
        raise StreamFormatError("incomplete or oversized MSIG1 header")
    try:
        rate = float(token.decode("ascii").strip())
    except ValueError as exc:
        raise StreamFormatError("invalid MSIG1 sample rate") from exc
    if not math.isfinite(rate) or rate <= 0:
        raise StreamFormatError("sample rate must be finite and > 0")
    return rate, b""


def install_sigpipe_default() -> None:
    """Use default SIGPIPE behavior so broken pipes exit quietly in UNIX pipelines."""
    try:
        import signal

        signal.signal(signal.SIGPIPE, signal.SIG_DFL)
    except Exception:
        pass


def read_float32_all_from_stdin_raw() -> np.ndarray:
    """Read all remaining stdin bytes as float32, dropping trailing partial sample."""
    data = sys.stdin.buffer.read()
    n_aligned = (len(data) // 4) * 4
    if n_aligned <= 0:
        return np.zeros(0, dtype=np.float32)
    return np.frombuffer(data[:n_aligned], dtype="<f4").astype(np.float32, copy=False)


def is_tty_stdin() -> bool:
    return os.isatty(sys.stdin.fileno())
