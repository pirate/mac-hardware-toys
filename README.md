# 🎛️ CLIs to Get/Set/Stream Mac Hardware Outputs & Sensors Inputs

---

Modern MacBook Pros are full of interesting hardware: lid-angle and ambient-light sensors, microphones, undocumented MEMS accelerometers and gyroscopes, plus fast controls for keyboard/display brightness, speakers, fans, and more.

This repo exposes that hardware as small, fast, composable Unix CLIs backed by Apple’s private APIs.

[Play with the interactive patch bay](https://pirate.github.io/mac-hardware-toys/).

* **Sensors**

  * 📳 [`accelerometer`](#accelerometer)
  * 🎧 [`airpods-accelerometer`](#airpods-accelerometer)
  * 🎧 [`airpods-gyroscope`](#airpods-gyroscope)
  * 💡 [`ambient-light`](#ambient-light)
  * 📷 [`camera-motion`](#camera-motion)
  * 🪐 [`gyroscope`](#gyroscope)
  * 🌐 [`latency-bandwidth`](#latency-bandwidth)
  * 💻 [`lid-angle`](#lid-angle)
  * 🧲 [`lid-magnetic-flux`](#lid-magnetic-flux)
  * 🧭 [`magnetometer`](#magnetometer)
  * 🎤 [`microphone`](#microphone)
  * ⚡ [`power-sensor`](#power-sensor)
  * 〰️ [`sine`](#sine)
  * 🌡️ [`temp-sensor`](#temp-sensor)
  * 👇 [`trackpad-force`](#trackpad-force)
  * 👆 [`trackpad-xy`](#trackpad-xy)
  * 📶 [`wifi-signal`](#wifi-signal)

* **Transformers**

  * 🎼 [`autotune`](#autotune)
  * 🗜 [`bandpass`](#bandpass-low_hz-high_hz)
  * ⏭ [`frequency-shift`](#frequency-shift-factor)
  * ❤️ [`heartbeat`](#heartbeat)
  * 🥁 [`metronome`](#metronome-bpm)
  * 🎚 [`mix`](#mix)
  * 🎚 [`volume-shift`](#volume-shift-gain)

* **Outputs**

  * 🟢 [`capslock-light`](#capslock-light)
  * 𖣘 [`fan-speed`](#fan-speed)
  * ⌨️ [`keyboard-brightness`](#keyboard-brightness)
  * 🔌 [`magsafe-led`](#magsafe-led)
  * 🔆 [`screen-brightness`](#screen-brightness)
  * 🌈 [`screen-color`](#screen-color)
  * 🔈 [`speaker`](#speaker)
  * 📳 [`trackpad-vibration`](#trackpad-vibration)
  * 📊 [`visualizer`](#visualizer)


---

## Quickstart

```bash
# recommended: install the suite with uv
uv tool install mac-hardware-toys

# show FFT + more info about current motion
accelerometer | visualizer

# pulses your keyboard lights to the beat
microphone | heartbeat | keyboard-brightness

# or get/set raw values directly, and more...
keyboard-brightness --help
```

Use `--help` on any command to see its sensor, signal, or hardware controls.

>  - 💡 Flash your ⌨️ keyboard lights + play a sound when a background processes completes
>  - 🎵 Pulse your fans in sync with some musc playing ambiently 🎵 music bpm
>  - ❤️ Pulse your screen brightness in sync with your heart, detecting your pulse from wrists resting on laptop (via accelerometer)
>  - 🔬 Get/Set/Stream accelerometer+gyroscope+microphone/etc. data as simple float32 samples or `--json`, or...
  
By default when used in pipes, commands represent signals as an audible 🎼 ***mono audio*** tone, expressed as a byte stream.

> 🎤 read realtime sensor feeds represented as sine waves  
> 🎛️ mix/filter/transform those sine waves to shape them  
> 🔊 emit piped realtime signal to speakers/*any* other hw output  

---

> [!TIP]
> Some *truly wild things* are possible now that you can pipe together *anything* on your Mac...  
> **🎷 Share your craziest combos!**

---

![Flashing keyboard gif](https://i.imgur.com/AS6tTre.gif)
![Flashing display gif](https://i.imgur.com/cRFsoDM.gif)

<img width="1004" height="665" alt="Screenshot 2026-02-20 at 11 19 36 PM" src="https://github.com/user-attachments/assets/c30f02b1-2695-4e5f-9724-e01986ba799d" />

---

### Examples

```
# flash your screen according to your microphone input
microphone | screen-brightness

# play a sine wave tone based on your screen lid-angle
lid-angle | speaker
```

```bash
# play the trackpad or print each touch’s ID, coordinates, frequency, and volume
trackpad-xy --low-hz 110 --high-hz 880 | speaker
trackpad-xy --json

# snap each trackpad tone to the C major pentatonic scale
trackpad-xy | autotune --scale pentatonic --root C | speaker

# play along with a metronome (bash or zsh)
mix <(trackpad-xy) <(metronome 120) | speaker

# flash the keyboard according to your heartbeat (keep your wrists on palm rests)
accelerometer | metronome | keyboard-brightness

# blink the Caps Lock LED on each beat, or pulse it directly
metronome 120 | capslock-light
capslock-light --pulse 3 --on-time=0.2 --off-time=0.2

# see more detail about any given signal by piping it into visualizer
microphone | visualizer
sine 1000 | visualizer
gyroscope | tee >(speaker) | visualizer
```

---

## Tools

For sensors with multiple dimensions, choose what drives each tone with `--pitch` and `--volume`. For example, `trackpad-xy --pitch=y --volume=x | speaker` swaps the touch axes. Each command lists its choices in `--help`.

### `accelerometer`

- Purpose: read Apple SPU accelerometer and emit mono signal.
- Use `--axis x|y|z|mag` for a measured waveform up to 800 Hz. Use `--pitch` and `--volume` for a tone, for example `accelerometer --pitch=x --volume=mag | speaker`.
- Notes: requires root; when run from a terminal it auto-prompts via `sudo`.

### `ambient-light`

- Map illuminance to a tone, or use `--color-aware` for chromaticity as pitch and illuminance as volume. Choose individual measurements with `--pitch` and `--volume`.
- The default tone rises from 500 Hz to 5000 Hz over 0–20,000 lux on a logarithmic scale.
- Args: `--rate`, `--low-hz`, `--high-hz`, `--low-volume`, `--high-volume`, `--json`.

### `lid-angle`

- Purpose: read lid angle sensor and emit tone mapped from lid closed to open.
- Default mapping: `500 Hz -> 5000 Hz` and low volume -> high volume as angle goes `--angle-min -> --angle-max`.
- Args: `--rate`, `--low-hz`, `--high-hz`, `--low-volume`, `--high-volume`, `--angle-min`, `--angle-max`, `--json`.
- Notes: requires root; when run from a terminal it auto-prompts via `sudo`.

### `gyroscope`

- Purpose: read fused orientation (accel+gyro, Mahony AHRS) and emit tone mapped from the selected orientation axis.
- Default mapping: `500 Hz -> 5000 Hz` and low volume -> high volume as selected axis angle maps to `0..360`.
- Args: `--rate`, `--low-hz`, `--high-hz`, `--low-volume`, `--high-volume`, `--json`, `--pitch roll|pitch|yaw`, `--volume roll|pitch|yaw`, `--decimate`.
- Notes: requires root; when run from a terminal it auto-prompts via `sudo`.
  - `roll`/`pitch` are absolute to gravity; `yaw` is relative and can drift without magnetometer.

### `airpods-accelerometer`

Turn head acceleration into a tone with motion-capable AirPods.

```bash
airpods-accelerometer --pitch y | visualizer
```

### `airpods-gyroscope`

Turn head rotation speed into a tone with motion-capable AirPods.

```bash
airpods-gyroscope --pitch z | speaker
```

### `camera-motion`

Turn movement between camera frames into a tone.

```bash
camera-motion | screen-color
```

### `latency-bandwidth`

Hear network latency as pitch and interface traffic as volume. Faster replies raise the pitch; more traffic raises the volume.

```bash
latency-bandwidth | visualizer
```

### `lid-magnetic-flux`

Read the raw magnetic flux value from the lid sensor.

```bash
lid-magnetic-flux --json
```

### `magnetometer`

Read a three-axis HID magnetic field sensor.

```bash
magnetometer --json
```

### `power-sensor`

Turn system or GPU power consumption into a tone.

```bash
power-sensor --source gpu | visualizer
```

### `sine`

Generate a mono sine wave at the given frequency.

```bash
sine 440 | speaker
```

### `temp-sensor`

Turn a temperature reading into a tone. List available sensors with `--list`.

```bash
temp-sensor | visualizer
```

### `trackpad-force`

Play a tone with Force Touch pressure.

```bash
trackpad-force | speaker
```

### `trackpad-xy`

Play one tone per touch. X controls pitch and Y controls volume.

```bash
trackpad-xy --low-hz 110 --high-hz 880 | speaker
```

### `wifi-signal`

Turn Wi-Fi signal strength and noise into a tone. Select either metric for pitch or volume with `--pitch` and `--volume`.

```bash
wifi-signal --pitch rssi --volume noise | speaker
```

### `microphone`

- Purpose: capture mono mic signal and emit stream.
- Args: `--rate <hz>`, `--block-size <frames>`.

### `metronome [bpm]`

- Purpose: emit metronome pulses; with piped stdin it auto-detects/follows BPM.
- Args: optional `bpm`, `--rate` (fixed mode), `--pulse-ms`, `--tone-hz`, `--level`, `--accent-every`, `--accent-gain`, `--block-size`, `--count`, `--min-bpm`, `--max-bpm`, `--detect-low-hz`, `--detect-high-hz`, `--self-echo-ms`, `--follow`, `--debug`, `--raw-output`.

---

### `autotune`

- Purpose: tune pitches in a mono stream to the nearest notes in a scale (C major by default).
- Args: `--scale`, `--root`, `--strength` (0–1), `--reference-hz`, `--window-seconds`, `--raw-input --rate`, `--raw-output`.

### `mix`

- Purpose: average mono streams from files, pipes, or stdin, resampling to the highest input sample rate.
- Args: one or more input paths (use `-` once for stdin), `--raw-input --rate`, `--raw-output`.

### `bandpass <low_hz> <high_hz>`

- Purpose: realtime cascaded high/low-pass filter.
- Args: positional cutoffs or `--low/--high`, `--chunk-bytes`, `--raw-input --rate`.

### `frequency-shift <factor>`

- Purpose: best-effort realtime frequency scaling, takes a scalar multiplier like 0.1~1000.
- Args: `factor`, `--chunk-bytes`, `--raw-input --rate`.

### `volume-shift <gain>`

- Purpose: scalar amplitude gain.
- Args: `gain`, `--chunk-bytes`, `--raw-input --rate`.

### `heartbeat`

- Purpose: emit BPM/confidence JSON lines from incoming signal (typically bandpassed). When piped onward, it passes the signal through on stdout and writes JSON to stderr. Perfect for detecting your actual heartbeat from the subtle pulsing of your wrists resting on the palmrests. Also works great for detecting BPM from music.
- Args: `--interval`, `--window-seconds`, `--emit-final`, `--chunk-bytes`, `--raw-input --rate`.

---

### `magsafe-led`

Blink the MagSafe connector LED from a mono signal.

```bash
metronome 120 | magsafe-led
```

### `screen-color`

Show pitch as hue and signal level as brightness in a window.

```bash
microphone | screen-color
```

### `speaker`

- Purpose: play incoming stream on default output device.
- Args: `--device-rate`, `--block-size`.

### `trackpad-vibration`

- Purpose: drive the Force Touch trackpad haptic motor from incoming pitch and signal strength, or vibrate a fixed number of times.
- Args: `--pulse`, `--on-time`, `--off-time`, `--frequency`, `--level`, `--gain`, `--send-hz`, `--raw-input --rate`.
- Notes:
  - `--pulse=<N>` ignores stdin and vibrates N times; `--on-time` and `--off-time` are seconds (both default to `0.2`).
  - With piped input, RMS signal strength controls vibration intensity at `--send-hz` (default `50`, range `10..200`). `--gain` scales the input before clipping to `0..1`; `--level` sets maximum strength (`0..1`, default `1`). Silence produces no vibration.
  - The motor follows the strongest input pitch, clamped to 100–4000 Hz. Standalone pulses use `--frequency` (default 200 Hz).
  - Uses the same private `MultitouchSupport` actuator APIs as [nospeaker](https://github.com/os6/nospeaker). Requires macOS and a Force Touch MacBook trackpad or Magic Trackpad 2 or newer; prefers the built-in trackpad. No extra binary or root access is required by the command.

### `capslock-light`

- Purpose: control the built-in Caps Lock LED. Set it on or off, blink it a fixed number of times, or light it when a piped signal crosses a threshold.
- Args: `--set 0|1`, `--pulse <count>`, `--on-time`, `--off-time`, `--threshold`, `--gain`, `--send-hz`, `--raw-input --rate`.

### `visualizer`

- Purpose: terminal waveform + level monitor.
- Args: `--fps`, `--window-seconds`, `--chunk-bytes`, `--raw-input --rate`.

### `keyboard-brightness`

- Purpose: beat-follow keyboard backlight control.
- Args: `--send-hz`, `--fade-ms`, `--gain`, `--attack-ms`, `--release-ms`, `--baseline-ms`, `--decay-per-s`, `--debug`, `--as-root`, `--pulse`, `--on-time`, `--off-time`, `--set`.
- Notes:
  - `--set=<0..100>` without `--pulse` sets brightness and exits immediately (ignores stdin).
  - `--pulse=<N>` ignores stdin and pulses N times; `--set` controls pulse max brightness.

### `screen-brightness`

- Purpose: beat-follow display brightness control.
- Args: `--send-hz`, `--min-level`, `--max-level`, `--gain`, `--attack-ms`, `--release-ms`, `--baseline-ms`, `--decay-per-s`, `--debug`, `--no-restore`, `--pulse`, `--on-time`, `--off-time`, `--set`.
- Notes:
  - `--set=<0..100>` without `--pulse` sets display brightness and exits immediately (ignores stdin).
  - `--pulse=<N>` ignores stdin and pulses N times; `--set` controls pulse max brightness.

### `fan-speed`

- Purpose: signal-follow fan RPM control (both fans in sync by default; beat-alternating optional).
- Args: `--send-hz`, `--min-rpm`, `--max-rpm`, `--min-frac`, `--max-frac`, `--pulse-depth`, `--couple`, `--alternate`, `--input-map`, `--beat-threshold`, `--beat-hold-ms`, `--gain`, `--attack-ms`, `--release-ms`, `--baseline-ms`, `--decay-per-s`, `--debug`, `--no-restore`.

---

## Example Usage

Heartbeat from accelerometer:

```bash
accelerometer | bandpass 0.8 3 | heartbeat
```

Ambient light as signal source:

```bash
ambient-light | visualizer
```

Lid angle as JSONL:

```bash
lid-angle --json
```

Gyroscope fused orientation as JSONL:

```bash
gyroscope --pitch roll --volume yaw --json
```

Music-reactive keyboard + speakers:

```bash
microphone --rate 44100 \
  | tee >(keyboard-brightness --send-hz 30 --fade-ms 20) \
  | volume-shift 0.8 \
  | speaker
```

Metronome to speakers:

```bash
metronome 120 | speaker
```

Auto-follow metronome from mic input, emits a metronome tone in sync with the beat of whatever audio is playing:

```bash
microphone | metronome | speaker
```

Auto-follow metronome from accelerometer, driving keyboard pulses:

```bash
accelerometer | metronome | keyboard-brightness
```

Metronome driving keyboard pulses:

```bash
metronome 120 | keyboard-brightness
```

Heartbeat telemetry while still driving keyboard brightness:

```bash
accelerometer | heartbeat | keyboard-brightness
```

Set keyboard backlight to 100% and exit:

```bash
keyboard-brightness --set=100
```

Pulse keyboard 5 times (1.2s on / 5.5s off) at 100%:

```bash
keyboard-brightness --pulse=5 --on-time=1.2 --off-time=5.5 --set=100
```

Vibrate the trackpad 15 times (0.2s on / 0.2s off):

```bash
trackpad-vibration --pulse 15 --on-time=0.2 --off-time=0.2
```

Drive trackpad vibration from sensors or metronome pulses:

```bash
microphone | trackpad-vibration --gain 4 --level 0.5
accelerometer | metronome | trackpad-vibration
trackpad-xy --low-hz 110 --high-hz 880 | trackpad-vibration
```

Set screen brightness to 40% and exit:

```bash
screen-brightness --set=40
```

Pulse screen brightness 3 times:

```bash
screen-brightness --pulse=3 --on-time=1.2 --off-time=5.5 --set=100
```

Metronome driving fan pulses:

```bash
metronome 120 | fan-speed --send-hz 4 --alternate --input-map beat --min-frac 0.30 --max-frac 0.70
```

Slow sine fan sweep (sync L/R):

```bash
sine 0.1 | fan-speed
```

One source, multiple sinks:

```bash
accelerometer \
  | bandpass 0.8 3 \
  | tee >(keyboard-brightness) \
  | frequency-shift 1000 \
  | volume-shift 0.8 \
  | tee >(speaker) \
  | visualizer
```

---

## Notes

- `accelerometer` requires root (AppleSPU HID access) and will auto-reexec through `sudo` by default.
- `lid-angle` and `gyroscope` do the same for AppleSPU HID access.
- Set `MSIG_AUTO_SUDO=0` to disable auto-reexec and only print rerun guidance on stderr.
- `microphone`/`speaker` depend on `sounddevice` + PortAudio runtime.
- `trackpad-vibration` uses private MultitouchSupport APIs via Python `ctypes`; the upstream API implementation is credited in `lib/NOSPEAKER_LICENSE`.
- Keyboard/display brightness tools need supported hardware/permissions.
- `keyboard-brightness` uses the bundled Apple Silicon KBPulse binary at `lib/KBPulse` (arm64).
- `fan-speed` uses AppleSMC private IOKit APIs on Apple Silicon; writing fan targets typically requires `sudo`.
- `frequency-shift` is intentionally lightweight and artifact-prone at extreme factors.

### Development Setup

```python
git clone https://github.com/pirate/mac-hardware-toys
cd mac-hardware-toys

uv sync
source .venv/bin/activate
```

## Stdio Audio Format

The default stream format is MSIG1:

- header: `MSIG1 <sample_rate_hz>\n`
- payload: little-endian `float32` mono samples

Sources write MSIG1 by default. Use `--raw-output` to omit the header. Consumers accept MSIG1 by default or `--raw-input --rate <hz>` for headerless samples. Filters accept both options independently. Sample rates may be fractional. Choose frequencies below half the sample rate.

```bash
sine 2 --rate 200 --raw-output | bandpass 0.8 3 --raw-input --rate 200 | heartbeat --json
metronome 120 --raw-output | capslock-light --raw-input --rate 44100
```

The three sensor tone sources scale their frequency range together when the upper tone reaches half the requested sample rate. `speaker --device-rate` sets the separate playback rate. `heartbeat --json` writes estimates to stdout even when redirected.

---

## Why?

It's fun. Here are some ideas to get started:

- make your keyboard lights flash for security alerts using [Security Growler](https://github.com/pirate/security-growler)
- make your keyboard flash right before your display is about to sleep
- make your keyboard flash on incoming email
- make your keyboard flash to the beat of music
- make your keyboard flash when your boss's iPhone comes within bluetooth range

---

## Related Projects

- https://github.com/os6/nospeaker trackpad haptic motor API and waveform definitions
- https://pirate.github.io/soundview/ (https://github.com/pirate/soundview)
- https://github.com/olvvier/apple-silicon-accelerometer IOReg accelerometer reading code
- https://github.com/EthanRDoesMC/KBPulse/ keyboard brightness code for M1, M2, M3, etc. macs
- https://github.com/vlasvlasvlas/spank
- https://github.com/maxmouchet/LightKit
- https://github.com/tcr/macbook-brightness
- http://stackoverflow.com/questions/3239749/programmatically-change-mac-display-brightness
- https://web.archive.org/web/20110828210316/http://mattdanger.net:80/2008/12/adjust-mac-os-x-display-brightness-from-the-terminal/
- http://osxbook.com/book/bonus/chapter10/light/
- https://github.com/samnung/maclight/blob/master/lights_handle.cpp
- http://www.keindesign.de/stefan/Web/Sites/iWeb/Site/iSpazz.html the OG
- https://github.com/bhoeting/DiscoKeyboard
