"""Monophonic pitch and attack tracking for the isolated bass stem."""

import numpy as np

RATE = 4000
HOP = 40
DT = HOP / RATE
LOW, HIGH = 28, 67  # E1 through G4, 24 frets on a four-string bass.


def _features(samples):
    # Even the open E needs four cycles for a reliable period. A shorter
    # window at the same timestamps locates individual plucks.
    size = 400
    frames = np.lib.stride_tricks.sliding_window_view(
        np.pad(samples, size // 2), size)[::HOP]
    frames = frames[:(len(samples) + HOP - 1) // HOP]
    tracks = np.empty((len(frames), 3), dtype=np.float32)
    window = np.hanning(160).astype(np.float32)
    for offset in range(0, len(frames), 512):
        x = frames[offset:offset + 512]
        level = np.sqrt(np.mean((x[:, 120:280] * window) ** 2, axis=1))
        x = x - x.mean(axis=1, keepdims=True)
        # Normalized autocorrelation over the actual overlap at each lag.
        # Search beyond both playable limits to reject out-of-range notes
        # rather than aliasing a high harmonic or a low D to another octave.
        power = np.abs(np.fft.rfft(x, n=1024)) ** 2
        correlation = np.fft.irfft(power)[:, :150]
        energy = np.pad(np.cumsum(x * x, axis=1), ((0, 0), (1, 0)))
        overlap = energy[:, -1:] - energy[:, :150] + energy[:, :-151:-1]
        score = 2 * correlation / np.maximum(overlap, 1e-8)
        left, peaks, right = score[:, 2:-2], score[:, 3:-1], score[:, 4:]
        maxima = (peaks > left) & (peaks >= right)
        # Compare interpolated peak heights as well as positions. Otherwise
        # a non-integer period can lose to an octave with a rounder lag.
        shift = .5 * (right - left) / np.maximum(2 * peaks - left - right, 1e-8)
        heights = np.where(maxima, peaks + .25 * shift * (right - left), 0)
        best = heights.max(axis=1)
        # Prefer the shortest near-optimal period. The full period wins
        # over a louder second harmonic when odd harmonics are present.
        index = np.argmax(heights >= .977 * best[:, None], axis=1)
        row = np.arange(len(x))
        # Harmonic bleed entirely above the bass range can also repeat at
        # an integer multiple of its own period. Require some low energy.
        bass_energy = power[:, :110].sum(axis=1)
        top = np.where(bass_energy >= .005 * power.sum(axis=1), heights[row, index], 0)
        period = 3 + index + np.clip(shift[row, index], -.5, .5)
        midi = 69 + 12 * np.log2(RATE / (440 * period))
        tracks[offset:offset + len(x)] = np.column_stack((midi, top, level))
    return tracks.T


def _attacks(level, floor):
    # Energy rising over 30 ms distinguishes another pluck of the same
    # string from a small fluctuation during a sustain.
    before = np.pad(level, (3, 0))[:-3]
    rise = (level - before) / (level + floor)
    window = np.lib.stride_tricks.sliding_window_view(np.pad(rise, 6), 13)
    hits = np.flatnonzero((window.argmax(axis=1) == 6) & (rise >= .30) & (level >= floor * 2))
    return np.maximum(0, hits - 1)


def analyze(samples):
    """Return mutually exclusive notes and the measured contour in tenths of a semitone."""
    pitch, clarity, level = _features(samples)
    floor = max(.0004, np.percentile(level, 90) * .06)
    valid = (clarity >= .68) & (level >= floor) & (pitch >= LOW - .5) & (pitch < HIGH + .5)
    pitch[~valid] = 0
    pitch = np.median(np.lib.stride_tricks.sliding_window_view(np.pad(pitch, 2), 5), axis=1)
    attacks = _attacks(level, floor)
    keys = np.rint(pitch).astype(int)
    bounds = np.r_[0, np.flatnonzero(np.diff(keys)) + 1, len(keys)]
    spans = []
    for start, end in zip(bounds, bounds[1:]):
        key = int(keys[start])
        if not key or end - start < 3:
            continue
        # The period estimate lags a new attack when two notes share a
        # frame. Refine the timing on the short energy window if possible.
        index = np.searchsorted(attacks, start + 2) - 1
        pluck = index >= 0 and attacks[index] >= start - 5
        if pluck:
            start = max(attacks[index], spans[-1][1] if spans else 0)
        if end - start < 6:
            continue
        # A partial frame can favor the octave at the attack or release.
        # Ignore only a brief octave fragment without a fresh pluck.
        if spans and abs(key - spans[-1][2]) == 12 and start - spans[-1][1] <= 2 and not pluck:
            previous = spans[-1][1] - spans[-1][0]
            if end - start <= 8 and previous >= 12:
                pitch[start:end] = 0
                continue
            if previous <= 8 and end - start >= 12:
                pitch[spans[-1][0]:start] = 0
                start = spans.pop()[0]
        if spans and key == spans[-1][2] and start - spans[-1][1] <= 5 and not pluck:
            spans[-1][1] = end
        else:
            spans.append([start, end, key])

    notes = []
    for start, end, key in spans:
        lo, hi = np.searchsorted(attacks, (start + 9, end - 5))
        edges = [start, *attacks[lo:hi], end]
        for a, b in zip(edges, edges[1:]):
            time = round(float(a * DT), 3)
            stop = min(round(len(samples) / RATE, 3), round(float(b * DT), 3))
            notes.append({"time": time, "duration": round(stop - time, 3), "midi": key,
                          "velocity": round(float(np.clip(clarity[a:b].mean(), .01, 1)), 3)})
    return {"notes": notes, "pitch": {"step": DT, "values": np.rint(pitch * 10).astype(int).tolist()}}
