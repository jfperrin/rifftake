"""Exercise the API offline, without downloading videos or a separation model."""

import asyncio
import base64
import io
import json
import subprocess
import unittest
import wave
from pathlib import Path
from unittest.mock import patch

import httpx
import numpy as np

from backend import server


def phrase(rate=32000):
    # A short plucked A major triad, one note at a time, at a non-model sample rate.
    t = np.arange(rate) / rate
    samples = np.concatenate([
        np.sin(2 * np.pi * f * t) * np.exp(-3 * t) for f in (220, 277.18, 329.63)
    ])
    out = io.BytesIO()
    with wave.open(out, "wb") as audio:
        audio.setparams((1, 2, rate, 0, "NONE", "NONE"))
        audio.writeframes((samples * 18000).astype("<i2").tobytes())
    return out.getvalue()


class ServerTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        await self.enterAsyncContext(server.app.router.lifespan_context(server.app))
        self.client = await self.enterAsyncContext(httpx.AsyncClient(
            transport=httpx.ASGITransport(app=server.app), base_url="http://testserver",
        ))

    async def poll(self, response):
        self.assertEqual(response.status_code, 202, response.text)
        async with asyncio.timeout(30):
            while True:
                job = (await self.client.get("/api/jobs/" + response.json()["id"])).json()
                if job["status"] in {"done", "error"}:
                    return job
                await asyncio.sleep(.05)

    async def test_real_audio_upload(self):
        files = {"file": ("Répétition.wav", phrase(), "audio/wav")}
        job = await self.poll(await self.client.post("/api/upload", files=files))
        self.assertEqual(job["status"], "done", job["error"])
        result = job["result"]
        self.assertEqual(result["title"], "Répétition")
        self.assertAlmostEqual(result["duration"], 3, places=2)
        self.assertTrue({57, 61, 64}.issubset({n["midi"] for n in result["notes"]}))
        self.assertGreater(max(result["waveform"]), .9)

    async def test_invalid_upload(self):
        response = await self.client.post("/api/upload", files={"file": ("x.mp3", b"not music")})
        job = await self.poll(response)
        self.assertEqual(job["status"], "error")
        self.assertIn("audio", job["error"])

    async def test_upload_limits(self):
        with patch.object(server, "MAX_BYTES", 16):
            response = await self.client.post("/api/upload", files={"file": ("x.wav", phrase())})
            self.assertEqual(response.status_code, 413)
        with patch.object(server, "MAX_SECONDS", 1):
            response = await self.client.post("/api/upload", files={"file": ("x.wav", phrase())})
            job = await self.poll(response)
            self.assertEqual(job["error"], server.TOO_LONG)

    async def test_youtube_id_only(self):
        for video_id in ["https://example.com", "../file", "abcde\nfghij", "abcdefghij!"]:
            result = await self.client.post("/api/jobs", json={"videoId": video_id})
            self.assertEqual(result.status_code, 422)
        self.assertFalse(server.jobs)

    async def test_youtube_cache_and_cleanup(self):
        paths = []
        run = server.run

        async def offline(*args, **kwargs):
            # Run the real CLI and filtering, replacing just the remote URL
            # with a local yt-dlp info document carrying a short WAV.
            if "yt_dlp" in args:
                self.assertEqual(args[-1], "https://www.youtube.com/watch?v=abcdefghijk")
                folder = Path(args[args.index("-o") + 1]).parent
                paths.append(folder)
                metadata = folder / "info.json"
                metadata.write_text(json.dumps({
                    "id": "abcdefghijk", "title": "Reprise — Étude", "duration": 3,
                    "ext": "wav", "vcodec": "none", "acodec": "pcm_s16le", "protocol": "data",
                    "url": "data:audio/wav;base64," + base64.b64encode(phrase()).decode(),
                }))
                args = (*args[:-1], "--load-info-json", str(metadata))
            return await run(*args, **kwargs)

        body = {"videoId": "abcdefghijk"}
        with patch.object(server, "run", offline):
            first = await self.client.post("/api/jobs", json=body)
            job = await self.poll(first)
            self.assertEqual(job["status"], "done", job["error"])
            self.assertEqual(job["result"]["title"], "Reprise — Étude")
            self.assertFalse(paths[0].exists())
            second = await self.client.post("/api/jobs", json=body)
            self.assertEqual(first.json(), second.json())
            self.assertEqual(len(paths), 1)

    async def test_cancel(self):
        started = asyncio.Event()
        stopped = asyncio.Event()

        async def download(video_id, source):
            started.set()
            try:
                await asyncio.sleep(30)
            finally:
                stopped.set()

        with patch.object(server, "youtube", download):
            response = await self.client.post("/api/jobs", json={"videoId": "abcdefghijk"})
            url = "/api/jobs/" + response.json()["id"]
            await asyncio.wait_for(started.wait(), 1)
            self.assertEqual((await self.client.get(url)).json()["status"], "extracting")
            self.assertEqual((await self.client.delete(url)).status_code, 204)
            self.assertTrue(stopped.is_set())
            self.assertEqual((await self.client.get(url)).status_code, 404)

    async def test_visual_and_separation_are_exclusive(self):
        body = {"videoId": "abcdefghijk", "visual": True, "isolate": True}
        response = await self.client.post("/api/jobs", json=body)
        self.assertEqual(response.status_code, 422)
        upload = await self.client.post("/api/upload?visual=true&isolate=true", files={"file": ("x", b"x")})
        self.assertEqual(upload.status_code, 422)
        self.assertFalse(server.jobs)

    async def test_visual_youtube_format_and_cache(self):
        run = server.run
        audio = phrase()
        notes = [{"time": .5, "duration": .25, "midi": 69, "velocity": .9,
                  "string": 0, "fret": 5, "technique": "bend", "annotation": "full"}]
        budgets = []
        video_inputs = []

        async def offline(*args, **kwargs):
            if "yt_dlp" in args:
                budgets.append(int(args[args.index("--max-filesize") + 1]))
                metadata = Path(args[args.index("-o") + 1]).parent / "info.json"
                metadata.write_text(json.dumps({
                    "id": "abcdefghijk", "title": "Solo", "duration": 3,
                    "formats": [
                        {"ext": "wav", "vcodec": "none", "acodec": "pcm_s16le", "protocol": "data",
                         "url": "data:audio/wav;base64," + base64.b64encode(audio).decode()},
                        *[{"ext": "mp4", "vcodec": "avc1", "acodec": "none", "protocol": "data",
                           "height": h, "url": f"data:video/mp4,{h}"} for h in (720, 1080, 2160)],
                    ],
                }))
                args = (*args[:-1], "--load-info-json", str(metadata))
            if "backend.visual_tab" in args:
                video_inputs.append(Path(args[-1]).read_bytes())
                return json.dumps(notes).encode()
            return await run(*args, **kwargs)

        self.enterContext(patch.object(server, "run", offline))
        body = {"videoId": "abcdefghijk", "visual": True}
        first = await self.client.post("/api/jobs", json=body)
        job = await self.poll(first)
        self.assertEqual(job["status"], "done", job["error"])
        self.assertEqual(video_inputs, [b"1080"])
        self.assertEqual(budgets, [server.MAX_BYTES, server.MAX_BYTES - len(audio)])
        self.assertEqual(job["result"]["notes"], notes)
        self.assertEqual((await self.client.post("/api/jobs", json=body)).json(), first.json())
        plain = await self.client.post("/api/jobs", json={"videoId": body["videoId"]})
        self.assertNotEqual(first.json(), plain.json())
        original = (await self.poll(plain))["result"]
        for field in ("title", "duration", "bpm", "waveform"):
            self.assertEqual(job["result"][field], original[field])

    async def test_visual_upload_missing_tab(self):
        video = subprocess.check_output([
            server.get_ffmpeg_exe(), "-nostdin", "-v", "error", "-f", "lavfi", "-i", "color=s=128x72",
            "-f", "lavfi", "-i", "sine=frequency=220", "-t", "1", "-f", "mpegts", "-",
        ])
        run = server.run
        started = asyncio.Event()
        resume = asyncio.Event()
        files_read = []

        async def offline(*args, **kwargs):
            if "backend.visual_tab" in args:
                files_read.append(Path(args[-1]))
                started.set()
                await resume.wait()
                return b"[]"
            return await run(*args, **kwargs)

        self.enterContext(patch.object(server, "run", offline))
        job = await self.client.post("/api/upload?visual=true", files={"file": ("solo.mp4", video)})
        await asyncio.wait_for(started.wait(), 5)
        status = (await self.client.get("/api/jobs/" + job.json()["id"])).json()
        self.assertEqual(status["status"], "reading")
        self.assertEqual(files_read[0].read_bytes(), video)
        resume.set()
        failure = await self.poll(job)
        self.assertEqual(failure["error"], server.NO_TAB)
        self.assertIsNone(failure["result"])
        self.assertFalse(files_read[0].exists())

    def stub_separator(self, *, incomplete=False, waiting=None):
        run = server.run
        workdirs = []

        async def offline(*args, **kwargs):
            if "backend.separate" not in args:
                return await run(*args, **kwargs)
            self.assertEqual(kwargs["timeout"], 1800)
            source, wav, folder = map(Path, args[-3:])
            workdirs.append(folder)
            self.assertEqual(source.read_bytes(), phrase())
            wav.write_bytes(phrase(22050))
            (folder / "guitar.mp3").write_bytes(b"0123456789")
            (folder / "private.mp3").write_bytes(b"do not serve")
            if not incomplete:
                (folder / "backing.mp3").write_bytes(b"backing")
            if waiting:
                waiting.set()
                await asyncio.sleep(30)

        self.enterContext(patch.object(server, "run", offline))
        return workdirs

    async def test_upload_stems_and_range(self):
        async def read_stream(path, **kwargs):
            # FileResponse uses a thread pool. Keep the ASGI loop ticking even
            # in offline sandboxes where the thread wake-up socket is disabled.
            async with asyncio.timeout(3):
                request = asyncio.create_task(self.client.get(path, **kwargs))
                while not request.done():
                    await asyncio.sleep(.01)
                return await request

        workdirs = self.stub_separator()
        response = await self.client.post("/api/upload?isolate=true", files={"file": ("x.wav", phrase())})
        job = await self.poll(response)
        self.assertEqual(job["status"], "done", job["error"])
        self.assertEqual(set(job["result"]), {"title", "duration", "notes", "bpm", "waveform"})
        self.assertFalse(workdirs[0].exists())
        job_id = response.json()["id"]
        retained = Path(server.jobs[job_id].stems.name)
        self.assertEqual({p.name for p in retained.iterdir()}, {"guitar.mp3", "backing.mp3"})
        url = "/api/jobs/" + job_id
        self.assertEqual((await self.client.get(url + "/private.mp3")).status_code, 404)
        partial = await read_stream(url + "/guitar.mp3", headers={"Range": "bytes=3-5"})
        self.assertEqual(partial.status_code, 206)
        self.assertEqual(partial.headers["content-range"], "bytes 3-5/10")
        self.assertEqual(partial.headers["content-type"], "audio/mpeg")
        self.assertEqual(partial.content, b"345")
        self.assertEqual((await read_stream(url + "/backing.mp3")).content, b"backing")
        self.assertEqual((await self.client.delete(url)).status_code, 204)
        self.assertFalse(retained.exists())
        self.assertEqual((await self.client.get(url + "/backing.mp3")).status_code, 404)

    async def test_separation_cache_and_inactivity(self):
        workdirs = self.stub_separator()

        async def download(video_id, source):
            source.write_bytes(phrase())
            return "Accords"

        self.enterContext(patch.object(server, "youtube", download))
        body = {"videoId": "abcdefghijk"}
        plain = await self.client.post("/api/jobs", json=body)
        separated = await self.client.post("/api/jobs", json={**body, "isolate": True})
        self.assertNotEqual(separated.json(), plain.json())
        job = await self.poll(separated)
        self.assertEqual(job["status"], "done", job["error"])
        self.assertEqual(len(workdirs), 1)
        job_id = separated.json()["id"]
        retained = Path(server.jobs[job_id].stems.name)
        again = await self.client.post("/api/jobs", json={**body, "isolate": True})
        self.assertEqual(again.json(), separated.json())
        original_expiry = server.jobs[job_id].expiry
        with patch.object(server, "IDLE_SECONDS", .05):
            await self.client.get("/api/jobs/" + job_id)
        self.assertTrue(original_expiry.cancelled())
        await asyncio.sleep(.10)
        self.assertFalse(retained.exists())
        self.assertNotIn(job_id, server.jobs)

    async def test_incomplete_stems_cleaned_on_failure(self):
        workdirs = self.stub_separator(incomplete=True)
        response = await self.client.post("/api/upload?isolate=true", files={"file": ("x.wav", phrase())})
        job = await self.poll(response)
        self.assertEqual(job["status"], "error")
        self.assertEqual(job["error"], server.SEPARATION_ERROR)
        self.assertFalse(workdirs[0].exists())
        self.assertIsNone(server.jobs[response.json()["id"]].stems)

    async def test_cancel_separation(self):
        waiting = asyncio.Event()
        workdirs = self.stub_separator(waiting=waiting)
        response = await self.client.post("/api/upload?isolate=true", files={"file": ("x.wav", phrase())})
        await asyncio.wait_for(waiting.wait(), 1)
        url = "/api/jobs/" + response.json()["id"]
        self.assertEqual((await self.client.get(url)).json()["status"], "separating")
        self.assertEqual((await self.client.get(url + "/guitar.mp3")).status_code, 404)
        self.assertEqual((await self.client.delete(url)).status_code, 204)
        self.assertFalse(workdirs[0].exists())
