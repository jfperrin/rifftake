"""Short, time-aligned excerpts of local media for guitar review."""

import io
import wave
from pathlib import Path
from tempfile import TemporaryDirectory

from imageio_ffmpeg import get_ffmpeg_exe

from backend.media import LOCAL_INPUT, MediaError, run

RATE = 24000
FRAME_COUNT = 6
AUDIO_ERROR = "Impossible d’extraire ce passage de la piste guitare."
VIDEO_ERROR = "Impossible d’extraire les images de ce passage."


async def _decode(path: Path, start: float, end: float, failure: str, *args: str, preroll: float = 0) -> bytes:
    if not (0 <= start and 0 < end - start <= 30) or path.is_symlink() or not path.is_file():
        raise RuntimeError(failure)
    try:
        return await run(
            get_ffmpeg_exe(), "-nostdin", "-v", "error", *LOCAL_INPUT, "-threads", "2",
            "-ss", f"{start - preroll:.6f}", "-t", f"{end - start + preroll:.6f}",
            "-i", str(path.resolve()), "-map_metadata", "-1", *args,
            timeout=20, failure=failure,
        )
    except (MediaError, OSError, TimeoutError) as exc:
        raise RuntimeError(failure) from exc


async def guitar_clip(path: Path, start: float, end: float) -> bytes:
    """Return a playable mono WAV. Times are seconds in the original guitar stem."""
    # MP3 frames reference preceding data. Decode a short lead-in before
    # cutting at the requested sample so the first attack isn't muted.
    preroll = min(.5, start)
    pcm = await _decode(
        path, start, end, AUDIO_ERROR,
        "-ss", f"{preroll:.6f}", "-t", f"{end - start:.6f}", "-map", "0:a:0",
        "-ac", "1", "-ar", str(RATE), "-c:a", "pcm_s16le", "-f", "s16le", "pipe:1",
        preroll=preroll,
    )
    if not pcm:
        raise RuntimeError(AUDIO_ERROR)
    # A WAV written to a non-seekable pipe has a placeholder duration.
    buffer = io.BytesIO()
    with wave.open(buffer, "wb") as wav:
        wav.setparams((1, 2, RATE, 0, "NONE", "NONE"))
        wav.writeframes(pcm)
    return buffer.getvalue()


def _offsets(start: float, end: float, times: list[float]) -> list[float]:
    # Preserve the caller's priority for attacks, bend peaks and releases.
    # Complete sparse passages with views in the largest uncovered gaps.
    offsets = []
    for t in times:
        if start <= t < end and all(abs(t - start - other) >= .045 for other in offsets):
            offsets.append(t - start)
            if len(offsets) == FRAME_COUNT:
                break
    while len(offsets) < FRAME_COUNT:
        edges = [0, *sorted(offsets), end - start]
        left, right = max(zip(edges, edges[1:]), key=lambda pair: pair[1] - pair[0])
        offsets.append((left + right) / 2)
    return sorted(offsets)


async def video_frames(path: Path, start: float, end: float, times: list[float]) -> list[tuple[float, bytes]]:
    """Return up to six JPEGs with actual absolute timestamps in seconds."""
    # Seek once, then select the first frame at or after each target. Write
    # actual presentation times in milliseconds to keep VFR video aligned.
    select = "+".join(
        f"gte(t,{t:.6f})*(isnan(prev_selected_t)+lt(prev_selected_t,{t:.6f}))"
        for t in _offsets(start, end, times)
    )
    scale = "scale='min(iw,960)':'min(ih,960)':force_original_aspect_ratio=decrease"
    with TemporaryDirectory() as folder:
        await _decode(
            path, start, end, VIDEO_ERROR, "-map", "0:V:0", "-vf", f"select='{select}',{scale}",
            "-frames:v", str(FRAME_COUNT), "-c:v", "mjpeg", "-pix_fmt", "yuvj420p", "-q:v", "3",
            "-enc_time_base", "1:1000", "-fps_mode", "passthrough", "-frame_pts", "1",
            "-f", "image2", str(Path(folder) / "%d.jpg"),
        )
        frames = []
        for image in Path(folder).glob("*.jpg"):
            time = start + int(image.stem) / 1000
            if start <= time < end and image.stat().st_size:
                frames.append((time, image.read_bytes()))
        if not frames:
            raise RuntimeError(VIDEO_ERROR)
        return sorted(frames)
