#!/usr/bin/env python3
"""Estimate heartbeat BPM/confidence from a streamed mono signal."""


import argparse
import json
import os
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent
LIB_ROOT = ROOT / "lib"
for _p in reversed((LIB_ROOT, ROOT)):
    if str(_p) not in sys.path:
        sys.path.insert(0, str(_p))

from lib.bootstrap import finite_float, maybe_reexec_venv

maybe_reexec_venv(__file__)

from lib.signal_stream import stream_command


def build_parser() -> argparse.ArgumentParser:
    p = argparse.ArgumentParser(
        allow_abbrev=False,
        description=(
            "Consume an MSIG1 float32 mono stream and emit periodic BPM estimates "
            "as JSON lines. When stdout is piped, the input stream is passed through "
            "on stdout and JSON is emitted to stderr."
        )
    )
    p.add_argument(
        "--interval",
        type=finite_float,
        default=1.0,
        help="Emit interval in stream seconds (default: 1.0).",
    )
    p.add_argument(
        "--window-seconds",
        type=finite_float,
        default=10.0,
        help="Estimator history window (default: 10.0).",
    )
    p.add_argument(
        "--chunk-bytes",
        type=int,
        default=16384,
        help="Read size in bytes (default: 16384).",
    )
    p.add_argument(
        "--rate",
        type=finite_float,
        default=None,
        help="Input sample rate Hz (required with --raw-input).",
    )
    p.add_argument(
        "--emit-final",
        action="store_true",
        help="Emit one final estimate at EOF if the interval boundary was not hit.",
    )
    p.add_argument("--raw-input", action="store_true", help="Read headerless float32 mono samples (requires --rate).")
    p.add_argument("--raw-output", action="store_true", help="Pass through headerless float32 samples on stdout.")
    p.add_argument("--json", action="store_true", help="Always write BPM estimates as JSON lines on stdout.")
    return p


def emit_line(
    *,
    stream_seconds: float,
    bpm: float | None,
    confidence: float,
    sample_rate: float,
    samples_seen: int,
    out_stream: object,
) -> None:
    payload = {
        "t_sec": round(stream_seconds, 3),
        "samples": int(samples_seen),
        "sample_rate_hz": sample_rate,
        "bpm": None if bpm is None else round(float(bpm), 2),
        "confidence": round(float(confidence), 3),
    }
    print(json.dumps(payload, separators=(",", ":")), file=out_stream, flush=True)


@stream_command
def main() -> int:
    args = build_parser().parse_args()

    from lib.dsp import HeartbeatEstimator
    from lib.signal_stream import (
        FloatSignalReader,
        FloatSignalWriter,
        StreamFormatError,
        install_sigpipe_default,
    )

    install_sigpipe_default()

    if args.interval <= 0:
        print("error: --interval must be > 0", file=sys.stderr)
        return 2
    if args.window_seconds < 5:
        print("error: --window-seconds must be >= 5", file=sys.stderr)
        return 2
    if args.chunk_bytes < 4:
        print("error: --chunk-bytes must be >= 4", file=sys.stderr)
        return 2

    try:
        reader = FloatSignalReader.from_stdin(raw=args.raw_input, sample_rate=args.rate)
    except EOFError:
        return 0
    except StreamFormatError as exc:
        print(f"error: {exc}", file=sys.stderr)
        return 2

    estimator = HeartbeatEstimator(
        sample_rate=reader.sample_rate, window_seconds=args.window_seconds
    )
    stdout_piped = not args.json and not os.isatty(sys.stdout.fileno())
    json_stream = sys.stderr if stdout_piped else sys.stdout
    writer = FloatSignalWriter.to_stdout(sample_rate=reader.sample_rate, raw=args.raw_output) if stdout_piped else None
    emit_every = max(1, int(round(args.interval * reader.sample_rate)))
    next_emit = emit_every
    samples_seen = 0
    emitted = 0

    for chunk in reader.iter_chunks(chunk_bytes=args.chunk_bytes):
        if writer is not None:
            writer.write(chunk)
            writer.flush()

        # A pipe read can span several intervals. Feed only samples available
        # at each timestamp so telemetry is independent of OS buffering.
        pos = 0
        while pos < chunk.size:
            count = min(chunk.size - pos, next_emit - samples_seen)
            estimator.add(chunk[pos:pos + count])
            pos += count
            samples_seen += count
            if samples_seen < next_emit:
                continue
            bpm, conf = estimator.estimate()
            emit_line(
                stream_seconds=next_emit / reader.sample_rate,
                bpm=bpm,
                confidence=conf,
                sample_rate=reader.sample_rate,
                samples_seen=next_emit,
                out_stream=json_stream,
            )
            emitted += 1
            next_emit += emit_every

    if args.emit_final and samples_seen > 0:
        last_boundary = (next_emit - emit_every) if emitted > 0 else 0
        if samples_seen > last_boundary:
            bpm, conf = estimator.estimate()
            emit_line(
                stream_seconds=samples_seen / reader.sample_rate,
                bpm=bpm,
                confidence=conf,
                sample_rate=reader.sample_rate,
                samples_seen=samples_seen,
                out_stream=json_stream,
            )

    return 0


if __name__ == "__main__":
    raise SystemExit(main())
