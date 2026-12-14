"""Read a six-line white monospace tab with a moving red bar on a dark background.

The cursor is timed in the video domain. Character shapes are independent of
the notes, positions, tempo and number of screens in the input.
"""
import json
import re
import subprocess
import sys
from pathlib import Path

import numpy as np
from imageio_ffmpeg import get_ffmpeg_exe
from backend.server import MAX_SECONDS

WIDTH, HEIGHT, FPS = 960, 228, 15
TUNING = (64, 59, 55, 50, 45, 40)
FORMATS = "mov,mp4,m4a,3gp,3g2,mj2,matroska,webm,wav,mp3,flac,ogg,aac,aiff,avi,asf,mpeg,mpegts"

# One 15-bit mask per scanline, 26 scanlines per glyph. The model stores
# only the alphabet, not any tab lines. Aligned to the middle of the dashes.
GLYPHS = {
    '*': [0, 0, 384, 384, 6536, 7608, 2032, 960, 2032, 7608, 6536, 384, 384, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
    '/': [0, 0, 24, 56, 48, 48, 112, 96, 224, 192, 448, 384, 384, 896, 768, 1792, 1536, 1536, 3072, 3072, 7168, 6144, 14336, 12288, 0, 0],
    '0': [0, 0, 0, 384, 2032, 4088, 7224, 6172, 14364, 14396, 12414, 12526, 13262, 14222, 15886, 15372, 14348, 14364, 7224, 8056, 4080, 960, 0, 0, 0, 0],
    '1': [0, 0, 0, 0, 960, 4032, 8128, 6592, 448, 448, 448, 448, 448, 448, 448, 448, 448, 448, 448, 8188, 8188, 0, 0, 0, 0, 0],
    '2': [0, 0, 0, 896, 4080, 8184, 6200, 56, 56, 56, 56, 48, 112, 224, 448, 896, 1792, 3584, 7168, 16380, 16380, 0, 0, 0, 0, 0],
    '3': [0, 0, 0, 4080, 8184, 14364, 12300, 12, 12, 28, 248, 2032, 2040, 28, 12, 12, 12, 28, 12344, 16368, 8160, 0, 0, 0, 0, 0],
    '4': [0, 0, 0, 112, 240, 496, 496, 944, 1840, 1584, 3632, 3120, 6192, 14384, 12336, 32766, 32766, 120, 48, 48, 48, 0, 0, 0, 0, 0],
    '5': [0, 0, 0, 0, 8184, 8176, 7168, 7168, 7168, 7168, 7168, 8176, 4088, 60, 28, 28, 28, 28, 56, 7664, 8160, 3840, 0, 0, 0, 0],
    '6': [0, 0, 0, 248, 1016, 1920, 3584, 7168, 6144, 14336, 15328, 16376, 15420, 14364, 14348, 14348, 14348, 6172, 7224, 4088, 2016, 0, 0, 0, 0, 0],
    '7': [0, 0, 0, 8188, 16380, 8188, 28, 24, 56, 48, 112, 96, 224, 192, 448, 384, 896, 768, 1792, 1792, 3584, 0, 0, 0, 0, 0],
    '8': [0, 0, 0, 992, 4088, 7228, 6172, 6172, 7196, 7736, 4080, 2016, 2032, 3704, 7196, 14364, 14348, 14348, 7196, 8184, 2032, 0, 0, 0, 0, 0],
    '9': [0, 0, 0, 960, 4080, 7224, 6168, 14364, 14364, 14348, 14348, 7196, 8188, 4092, 12, 28, 24, 56, 240, 8160, 8064, 0, 0, 0, 0, 0],
    '\\': [0, 0, 6144, 7168, 3072, 3584, 1536, 1536, 1792, 768, 896, 384, 448, 192, 192, 224, 96, 112, 48, 48, 24, 24, 28, 12, 0, 0],
    'b': [0, 0, 6144, 6144, 6144, 6144, 6144, 6384, 7160, 7992, 7708, 7180, 6156, 6156, 6156, 6156, 6156, 6172, 6200, 8176, 4064, 0, 0, 0, 0, 0],
    'h': [0, 0, 14336, 14336, 14336, 14336, 14336, 14560, 15344, 16248, 15416, 14360, 14360, 14360, 14360, 14360, 14360, 14360, 14360, 14360, 14360, 0, 0, 0, 0, 0],
    'p': [0, 0, 0, 0, 0, 0, 0, 0, 7160, 8184, 7708, 7180, 6156, 6156, 6156, 6156, 6156, 6172, 6200, 7928, 8160, 7552, 6144, 6144, 6144, 6144],
    'x': [0, 0, 0, 0, 0, 0, 0, 0, 14364, 7224, 3640, 3696, 2016, 960, 960, 960, 2016, 3696, 3128, 7228, 14364, 0, 0, 0, 0, 0],
}
ALPHABET = np.array(list(GLYPHS))
MASKS = ((np.asarray(list(GLYPHS.values()))[:, :, None] >> np.arange(14, -1, -1)) & 1).astype(np.float32)
# One-pixel antialiasing and placement differences are common after resizing.
TEMPLATES = np.stack([np.roll(MASKS, (dy, dx), (1, 2)) for dy in (-1, 0, 1) for dx in (-1, 0, 1)]).reshape(-1, 390)
TEMPLATES /= np.linalg.norm(TEMPLATES, axis=1, keepdims=True)


def _runs(mask):
    return np.flatnonzero(np.diff(np.r_[False, mask, False])).reshape(-1, 2)


def _cursor(v, threshold=142):
    # The Cr plane is subsampled 2:1 on both axes. Match a red vertical stripe
    # rather than individual red pixels on the musician or on a title card.
    stripe = (v[8:-6:6] > threshold).mean(0) > .72
    runs = _runs(stripe)
    runs = runs[(np.diff(runs).ravel() >= 6) & (np.diff(runs).ravel() <= 28)]
    return float(runs.sum()) if len(runs) == 1 else None


def _grid(y):
    white = y > 115
    density = white.mean(1)
    runs = _runs(density > .26)
    peaks = sorted(runs, key=lambda row: density[slice(*row)].max(), reverse=True)[:6]
    if len(peaks) < 6:
        return None
    rows = np.sort(np.mean(peaks, axis=1) - .5)
    dy = np.diff(rows)
    if dy.min() < 24 or dy.max() > 40 or np.ptp(dy) > 2:
        return None
    # Fit the character grid to runs shared by at least four of the strings.
    # Missing dashes at chords and the nut at the left should not change pitch.
    profile = white[np.rint(rows).astype(int)].sum(0) >= 4
    runs = _runs(profile)
    widths = np.diff(runs).ravel()
    centers = runs[(widths >= 5) & (widths <= 12)].mean(1) - .5
    if len(centers) < 16:
        return None
    spectrum = np.abs(np.fft.rfft(profile, 8192))
    period = 8192 / (410 + np.argmax(spectrum[410:730]))
    phase = np.angle(np.exp(2j * np.pi * centers / period).sum()) * period / (2 * np.pi)
    slots = np.rint((centers - phase) / period)
    fit = np.abs(centers - phase - period * slots) <= 1.5
    if fit.mean() < .7:
        return None
    pitch, origin = np.polyfit(slots[fit], centers[fit], 1)
    # Locate the vertical bar after the string labels.
    columns = white[int(rows[0]):int(rows[-1]), :90].mean(0)
    if columns.max() < .55:
        return None
    nut = np.argmax(columns)
    start = origin + (np.rint((nut - origin) / pitch) + 1) * pitch
    return rows, np.arange(start, y.shape[1] - .48 * pitch, pitch)


def _decode(y):
    grid = _grid(y)
    if grid is None:
        return None
    rows, xs = grid
    scale_y, scale_x = np.mean(np.diff(rows)) / 32.5, np.mean(np.diff(xs)) / 15.225
    yy = np.rint(rows[:, None] + np.arange(-13, 13) * scale_y).astype(int).clip(0, y.shape[0] - 1)
    xx = np.rint(xs[:, None] + np.arange(-7, 8) * scale_x).astype(int).clip(0, y.shape[1] - 1)
    cells = y[yy[:, None, :, None], xx[None, :, None, :]]
    # Ignore the dash itself, whose entire ink lies on the string.
    mask = ((cells[:, :, :10] > 110).sum((2, 3)) + (cells[:, :, 16:] > 110).sum((2, 3))) >= 10
    glyphs = np.clip((cells[mask].astype(np.float32) - 48) / 170, 0, 1).reshape(-1, 390)
    if not len(glyphs):
        return None
    glyphs /= np.maximum(.01, np.linalg.norm(glyphs, axis=1, keepdims=True))
    similarity = (glyphs @ TEMPLATES.T).reshape(len(glyphs), 9, len(GLYPHS)).max(1)
    valid = similarity.max(1) >= .64
    if valid.mean() < .85:
        return None
    chars = np.full(mask.shape, '-')
    letters = ALPHABET[similarity.argmax(1)]
    # 'b' and 'h' differ mainly in whether the bottom of the letter closes.
    closed = cells[mask][:, 18:22, 6:9].max((1, 2)) > 120
    letters[(letters == 'h') & closed] = 'b'
    chars[mask] = np.where(valid, letters, '-')
    return [''.join(row) for row in chars], xs


def _screens(path):
    # Crop before scaling, keep only Y and Cr from YUV420, and stream rather
    # than retaining decoded video. FPS samples correspond to frame centres.
    command = [
        get_ffmpeg_exe(), '-nostdin', '-v', 'error', '-protocol_whitelist', 'file',
        '-format_whitelist', FORMATS, '-t', str(MAX_SECONDS), '-i', str(Path(path).resolve()),
        '-map', '0:v:0', '-an', '-t', str(MAX_SECONDS),
        '-vf', f'fps={FPS},crop=iw:ih*0.42:0:ih*0.58,scale={WIDTH}:{HEIGHT}',
        '-pix_fmt', 'yuv420p', '-f', 'rawvideo', 'pipe:1',
    ]
    n = WIDTH * HEIGHT
    with subprocess.Popen(command, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL) as proc:
        points = []
        sample = None
        index = 0
        try:
            while data := proc.stdout.read(n * 3 // 2):
                frame = np.frombuffer(data, np.uint8)
                v = frame[-n // 4:].reshape(HEIGHT // 2, WIDTH // 2)
                cursor = _cursor(v)
                time = (index + .5) / FPS
                # Follow an existing cursor even as a video fades to black.
                if cursor is None and sample and time - points[-1][0] < .15:
                    faded = _cursor(v, threshold=132)
                    if faded is not None and abs(faded - points[-1][1]) < 30:
                        cursor = faded
                index += 1
                if cursor is None:
                    continue
                if points and (cursor < points[-1][1] - 35 or time - points[-1][0] > .45):
                    if sample and len(points) >= 5:
                        yield (*sample, np.asarray(points))
                    points = []
                    sample = None
                points.append((time, cursor))
                # Wait until any transition between screens has finished.
                if sample is None and (len(points) == 4 or len(points) % 8 == 0):
                    sample = _decode(frame[:n].reshape(HEIGHT, WIDTH))
            if sample and len(points) >= 5:
                yield (*sample, np.asarray(points))
            if proc.wait() != 0:
                raise ValueError('Impossible de lire la vidéo.')
        finally:
            if proc.poll() is None:
                proc.kill()


TECHNIQUES = {'/': 'slide', '\\': 'slide', 'p': 'pull', 'h': 'hammer', 'b': 'bend'}


def _notes(lines, xs, points):
    # Invert the measured trajectory. Keep the first crossing of a held note,
    # even when the bar is stationary for several seconds.
    times = points[:, 0]
    positions = np.maximum.accumulate(points[:, 1])
    pitch = np.mean(np.diff(xs))
    chords = {}
    for string, line in enumerate(lines):
        for match in re.finditer(r'\d+|x', line):
            i, j = match.span()
            text = match[0]
            muted = text == 'x'
            fret = 0 if muted else int(text)
            if fret > 24:
                continue
            midi = TUNING[string] + fret
            note = dict(string=string, fret=fret, midi=midi, velocity=1.0)
            if muted:
                note.update(label='x', muted=True)
            else:
                before = line[i - 1] if i and (i < 2 or not line[i - 2].isdigit()) else ''
                after = line[j:j + 1]
                prefix = before if before in TECHNIQUES else ''
                suffix = after if after in TECHNIQUES or after == '*' else ''
                if prefix or suffix:
                    note['label'] = prefix + text + suffix
                technique = TECHNIQUES.get(suffix) or TECHNIQUES.get(prefix)
                if technique:
                    note['technique'] = technique
                    target = re.match(r'\d+', line[j + 1:]) if suffix else None
                    if target and int(target[0]) <= 24:
                        end_fret = int(target[0])
                        # A repeated fret after 'b' describes a release.
                        # It gives no information about the peak bend pitch.
                        if technique != 'bend' or end_fret > fret:
                            note['targetMidi'] = TUNING[string] + end_fret
            chords.setdefault(i, []).append((note, j))

    result = []
    for i, events in sorted(chords.items()):
        x = (xs[i] + xs[max(end for _, end in events) - 1]) / 2
        # A clip can begin or end in the middle of a screen. Do not assign
        # all skipped notes to the first or last frame of the clip.
        if x < positions[0] - 1.25 * pitch or x > positions[-1] + .75 * pitch:
            continue
        if x < positions[0] + .4 * pitch:
            start = times[0]
        else:
            # A held last note can sit one or two pixels to either side
            # of its digit. Stop at the start of the hold, not at screen end.
            start = float(np.interp(min(x, positions[-1] - 2), positions, times))
        if result:
            for prev in result[-1]:
                prev['duration'] = round(max(.045, start - prev['time']), 3)
        chord = []
        for note, _ in events:
            note.update(time=round(float(start), 3),
                        duration=round(float(max(.045, times[-1] + .5 / FPS - start)), 3))
            chord.append(note)
        result.append(chord)
    return [note for chord in result for note in chord]


def read_tab(path: str) -> list[dict]:
    """Recover timed notes from supported overlays on a standard-tuned guitar."""
    return [note for screen in _screens(path) for note in _notes(*screen)]


if __name__ == '__main__':
    json.dump(read_tab(sys.argv[1]), sys.stdout)
