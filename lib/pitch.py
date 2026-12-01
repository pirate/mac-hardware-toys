"""Frequency estimation and scale correction for mono streams."""

import math

import numpy as np


def peak_frequencies(magnitude, peaks, rate, size):
    # Interpolate log magnitude around each Hann-windowed peak. Using only the
    # FFT bin center would make tuning audibly jump with the analysis window.
    neighbors = [magnitude[peaks - 1], magnitude[peaks],
                 magnitude[np.minimum(peaks + 1, len(magnitude) - 1)]]
    left, middle, right = np.log(np.maximum(1e-100, neighbors))
    slope = left - 2 * middle + right
    offset = np.divide(0.5 * (left - right), slope, out=np.zeros_like(slope), where=slope < 0)
    offset[peaks == len(magnitude) - 1] = 0
    return (peaks + np.clip(offset, -0.5, 0.5)) * rate / size


class DominantPitch:
    def __init__(self, rate, window_seconds=0.04):
        self.rate = rate
        self.size = max(8, round(rate * window_seconds))
        self.history = np.empty(0)

    def update(self, frame):
        self.history = np.concatenate((self.history, frame))[-self.size:]
        if len(self.history) < 4:
            return None
        centered = self.history - self.history.mean()
        spectrum = abs(np.fft.rfft(centered * np.hanning(len(centered))))
        peak = 1 + np.argmax(spectrum[1:])
        if spectrum[peak] <= 1e-12:
            return None
        return float(peak_frequencies(spectrum, np.array([peak]), self.rate, len(centered))[0])


SCALES = {
    "chromatic": tuple(range(12)),
    "major": (0, 2, 4, 5, 7, 9, 11),
    "minor": (0, 2, 3, 5, 7, 8, 10),
    "pentatonic": (0, 2, 4, 7, 9),
    "minor-pentatonic": (0, 3, 5, 7, 10),
}


class ScaleTuner:
    def __init__(self, rate, hop, scale, root, reference, strength):
        self.rate = rate
        self.hop = hop
        self.size = 4 * hop
        self.scale = np.asarray(SCALES[scale]) + root
        self.reference = reference
        self.strength = strength
        self.window = np.hanning(self.size + 1)[:-1]
        self.input = np.zeros(self.size)
        self.output = np.zeros(self.size)
        self.previous = {}

    def shifts(self, frequencies):
        notes = 69 + 12 * np.log2(frequencies / self.reference)
        # Include neighboring octaves so notes can snap across the root.
        octaves = np.floor((notes - self.scale[0]) / 12)
        neighbors = 12 * np.arange(-1, 2)[:, None] + self.scale
        candidates = 12 * octaves[:, None] + neighbors.ravel()
        distances = abs(candidates - notes[:, None])
        nyquist_note = 69 + 12 * math.log2((self.rate / 2) / self.reference)
        distances[candidates >= nyquist_note] = np.inf
        nearest = candidates[np.arange(len(notes)), np.argmin(distances, axis=1)]
        return frequencies * np.expm1((nearest - notes) * self.strength * math.log(2) / 12)

    def process(self, block):
        self.input[:-self.hop] = self.input[self.hop:]
        self.input[-self.hop:] = block
        spectrum = np.fft.rfft(self.input * self.window)
        mag = abs(spectrum)
        # Retain the broadband residual. Move each resolved tone and the bins
        # around it together, preserving relative phases within that tone.
        mid = mag[1:-1]
        cutoff = max(1e-12, 0.01 * mag.max(), 3 * np.median(mag))
        peaks = 1 + np.flatnonzero((mid > mag[:-2]) & (mid >= mag[2:]) & (mid > cutoff))
        corrected = spectrum.copy()
        previous = self.previous
        self.previous = {}
        if len(peaks):
            freqs = peak_frequencies(mag, peaks, self.rate, self.size)
            deltas = self.shifts(freqs)
            boundaries = (peaks[1:] + peaks[:-1]) // 2 + 1
            for i, (peak, delta) in enumerate(zip(peaks, deltas)):
                # Follow a moving peak across adjacent bins, keeping the phase
                # offset continuous between overlapping synthesis windows.
                phase = next((previous[k] for k in (peak, peak - 1, peak + 1) if k in previous), 0.0)
                self.previous[peak] = (phase + 2 * math.pi * delta * self.hop / self.rate) % math.tau
                shift = round(delta * self.size / self.rate)
                left = boundaries[i - 1] if i else 1
                right = boundaries[i] if i < len(boundaries) else len(mag) - 1
                lo = max(left, peak - 4)
                hi = min(right, peak + 5)
                # Center the phase rotation in the window; a whole-bin shift
                # contributes pi radians per bin at that point.
                corrected[lo:hi] -= spectrum[lo:hi]
                lo, hi = max(lo, 1 - shift), min(hi, len(mag) - 1 - shift)
                if hi > lo:
                    corrected[lo + shift:hi + shift] += spectrum[lo:hi] * np.exp(1j * (phase - math.pi * shift))
        # Four overlapping Hann windows have a constant sum of squares of 1.5.
        self.output += np.fft.irfft(corrected, n=self.size) * self.window / 1.5
        result = self.output[:self.hop].astype(np.float32)
        self.output[:-self.hop] = self.output[self.hop:]
        self.output[-self.hop:] = 0
        return result
