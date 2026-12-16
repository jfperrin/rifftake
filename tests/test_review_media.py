"""Check short review excerpts against locally generated audio and video."""

import io
import subprocess
import tempfile
import unittest
import wave
from pathlib import Path
from unittest.mock import patch

import cv2
import numpy as np
from imageio_ffmpeg import get_ffmpeg_exe

from backend import review_media


class ReviewMediaTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        self.directory = Path(self.enterContext(tempfile.TemporaryDirectory()))

    def test_short_bend_keeps_both_start_and_peak(self):
        offsets = review_media._offsets(218, 219, [218.384, 218.463, 218.613, 218.326])
        self.assertIn(.384, [round(t, 3) for t in offsets])
        self.assertIn(.463, [round(t, 3) for t in offsets])

    async def test_trimmed_mp3_starts_on_note_without_seek_silence(self):
        # Match the stereo MP3 produced by the separator. Leave a silent
        # first second so a decoder that ignores start cannot pass.
        path = self.directory / "guitar.mp3"
        subprocess.run([
            get_ffmpeg_exe(), "-nostdin", "-v", "error", "-f", "lavfi", "-i",
            "sine=frequency=440:sample_rate=44100:duration=2,adelay=1000", "-ac", "2",
            "-c:a", "libmp3lame", "-b:a", "192k", str(path),
        ], check=True)
        sound = await review_media.guitar_clip(path, 1.25, 2.125)
        with wave.open(io.BytesIO(sound), "rb") as wav:
            self.assertEqual((wav.getframerate(), wav.getnchannels(), wav.getsampwidth()), (24000, 1, 2))
            self.assertEqual(wav.getnframes(), 21000)
            samples = np.frombuffer(wav.readframes(wav.getnframes()), dtype="<i2")
        self.assertGreater(np.max(samples[:120]), 1000)
        self.assertEqual(np.argmax(abs(np.fft.rfft(samples))) / .875, 440)
        with self.assertRaises(RuntimeError):
            await review_media.guitar_clip(path, 10, 11)

    async def test_video_uses_actual_absolute_frame_times_in_selected_window(self):
        path = self.directory / "clip.media"
        # Each frame gets brighter by four levels. Its value identifies
        # its timestamp independently of the timestamps in the response.
        subprocess.run([
            get_ffmpeg_exe(), "-nostdin", "-v", "error", "-f", "lavfi", "-i",
            "nullsrc=s=32x18:r=20:d=2.5,geq=lum='16+4*N':cb=128:cr=128,scale=1024:576",
            "-c:v", "libx264", "-preset", "ultrafast", "-threads", "2", "-f", "mp4", str(path),
        ], check=True)
        frames = await review_media.video_frames(path, 1.01, 2.19, [1.764, 1.326, 1.327, .2, 2.3])
        times = [round(t, 3) for t, _ in frames]
        self.assertEqual(len(times), 6)
        self.assertEqual(times, sorted(set(times)))
        self.assertIn(1.35, times)
        self.assertIn(1.8, times)
        for t, jpeg in frames:
            self.assertTrue(1.01 <= t < 2.19)
            self.assertTrue(jpeg.startswith(b"\xff\xd8"))
            pixels = cv2.imdecode(np.frombuffer(jpeg, np.uint8), cv2.IMREAD_GRAYSCALE)
            self.assertEqual(pixels.shape, (540, 960))
            self.assertAlmostEqual(pixels.mean(), t * 20 * 4 * 255 / 219, delta=2)

    async def test_rejects_non_media_and_unsafe_inputs(self):
        path = self.directory / "playlist.m3u8"
        path.write_text("#EXTM3U\n#EXTINF:5\nother.mp4\n")
        with self.assertRaises(RuntimeError):
            await review_media.video_frames(path, 0, 3, [])
        with self.assertRaises(RuntimeError):
            await review_media.guitar_clip(path, 0, 3)
        linked = self.directory / "link.mp4"
        linked.symlink_to(path)
        with patch.object(review_media, "run") as run:
            with self.assertRaises(RuntimeError):
                await review_media.video_frames(linked, 0, 3, [])
            for start, end in [(-1, 1), (2, 2), (0, 31), (0, float("nan"))]:
                with self.assertRaises(RuntimeError):
                    await review_media.guitar_clip(path, start, end)
            run.assert_not_called()

    async def test_timeout_is_an_extraction_error(self):
        path = self.directory / "guitar.mp3"
        path.touch()
        with patch.object(review_media, "run", side_effect=TimeoutError):
            with self.assertRaises(RuntimeError):
                await review_media.guitar_clip(path, 1, 2)
