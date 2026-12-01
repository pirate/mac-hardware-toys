// Transform the newest Hann-windowed samples. Zero padding preserves the bin
// frequencies when the live viewer needs a shorter observation window.
export function spectrum(wave, length, mean, real, imag) {
  const size = real.length;
  const start = wave.length - length;
  imag.fill(0);
  // Bit-reversed input lets every butterfly stage run in place.
  for (let i = 0, reversed = 0; i < size; i++) {
    const window = i < length ? .5 - .5 * Math.cos(2 * Math.PI * i / length) : 0;
    real[reversed] = i < length ? (wave[start + i] - mean) * window : 0;
    let bit = size >> 1;
    while (bit && (reversed & bit)) {
      reversed ^= bit;
      bit >>= 1;
    }
    reversed ^= bit;
  }
  for (let width = 2; width <= size; width *= 2) {
    const angle = -2 * Math.PI / width;
    const cosine = Math.cos(angle), sine = Math.sin(angle);
    for (let start = 0; start < size; start += width) {
      let wr = 1, wi = 0;
      for (let k = 0; k < width / 2; k++) {
        const a = start + k, b = a + width / 2;
        const re = wr * real[b] - wi * imag[b], im = wr * imag[b] + wi * real[b];
        real[b] = real[a] - re;
        imag[b] = imag[a] - im;
        real[a] += re;
        imag[a] += im;
        const next = wr * cosine - wi * sine;
        wi = wr * sine + wi * cosine;
        wr = next;
      }
    }
  }
}
