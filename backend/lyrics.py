"""Word timings from the isolated vocal stem. Keep original media timestamps."""

import hashlib
import json
import re
import shutil
import subprocess
import sys
import tempfile
import urllib.request
from pathlib import Path

import numpy as np
from imageio_ffmpeg import get_ffmpeg_exe

MODEL = Path(__file__).resolve().parents[1] / ".models" / "whisper-small"
REVISION = "536b0662742c02347bc0e980a01041f333bce120"
BASE = f"https://huggingface.co/Systran/faster-whisper-small/resolve/{REVISION}/"
FILES = {
    "config.json": "b55496ac7940a7ae47d2c01eab40edfd8701feec1229d9cce3b40014383fb828",
    "vocabulary.txt": "34ce3fe1c5041027b3f8d42912270993f986dbc4bb34cf27f951e34a1e453913",
    "tokenizer.json": "fb7b63191e9bb045082c79fd742a3106a12c99513ab30df4a0d47fa6cb6fd0ab",
    "model.bin": "3e305921506d8872816023e4c273e75d2419fb89b24da97b4fe7bce14170d671",
}
RATE = 16000
FPS = 20
HOP = RATE // FPS


class ModelUnavailable(Exception):
    pass


def ensure_model():
    def verified(path, digest):
        if not path.is_file():
            return False
        with path.open('rb') as stream:
            return hashlib.file_digest(stream, "sha256").hexdigest() == digest

    try:
        MODEL.mkdir(parents=True, exist_ok=True)
        for name, digest in FILES.items():
            dest = MODEL / name
            if verified(dest, digest):
                continue
            with tempfile.TemporaryDirectory(dir=MODEL) as tmp:
                source = Path(tmp) / name
                with urllib.request.urlopen(BASE + name, timeout=90) as response, source.open("wb") as target:
                    shutil.copyfileobj(response, target, 1024**2)
                if not verified(source, digest):
                    raise ModelUnavailable()
                source.replace(dest)
    except OSError as exc:
        raise ModelUnavailable() from exc


def vocal_windows(audio):
    """Skip bleed and long instrumental passages before language detection."""
    frames = audio[:len(audio) // HOP * HOP].reshape(-1, HOP)
    power = np.mean(frames ** 2, axis=1)
    loud = np.percentile(power, 99.5) if len(power) else 0
    active = power > max(10 ** -4.8, loud / 250)
    windows = []
    if loud < 10 ** -4.4:
        return active, windows
    indices = np.flatnonzero(active)
    for group in np.split(indices, np.flatnonzero(np.diff(indices) > 3 * FPS) + 1):
        if len(group) < FPS * .7 or power[group].max() < loud / 20:
            continue
        start = max(0, int(group[0]) - FPS // 2)
        end = min(len(power), int(group[-1]) + 1 + FPS // 2)
        # Whisper works in 30 s windows. Split at the quietest breath in
        # the latter half, never concatenate disjoint stretches of singing.
        while end - start > 28 * FPS:
            lo, hi = start + 15 * FPS, start + 26 * FPS
            smooth = np.convolve(power[lo:hi], np.ones(8), 'valid')
            # Prefer a balanced split when several rests are equally quiet.
            target = min(start + 23 * FPS, (start + end) / 2)
            distance = (np.arange(len(smooth)) + lo + 4 - target) / (6 * FPS)
            cut = lo + int((smooth + loud * .0005 * distance ** 2).argmin()) + 4
            windows.append((start, cut))
            start = cut
        windows.append((start, end))
    return active, windows


def timed_lines(segments, origin, limit, active):
    """Group words into short, readable lines without bridging rests."""
    lines = []
    pending = []

    def flush():
        if pending:
            lines.append(dict(start=pending[0]['start'], end=pending[-1]['end'],
                              text=' '.join(w['text'] for w in pending), words=pending.copy()))
            pending.clear()

    previous = origin
    for segment in segments:
        if (segment.avg_logprob < -1.3 or segment.compression_ratio > 2.5
                or segment.no_speech_prob > .75 and segment.avg_logprob < -1.0):
            continue
        for word in segment.words or ():
            text = re.sub(r'\[[^]]*\]|[♪♫]', '', word.word).strip()
            if not any(c.isalnum() for c in text):
                continue
            start = max(previous, round(origin + word.start, 3))
            end = min(limit, round(origin + word.end, 3))
            if end <= start:
                continue
            # Alignment may include the whole preceding break in a word.
            # Bound the display to the voiced frames, with a consonant margin.
            first = int(start * FPS)
            hits = np.flatnonzero(active[first:int(np.ceil(end * FPS))])
            if not len(hits):
                continue
            start = max(start, (first + int(hits[0]) - 2) / FPS)
            end = min(end, (first + int(hits[-1]) + 3) / FPS)
            if pending and (start - previous > .65 or end - pending[0]['start'] > 5.5
                            or len(pending) >= 10 or sum(len(w['text']) + 1 for w in pending) + len(text) > 60):
                flush()
            pending.append(dict(start=start, end=end, text=text))
            previous = end
            if text.endswith(('.', '?', '!')) or (len(pending) >= 5 and text.endswith(',')):
                flush()
        flush()
    return lines


def transcribe(path: Path):
    # The input is the server's own MP3 output, never a URL or a playlist.
    audio = np.frombuffer(subprocess.check_output([
        get_ffmpeg_exe(), '-nostdin', '-v', 'error', '-protocol_whitelist', 'file',
        '-f', 'mp3', '-i', str(path.resolve()), '-ac', '1', '-ar', str(RATE), '-f', 'f32le', 'pipe:1',
    ]), '<f4')
    active, windows = vocal_windows(audio)
    if not windows:
        return dict(language='', lines=[])

    ensure_model()
    from faster_whisper import WhisperModel
    model = WhisperModel(str(MODEL), device='cpu', compute_type='int8', cpu_threads=6, local_files_only=True)
    # Detect the language on a dense sung passage, not a spoken intro.
    language = None
    lines = []
    for lo, hi in sorted(windows, key=lambda span: -active[span[0]:span[1]].sum()):
        segments, info = model.transcribe(
            audio[lo * HOP:hi * HOP], language=language, word_timestamps=True,
            temperature=0, beam_size=4, condition_on_previous_text=False,
        )
        language = info.language
        lines.extend(timed_lines(segments, lo / FPS, hi / FPS, active))
    lines.sort(key=lambda line: line['start'])
    return dict(language=language, lines=lines)


if __name__ == '__main__':
    try:
        json.dump(transcribe(Path(sys.argv[1])), sys.stdout, allow_nan=False)
    except ModelUnavailable:
        sys.exit(3)
