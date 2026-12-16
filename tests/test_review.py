"""Passage preparation and optional OpenAI requests, entirely offline."""

import asyncio
import io
import json
import os
import tempfile
import unittest
import wave
import zipfile
from pathlib import Path
from unittest.mock import patch

import httpx

from backend import astra_key, review, server

ORIGIN = "http://127.0.0.1:5173"
CONFIRM = {"Origin": ORIGIN, "X-Riffline-Confirm": review.MODEL}
PASSAGE = {
    "measure": 2, "part": "lead", "seconds": 2, "tuning": [64, 59, 55, 50, 45, 40], "capo": 0,
    "notes": [{"time": 2.4, "duration": .5, "string": 2, "fret": 13, "midi": 72, "gesture": "none"}],
    "context": [], "chords": [{"time": 2, "name": "Cm"}], "images": False,
}


def suggestion(reference):
    return {"reference": reference, "summary": "Montée continue.", "changes": [
        {"note": 1, "string": 2, "fret": 13, "gesture": "bend", "semitones": 2, "reason": "Un ton."},
    ]}


class ReviewTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.enterContext(patch.dict(os.environ))
        os.environ.pop("OPENAI_API_KEY", None)
        self.enterContext(patch.object(astra_key, "key_path", return_value=Path(self.enterContext(tempfile.TemporaryDirectory())) / "openai.key"))
        self.ask = self.enterContext(patch.object(review, "ask_astra"))
        self.youtube = self.enterContext(patch.object(server, "youtube", side_effect=AssertionError("unexpected download")))
        await self.enterAsyncContext(server.app.router.lifespan_context(server.app))
        self.client = await self.enterAsyncContext(httpx.AsyncClient(
            transport=httpx.ASGITransport(app=server.app), base_url=ORIGIN,
        ))
        stems = tempfile.TemporaryDirectory()
        with wave.open(str(Path(stems.name) / "guitar.mp3"), "wb") as file:
            file.setparams((1, 2, 24000, 0, "NONE", "NONE"))
            file.writeframes(bytes(6 * 24000 * 2))
        self.job = server.Job(None, isolate=True, status="done", stems=stems, result={
            "title": "Nom privé", "duration": 6, "pitch": {"step": .01, "values": list(range(600))},
        })
        server.jobs[self.job.id] = self.job
        self.path = f"/api/jobs/{self.job.id}/review"

    async def prepare(self, video=None, **options):
        files = {"passage": (None, json.dumps({**PASSAGE, **options}))}
        if video:
            files["video"] = ("essai.mp4", video, "video/mp4")
        response = await self.client.post(self.path, files=files, headers={"Origin": ORIGIN})
        self.assertEqual(response.status_code, 200, response.text[:200])
        self.assertIn("no-store", response.headers["cache-control"])
        data = response.json()
        return f"{self.path}/{data['token']}", data

    async def test_local_preview_and_zip_include_only_the_selected_passage(self):
        path, data = await self.prepare()
        self.assertFalse(data["direct"])
        self.assertEqual(data["frames"], [])
        response = await self.client.get(path + ".zip")
        self.assertEqual(response.status_code, 200)
        self.assertIn("no-store", response.headers["cache-control"])
        with zipfile.ZipFile(io.BytesIO(response.content)) as archive:
            self.assertCountEqual(archive.namelist(), ["consignes.txt", "guitare.wav"])
            prompt = archive.read("consignes.txt").decode()
            self.assertNotIn("Nom privé", prompt)
            score = json.loads(prompt.splitlines()[-1])
            self.assertEqual(score["reference"], data["reference"])
            self.assertEqual((score["debutAudio"], score["finAudio"]), (1.35, 4.85))
            self.assertEqual(score["courbe"], list(range(135, 485)))
            sound = archive.read("guitare.wav")
            self.assertEqual(data["audio"], review.data_url("audio/wav", sound))
            with wave.open(io.BytesIO(sound), "rb") as wav:
                self.assertEqual(wav.getnframes(), 3.5 * wav.getframerate())
        await self.client.delete(f"/api/jobs/{self.job.id}")
        self.assertEqual((await self.client.get(path + ".zip")).status_code, 404)
        self.ask.assert_not_awaited()

    async def test_local_video_is_temporary_and_the_reference_tracks_the_score(self):
        _, plain = await self.prepare()
        video = b"example video" * 1000

        async def frames(path, start, end, times):
            self.assertEqual(path.read_bytes(), video)
            self.assertEqual((start, end, times), (1.35, 4.85, [2.4]))
            return [(2.41, b"jpeg")]

        with patch.object(server, "video_frames", side_effect=frames) as decode:
            path, data = await self.prepare(images=True, video=video)
            self.assertFalse(decode.await_args.args[0].exists())
        self.assertEqual(data["reference"], plain["reference"])
        self.assertEqual(data["frames"], [{"time": 2.41, "url": review.data_url("image/jpeg", b"jpeg")}])
        with zipfile.ZipFile(io.BytesIO((await self.client.get(path + ".zip")).content)) as archive:
            self.assertEqual(archive.read("image-1-2.410s.jpg"), b"jpeg")
        _, edited = await self.prepare(notes=[{**PASSAGE["notes"][0], "string": 1, "fret": 8}])
        self.assertNotEqual(edited["reference"], plain["reference"])
        self.ask.assert_not_awaited()

    async def test_youtube_frames_are_opt_in_and_audio_remains_available_if_they_fail(self):
        self.job.video_id = "abcdefghijk"
        self.youtube.side_effect = server.MediaError("unavailable")
        _, plain = await self.prepare()
        self.youtube.assert_not_awaited()
        _, fallback = await self.prepare(images=True)
        self.youtube.assert_awaited_once()
        self.assertEqual(self.youtube.await_args.args[0], self.job.video_id)
        self.assertTrue(self.youtube.await_args.kwargs["video"])
        self.assertEqual(fallback["frames"], [])
        self.assertEqual(fallback["audio"], plain["audio"])
        self.ask.assert_not_awaited()

    async def test_invalid_passages_rejected_before_extraction(self):
        with patch.object(server, "guitar_clip") as decode:
            for options in ({"measure": 4}, {"measure": 1}, {"part": "bass"}, {"notes": []},
                            {"images": "yes"}, {"path": "/tmp/file.mp3"}):
                with self.subTest(options=options):
                    files = {"passage": (None, json.dumps({**PASSAGE, **options}))}
                    self.assertEqual((await self.client.post(self.path, files=files)).status_code, 422)
            self.job.status = "separating"
            files = {"passage": (None, json.dumps(PASSAGE))}
            self.assertEqual((await self.client.post(self.path, files=files)).status_code, 409)
            decode.assert_not_awaited()
        self.ask.assert_not_awaited()

    async def test_direct_review_requires_key_local_origin_local_peer_and_consent(self):
        path, _ = await self.prepare()
        url = path + "/astra"
        response = await self.client.post(url, json={}, headers=CONFIRM)
        self.assertEqual(response.status_code, 503)
        os.environ["OPENAI_API_KEY"] = "test-key"
        for headers in ({"Origin": ORIGIN}, {"X-Riffline-Confirm": review.MODEL},
                        {**CONFIRM, "Origin": ORIGIN + "9"}, {**CONFIRM, "Origin": "http://example.org"},
                        {**CONFIRM, "Origin": "http://example.org", "Host": "example.org"}):
            with self.subTest(headers=headers):
                self.assertEqual((await self.client.post(url, headers=headers, json={})).status_code, 403)
        transport = httpx.ASGITransport(app=server.app, client=("192.0.2.15", 8000))
        async with httpx.AsyncClient(transport=transport, base_url=ORIGIN) as remote:
            files = {"passage": (None, json.dumps(PASSAGE))}
            preview = await remote.post(self.path, files=files, headers={"Origin": ORIGIN})
            self.assertEqual(preview.status_code, 200)
            self.assertFalse(preview.json()["direct"])
            response = await remote.post(url, headers={**CONFIRM, "X-Forwarded-For": "127.0.0.1"}, json={})
            self.assertEqual(response.status_code, 403)
        self.ask.assert_not_awaited()

    async def test_only_one_billable_request_per_preview(self):
        os.environ["OPENAI_API_KEY"] = "test-key"
        path, data = await self.prepare()
        self.assertTrue(data["direct"])
        self.assertNotIn("test-key", json.dumps(data))
        answer = suggestion(data["reference"])
        started, resume = asyncio.Event(), asyncio.Event()

        async def offline(preview, key):
            self.assertEqual(key, "test-key")
            self.assertEqual(preview.reference, data["reference"])
            started.set()
            await resume.wait()
            return review.Suggestion.model_validate(answer)

        self.ask.side_effect = offline
        url = path + "/astra"
        first = asyncio.create_task(self.client.post(url, headers=CONFIRM, json={}))
        await asyncio.wait_for(started.wait(), 1)
        try:
            second = await asyncio.wait_for(self.client.post(url, headers=CONFIRM, json={}), 1)
            self.assertEqual(second.status_code, 429)
        finally:
            resume.set()
        self.assertEqual((await first).json(), answer)
        repeated = await self.client.post(url, headers=CONFIRM, json={})
        self.assertEqual(repeated.json(), answer)
        new_path, reopened = await self.prepare()
        self.assertEqual(new_path, path)
        self.assertEqual(reopened["reply"], answer)
        self.ask.assert_awaited_once()


class ResponsesTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        self.preview = review.Review(2, "abc123", "instructions", b"sound", [(2.41, b"jpeg")])
        client = httpx.AsyncClient
        self.transport = httpx.MockTransport(self.handle)
        self.enterContext(patch.object(review.httpx, "AsyncClient",
                                       side_effect=lambda **opts: client(transport=self.transport, **opts)))

    def handle(self, request):
        self.request = request
        return self.response

    def completed(self, result):
        return httpx.Response(200, json={"status": "completed", "output": [
            {"type": "reasoning"}, {"type": "message", "content": [{"type": "output_text", "text": json.dumps(result)}]},
        ]})

    async def test_post_multimodal_payload_and_parse_structured_output(self):
        answer = suggestion(self.preview.reference)
        self.response = self.completed(answer)
        result = await review.ask_astra(self.preview, "test-key")
        self.assertEqual(result.model_dump(), answer)
        self.assertEqual(self.request.method, "POST")
        self.assertEqual(str(self.request.url), "https://api.openai.com/v1/responses")
        self.assertEqual(self.request.headers["Authorization"], "Bearer test-key")
        body = json.loads(self.request.content)
        self.assertFalse(body["store"])
        self.assertEqual(body["model"], review.MODEL)
        self.assertTrue(body["text"]["format"]["strict"])
        content = body["input"][0]["content"]
        self.assertEqual(content[0], {"type": "input_text", "text": "instructions"})
        self.assertEqual(content[1], {"type": "input_audio", "audio_url": review.data_url("audio/wav", b"sound")})
        self.assertIn("2.410", content[2]["text"])
        self.assertEqual(content[3], {"type": "input_image", "image_url": review.data_url("image/jpeg", b"jpeg")})

    async def test_reject_stale_malformed_or_failed_responses_without_exposing_provider_details(self):
        for response in (self.completed(suggestion("stale")), self.completed({"reference": "abc123"}),
                         httpx.Response(200, json={"status": "incomplete"}), httpx.Response(200, text="private"),
                         httpx.Response(401, text="private"), httpx.Response(429, text="private")):
            self.response = response
            with self.subTest(response=response), self.assertRaises(review.ReviewError) as error:
                await review.ask_astra(self.preview, "test-key")
            self.assertNotIn("private", str(error.exception))
            self.assertNotIn("test-key", str(error.exception))

    async def test_distinguish_temporary_rate_limit_from_credit_error(self):
        for code, text in [("credit_balance_exhausted", "épuisé"), ("rate_limit_exceeded", "17 s"),
                           ("project_spend_limit_exceeded", "projet"), ("insufficient_quota", "insuffisant")]:
            self.response = httpx.Response(429, headers={"Retry-After": "17"}, json={
                "error": {"code": code, "type": "insufficient_quota", "message": "private"}
            })
            with self.subTest(code=code), self.assertRaisesRegex(review.ReviewError, text) as error:
                await review.ask_astra(self.preview, "test-key")
            self.assertNotIn("private", str(error.exception))
