"""Exercise the API offline, without downloading videos or a separation model."""

import asyncio
import base64
import io
import json
import subprocess
import tempfile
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

    async def stream(self, method, path, **kwargs):
        # FileResponse uses a thread pool. Keep the ASGI loop ticking even
        # in offline sandboxes where the thread wake-up socket is disabled.
        async with asyncio.timeout(10):
            request = asyncio.create_task(self.client.request(method, path, **kwargs))
            while not request.done():
                await asyncio.sleep(.01)
            return await request

    async def test_real_audio_upload(self):
        files = {"file": ("Répétition.wav", phrase(), "audio/wav")}
        job = await self.poll(await self.client.post("/api/upload", files=files))
        self.assertEqual(job["status"], "done", job["error"])
        result = job["result"]
        self.assertEqual(result["title"], "Répétition")
        self.assertAlmostEqual(result["duration"], 3, places=2)
        self.assertTrue({57, 61, 64}.issubset({n["midi"] for n in result["notes"]}))
        self.assertGreater(max(result["waveform"]), .9)

    async def test_initial_pass_accepts_audio_outside_guitar_range(self):
        response = {"notes": [], "duration": 3, "waveform": [.25], "bpm": 120}
        run = server.run

        async def offline(*args, **kwargs):
            if "backend.transcribe" in args:
                return json.dumps(response).encode()
            return await run(*args, **kwargs)

        with patch.object(server, "run", offline):
            job = await self.poll(await self.client.post("/api/upload", files={"file": ("basse.wav", phrase())}))
        self.assertEqual(job["status"], "done")
        self.assertEqual(job["result"]["notes"], [])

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

    async def test_download_requires_completed_youtube_job(self):
        self.assertEqual((await self.client.post("/api/jobs/unknown/download")).status_code, 404)
        for video_id, status, code in [(None, "done", 404), ("abcdefghijk", "error", 409),
                                       ("abcdefghijk", "queued", 409)]:
            job = server.Job(video_id, status=status)
            server.jobs[job.id] = job
            response = await self.client.post(f"/api/jobs/{job.id}/download")
            self.assertEqual(response.status_code, code)

    async def test_download_chooses_smaller_video_and_muxes_mp4(self):
        # YouTube may serve an MPEG-TS stream even for an MP4 format.
        video = subprocess.check_output([
            server.get_ffmpeg_exe(), "-nostdin", "-v", "error", "-f", "lavfi", "-i", "color=s=128x72",
            "-t", "3", "-c:v", "libx264", "-f", "mpegts", "-",
        ])
        workdirs = []
        run = server.run

        async def offline(*args, **kwargs):
            if "yt_dlp" in args:
                workdirs.append(Path(args[args.index("-o") + 1]).parent)
                metadata = workdirs[-1] / "info.json"
                metadata.write_text(json.dumps({
                    "id": "abcdefghijk", "title": "Solo", "duration": 3,
                    "formats": [
                        {"ext": "wav", "vcodec": "none", "acodec": "pcm_s16le", "protocol": "data",
                         "url": "data:audio/wav;base64," + base64.b64encode(phrase()).decode()},
                        {"ext": "mp4", "vcodec": "avc1", "acodec": "none", "protocol": "data",
                         "height": 720, "url": "data:video/mp2t;base64," + base64.b64encode(video).decode()},
                        {"ext": "mp4", "vcodec": "avc1", "acodec": "none", "protocol": "data",
                         "height": 1080, "filesize": server.MAX_BYTES, "url": "data:video/mp4,too-big"},
                    ],
                }))
                args = (*args[:-1], "--load-info-json", str(metadata))
            return await run(*args, **kwargs)

        job = server.Job("abcdefghijk", status="done", result={"duration": 3})
        server.jobs[job.id] = job
        with patch.object(server, "run", offline):
            response = await self.stream("POST", f"/api/jobs/{job.id}/download")
        self.assertEqual(response.status_code, 200, response.content[:200])
        self.assertEqual(response.headers["content-type"], "video/mp4")
        self.assertIn("Riffline-abcdefghijk.mp4", response.headers["content-disposition"])
        self.assertEqual(response.content[4:8], b"ftyp")
        self.assertIn(b"avc1", response.content)
        self.assertIn(b"mp4a", response.content)
        self.assertEqual(len(workdirs), 2)
        self.assertFalse(workdirs[0].exists())

    async def test_download_limits_and_cleanup_on_error(self):
        job = server.Job("abcdefghijk", status="done", result={"duration": 901})
        server.jobs[job.id] = job
        url = f"/api/jobs/{job.id}/download"
        with patch.object(server, "youtube") as downloader:
            self.assertEqual((await self.client.post(url)).json()["detail"], server.duration_error(901))
            downloader.assert_not_awaited()
        job.result["duration"] = 3
        files = []

        async def failure(video_id, source, **kwargs):
            files.append(source)
            source.write_bytes(b"partial")
            if kwargs.get("video"):
                raise server.MediaError(server.TOO_LARGE)

        with patch.object(server, "youtube", failure):
            result = await self.client.post(url)
        self.assertEqual(result.status_code, 413)
        self.assertEqual(result.json()["detail"], server.TOO_LARGE)
        self.assertFalse(files[0].parent.exists())
        self.assertEqual(job.status, "done")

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
                    "id": "abcdefghijk", "title": "Reprise — Étude", "duration": 757, "live_status": "not_live",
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

    async def test_youtube_metadata_distinguishes_filter_reasons(self):
        run = server.run
        folder = Path(self.enterContext(tempfile.TemporaryDirectory()))
        metadata = folder / "info.json"

        async def offline(*args, **kwargs):
            return await run(*args[:-1], "--load-info-json", str(metadata), **kwargs)

        with patch.object(server, "run", offline):
            for fields, reason in [
                ({"duration": 973, "live_status": "not_live"}, "16 min 13 s"),
                ({"live_status": "is_live"}, server.LIVE_ERROR),
                ({"live_status": "is_upcoming"}, server.UPCOMING_ERROR),
                ({"live_status": "not_live"}, server.UNKNOWN_DURATION),
            ]:
                metadata.write_text(json.dumps({
                    "id": "abcdefghijk", "title": "Accords", "ext": "wav", "vcodec": "none",
                    "acodec": "pcm_s16le", "protocol": "data", "url": "data:audio/wav,abc", **fields,
                }))
                with self.subTest(fields=fields), self.assertRaises(server.MediaError) as error:
                    await server.youtube("abcdefghijk", folder / "song")
                self.assertIn(reason, str(error.exception))
                self.assertFalse((folder / "song").exists())

        for output, reason in [
            (b'', server.YOUTUBE_ERROR),
            (b'meta:{"duration":757}\nformat:{"title":"Test","filesize":250000000}', server.TOO_LARGE),
            (b'meta:{"duration":757}\nformat:{"title":"Test"}', server.YOUTUBE_ERROR),
        ]:
            with patch.object(server, "run", return_value=output), self.assertRaises(server.MediaError) as error:
                await server.youtube("abcdefghijk", folder / "song")
            self.assertEqual(str(error.exception), reason)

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
            if "backend.position_scan" in args:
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

    def stub_separator(self, *, incomplete=False, waiting=None, silent=False, invalid_wave=False):
        run = server.run
        workdirs = []

        async def offline(*args, **kwargs):
            if "backend.separate" not in args:
                return await run(*args, **kwargs)
            self.assertEqual(kwargs["timeout"], 1800)
            source, wav, folder = map(Path, args[-3:])
            workdirs.append(folder)
            self.assertEqual(source.read_bytes(), phrase())
            samples = phrase(22050)
            wav.write_bytes(samples[:44] + bytes(len(samples) - 44) if silent else samples)
            waveforms = {key: [0.2] * 512 for key in server.INSTRUMENTS}
            if invalid_wave:
                waveforms["bass"][0] = 2
            (folder / "waveforms.json").write_text(json.dumps(waveforms))
            for instrument in server.INSTRUMENTS:
                (folder / f"{instrument}.mp3").write_bytes(instrument.encode())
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
        workdirs = self.stub_separator()
        response = await self.client.post("/api/upload?isolate=true", files={"file": ("x.wav", phrase())})
        job = await self.poll(response)
        self.assertEqual(job["status"], "done", job["error"])
        self.assertNotIn("progress", job)
        self.assertEqual(set(job["result"]), {"title", "duration", "notes", "bpm", "waveform", "pitch", "stems"})
        self.assertTrue(any(job["result"]["pitch"]["values"]))
        self.assertEqual(set(job["result"]["stems"]), {"drums", "bass", "vocals", "piano", "other", "guitar"})
        self.assertEqual(job["result"]["stems"]["guitar"], [0.2] * 512)
        self.assertFalse(workdirs[0].exists())
        job_id = response.json()["id"]
        retained = Path(server.jobs[job_id].stems.name)
        self.assertEqual({p.name for p in retained.iterdir()}, {f"{name}.mp3" for name in server.STEMS})
        url = "/api/jobs/" + job_id
        self.assertEqual((await self.client.get(url + "/private.mp3")).status_code, 404)
        partial = await self.stream("GET", url + "/guitar.mp3", headers={"Range": "bytes=3-5"})
        self.assertEqual(partial.status_code, 206)
        self.assertEqual(partial.headers["content-range"], "bytes 3-5/10")
        self.assertEqual(partial.headers["content-type"], "audio/mpeg")
        self.assertEqual(partial.content, b"345")
        for name in ("backing", "bass", "drums", "other", "vocals", "piano"):
            self.assertEqual((await self.stream("GET", f"{url}/{name}.mp3")).content, name.encode())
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

    async def test_stems_do_not_require_guitar_notes(self):
        self.stub_separator(silent=True)
        response = await self.client.post("/api/upload?isolate=true", files={"file": ("x.wav", phrase())})
        job = await self.poll(response)
        self.assertEqual(job["status"], "done", job["error"])
        self.assertEqual(job["result"]["notes"], [])
        self.assertEqual(len(job["result"]["stems"]), 6)

    async def test_reject_invalid_waveform(self):
        workdirs = self.stub_separator(invalid_wave=True)
        response = await self.client.post("/api/upload?isolate=true", files={"file": ("x.wav", phrase())})
        job = await self.poll(response)
        self.assertEqual(job["error"], server.SEPARATION_ERROR)
        self.assertFalse(workdirs[0].exists())

    async def test_progress_is_optional_validated_and_removed_on_cancel(self):
        waiting = asyncio.Event()
        workdirs = self.stub_separator(waiting=waiting)
        response = await self.client.post("/api/upload?isolate=true", files={"file": ("x.wav", phrase())})
        await asyncio.wait_for(waiting.wait(), 1)
        url = "/api/jobs/" + response.json()["id"]
        path = workdirs[0] / server.PROGRESS_FILE
        initial = (await self.client.get(url)).json()
        self.assertEqual(initial, {"status": "separating", "result": None, "error": None})
        for data in [b"{", b"[]" + b" " * 256, b'{"processed":NaN,"total":3}',
                     b'{"processed":4,"total":3}', b'{"processed":0,"total":0}',
                     b'{"processed":1,"total":3,"encoded":2}', b'{"processed":3,"total":3,"encoded":8}']:
            path.write_bytes(data)
            self.assertEqual((await self.client.get(url)).json(), initial)
        for progress in [{"processed": 0, "total": 3}, {"processed": 1.25, "total": 3},
                         {"processed": 3, "total": 3, "encoded": 0}, {"processed": 3, "total": 3, "encoded": 7}]:
            path.write_text(json.dumps({**progress, "internal": "private"}))
            self.assertEqual((await self.client.get(url)).json(), {**initial, "progress": progress})
        self.assertEqual((await self.client.delete(url)).status_code, 204)
        self.assertFalse(path.exists())

    async def test_cancel_separation(self):
        waiting = asyncio.Event()
        workdirs = self.stub_separator(waiting=waiting)
        response = await self.client.post("/api/upload?isolate=true", files={"file": ("x.wav", phrase())})
        await asyncio.wait_for(waiting.wait(), 1)
        url = "/api/jobs/" + response.json()["id"]
        self.assertEqual((await self.client.get(url)).json()["status"], "separating")
        self.assertEqual((await self.client.get(url + "/guitar.mp3")).status_code, 404)
        # A long-running separation must not block a subsequent ordinary track.
        quick = await self.client.post("/api/upload", files={"file": ("y.wav", phrase())})
        self.assertEqual((await asyncio.wait_for(self.poll(quick), 5))["status"], "done")
        self.assertEqual((await self.client.get(url)).json()["status"], "separating")
        self.assertEqual((await self.client.delete(url)).status_code, 204)
        self.assertFalse(workdirs[0].exists())

    def vocal_job(self):
        stems = tempfile.TemporaryDirectory()
        (Path(stems.name) / "vocals.mp3").write_bytes(b"isolated")
        job = server.Job(None, isolate=True, status="done", stems=stems,
                         result={"title": "Essai", "duration": 3, "notes": []})
        server.jobs[job.id] = job
        server.keep_alive(job)
        return job, "/api/jobs/" + job.id + "/lyrics"

    async def test_lyrics_only_accept_a_completed_separation_and_empty_json(self):
        with patch.object(server, "run") as worker:
            path = "/api/jobs/unknown/lyrics"
            self.assertEqual((await self.client.post(path, json={})).status_code, 404)
            for isolate, status in [(False, "done"), (True, "separating"), (True, "error"), (True, "done")]:
                job = server.Job(None, isolate=isolate, status=status)
                server.jobs[job.id] = job
                path = "/api/jobs/" + job.id + "/lyrics"
                self.assertEqual((await self.client.post(path, json={})).status_code, 409)
            job, path = self.vocal_job()
            self.assertEqual((await self.client.get(path)).status_code, 404)
            self.assertEqual((await self.client.post(path, json={"source": "other.mp3"})).status_code, 422)
            self.assertEqual((await self.client.post(path, json={}, headers={"Sec-Fetch-Site": "cross-site"})).status_code, 403)
            self.assertEqual((await self.client.post(path, json={"x": "a" * 4096})).status_code, 413)
            (Path(job.stems.name) / "vocals.mp3").unlink()
            self.assertEqual((await self.client.post(path, json={})).status_code, 409)
            worker.assert_not_awaited()

    async def test_lyrics_on_demand_deduplicated_cached_and_separate_from_tab(self):
        job, path = self.vocal_job()
        tab = (await self.client.get("/api/jobs/" + job.id)).json()
        output = {"language": "fr", "lines": [
            {"start": .7, "end": 1.2, "text": "Test", "words": [{"start": .7, "end": 1.2, "text": "Test"}]},
            {"start": 2, "end": 2.8, "text": "Encore"},
        ]}
        start, resume = asyncio.Event(), asyncio.Event()

        async def offline(*args, **kwargs):
            self.assertEqual(args, (server.sys.executable, "-m", "backend.lyrics", str(Path(job.stems.name) / "vocals.mp3")))
            self.assertGreater(kwargs["timeout"], 0)
            start.set()
            await resume.wait()
            return json.dumps(output).encode()

        with patch.object(server, "run", side_effect=offline) as worker:
            posted = await self.client.post(path, json={})
            self.assertEqual(posted.status_code, 202)
            self.assertEqual(posted.json(), {"status": "queued"})
            await asyncio.wait_for(start.wait(), 1)
            self.assertEqual((await self.client.get(path)).json(), {"status": "transcribing"})
            self.assertEqual((await self.client.post(path, json={})).json(), {"status": "transcribing"})
            resume.set()
            await asyncio.wait_for(job.task, 1)
            reply = await self.client.get(path)
            self.assertEqual(reply.headers["cache-control"], "private, no-store")
            self.assertEqual(reply.json(), {"status": "done", "result": output})
            self.assertEqual((await self.client.post(path, json={})).json(), reply.json())
            self.assertEqual((await self.client.get("/api/jobs/" + job.id)).json(), tab)
            worker.assert_awaited_once()

    async def test_lyrics_errors_are_retryable_and_instrumentals_are_cached(self):
        job, path = self.vocal_job()
        for error, message in [(server.MediaError(server.LYRICS_DOWNLOAD_ERROR), "télécharger"),
                               (TimeoutError(), "temps"), (b"{}", "modèle vocal"),
                               (b'{"language":"fr","lines":[{"start":2,"end":1,"text":"x"}]}', "modèle vocal")]:
            with self.subTest(error=error), patch.object(server, "run", side_effect=[error]) as worker:
                await self.client.post(path, json={})
                await asyncio.wait_for(job.task, 1)
                reply = (await self.client.get(path)).json()
                self.assertEqual(worker.await_args.kwargs["exit_errors"][3], server.LYRICS_DOWNLOAD_ERROR)
                self.assertEqual(reply["status"], "error")
                self.assertIn(message, reply["error"])
                self.assertEqual(job.status, "done")
                self.assertIsNone(job.error)
        silence = {"language": "", "lines": []}
        with patch.object(server, "run", return_value=json.dumps(silence).encode()) as worker:
            await self.client.post(path, json={})
            await asyncio.wait_for(job.task, 1)
            self.assertEqual((await self.client.post(path, json={})).json(), {"status": "done", "result": silence})
            worker.assert_awaited_once()

    async def test_lyrics_queue_and_cancellation_on_expiry_and_delete(self):
        first, source = self.vocal_job()
        second, queued = self.vocal_job()
        started = [asyncio.Event(), asyncio.Event()]
        stopped = [asyncio.Event(), asyncio.Event()]

        async def offline(*args, **kwargs):
            index = int(Path(args[-1]).parent.name == Path(second.stems.name).name)
            started[index].set()
            try:
                await asyncio.sleep(30)
            finally:
                stopped[index].set()

        with patch.object(server, "run", side_effect=offline):
            await self.client.post(source, json={})
            await asyncio.wait_for(started[0].wait(), 1)
            await self.client.post(queued, json={})
            self.assertEqual((await self.client.get(queued)).json(), {"status": "queued"})
            self.assertFalse(started[1].is_set())
            self.assertEqual((await self.client.delete("/api/jobs/" + first.id)).status_code, 204)
            self.assertTrue(stopped[0].is_set())
            await asyncio.wait_for(started[1].wait(), 1)
            with patch.object(server, "IDLE_SECONDS", .02):
                await self.client.get(queued)
            await asyncio.wait_for(stopped[1].wait(), 1)
            for job, path in [(first, source), (second, queued)]:
                self.assertEqual((await self.client.get(path)).status_code, 404)
                self.assertFalse(Path(job.stems.name).exists())
