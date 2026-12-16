"""Test the unpacked extension against a local RiffTake and a simulated YouTube tab.
Set CHROMIUM to the full Chromium binary, not chrome-headless-shell.
"""
import json
import os
import zipfile
from contextlib import contextmanager
from pathlib import Path
from tempfile import TemporaryDirectory
from time import monotonic
from urllib.parse import parse_qs, urlsplit

from playwright.sync_api import expect, sync_playwright

ROOT = Path(__file__).resolve().parents[1]
APP = os.getenv("RIFFTAKE_URL") or os.getenv("RIFFLINE_URL", "http://127.0.0.1:5173")
VIDEO = "6iJ-4WolLD0"
SCORE = json.loads((ROOT / "src/demo.json").read_text())
SCORE["notes"] = json.loads((ROOT / "src/demo-notes.json").read_text())
SCORE["pitch"] = json.loads((ROOT / "src/demo-pitch.json").read_text())
BASS_MIDI = [28, 31, 33, 38, 43]
BASS = {
    "notes": [{"time": 6.5 + i / 2, "duration": .5, "midi": midi, "velocity": .8}
              for i, midi in enumerate(BASS_MIDI)],
    "pitch": {"step": .05, "values": [0] * 130 + [m * 10 for m in BASS_MIDI for _ in range(10)]},
}
PIANO = {"notes": [
    {"time": 6.5, "midi": 60, "duration": 1.75, "velocity": .8},
    {"time": 6.5, "midi": 64, "duration": .4, "velocity": .7},
    {"time": 7, "midi": 67, "duration": .5, "velocity": .8},
]}
MEDIA = (ROOT / "public/shimmer.webm").read_bytes()
IFRAME_API = """
window.YT = {Player: class {
  constructor(node, {events}) { setTimeout(() => events.onError({data: 150}), 0) }
  destroy() {}
}}
window.onYouTubeIframeAPIReady()
"""
WORKING_IFRAME_API = """
const states = {UNSTARTED: -1, ENDED: 0, PLAYING: 1, PAUSED: 2, BUFFERING: 3, CUED: 5}
window.YT = {PlayerState: states, Player: class {
  constructor(node, {events, playerVars}) {
    this.frame = document.createElement('iframe')
    node.replaceWith(this.frame)
    const doc = this.frame.contentDocument
    const video = this.video = doc.body.appendChild(doc.createElement('video'))
    this.state = states.UNSTARTED
    video.onloadedmetadata = () => {
      this.state = states.CUED
      this.seekTo(playerVars.start)
      events.onReady({target: this})
    }
    for (const [event, state] of Object.entries({
      playing: states.PLAYING, pause: states.PAUSED, waiting: states.BUFFERING, ended: states.ENDED,
    })) video.addEventListener(event, () => {
      this.state = state
      events.onStateChange({target: this, data: state})
    })
    video.onratechange = () => events.onPlaybackRateChange({target: this, data: video.playbackRate})
    video.src = 'https://www.youtube.com/fixture.webm'
  }
  getPlayerState() { return this.state }
  getCurrentTime() { return this.video.currentTime }
  getAvailablePlaybackRates() { return [0.5, 1, 1.5, 2] }
  getPlaybackRate() { return this.video.playbackRate }
  setPlaybackRate(rate) { this.video.playbackRate = rate }
  getVolume() { return this.video.volume * 100 }
  setVolume(volume) { this.video.volume = volume / 100 }
  isMuted() { return this.video.muted }
  mute() { this.video.muted = true }
  unMute() { this.video.muted = false }
  seekTo(time) { this.video.currentTime = time }
  playVideo() { return this.video.play() }
  pauseVideo() { this.video.pause() }
  destroy() { this.frame.remove() }
}}
window.onYouTubeIframeAPIReady()
"""


def fixture(route):
    req = route.request
    url = urlsplit(req.url)
    if req.url.startswith(APP + "/"):
        if url.path == "/api/jobs" and req.method == "POST":
            job = "isolated" if req.post_data_json["isolate"] else "demo"
            return route.fulfill(json={"id": job})
        if url.path == "/api/jobs/demo":
            return route.fulfill(json={"status": "done", "result": SCORE})
        if url.path == "/api/jobs/isolated":
            return route.fulfill(json={"status": "done", "result": {**SCORE, "bass": BASS, "piano": PIANO}})
        if not url.path.startswith("/api/"):
            return route.continue_()
    if url.hostname == "www.youtube.com":
        if url.path == "/iframe_api":
            return route.fulfill(content_type="application/javascript", body=IFRAME_API)
        if url.path == "/watch" and parse_qs(url.query).get("v") == [VIDEO]:
            return route.fulfill(content_type="text/html", body=(
                '<div id="movie_player"><video class="html5-main-video" style="width:100%" controls src="/fixture.webm"></video></div>'))
        if url.path == "/fixture.webm":
            start = int(req.headers.get("range", "bytes=0-").split("=")[1].split("-")[0])
            return route.fulfill(status=206, content_type="video/webm", body=MEDIA[start:], headers={
                "Accept-Ranges": "bytes", "Content-Range": f"bytes {start}-{len(MEDIA)-1}/{len(MEDIA)}"})
    route.abort()


def open_watch(context, app):
    expect(app.locator(".tablature")).to_be_visible()
    button = app.locator("[data-riffline-open]")
    expect(button).to_be_visible()
    expect(button).to_have_accessible_name("Synchroniser YouTube")
    assert button.evaluate("""button => button.getBoundingClientRect().bottom <=
        document.querySelector('.transport h1').getBoundingClientRect().top""")
    with context.expect_page() as opened:
        button.click()
    watch = opened.value
    watch.wait_for_url(f"https://www.youtube.com/watch?v={VIDEO}*")
    return watch


def check_blocked(context, app):
    play = app.locator(".play")
    position = app.locator(".waveform input")
    mode = app.locator(".practice-mode")
    expect(mode).to_have_text("Tablature synthétisée")
    expect(app.locator(".practice [role=status]")).to_contain_text("que sur YouTube")
    watch = open_watch(context, app)
    video = watch.locator("#movie_player video")
    video.evaluate("v => v.play()")
    expect(mode).to_have_text("Onglet YouTube synchronisé")
    expect(play).to_have_attribute("aria-label", "Pause")
    app.wait_for_function("Number(document.querySelector('.waveform input').value) > .5")
    play.click()
    watch.wait_for_function("document.querySelector('video').paused")
    expect(play).to_have_attribute("aria-label", "Lecture")
    assert abs(float(position.input_value()) - video.evaluate("v => v.currentTime")) < .25

    position.fill("12.5")
    watch.wait_for_function("Math.abs(document.querySelector('video').currentTime - 12.5) < .1")
    app.locator(".speed select").select_option("0.5")
    watch.wait_for_function("document.querySelector('video').playbackRate === 0.5")
    video.evaluate("v => v.currentTime = 22")
    expect(position).to_have_value("22")
    play.click()
    watch.wait_for_function("document.querySelector('video').currentTime > 22.25")
    watch.close()
    expect(mode).to_have_text("Tablature synthétisée")
    expect(play).to_have_attribute("aria-label", "Lecture")
    print("Extension OK · lecture, pause, recherche bidirectionnelle, vitesse et retour à la synthèse")


def check_deferred_play(context, app):
    # Native events cross Chrome's isolated script worlds, overrides of video.play do not.
    context.route(f"https://www.youtube.com/watch?v={VIDEO}*", lambda route: route.fulfill(
        content_type="text/html", body="""
        <div id="movie_player"><video class="html5-main-video" muted preload="none"></video></div>
        <script>
          const video = document.querySelector('video')
          video.addEventListener('play', () => {
            video.src = '/fixture.webm'
            video.play()
          }, {once: true})
        </script>"""), times=1)
    app.reload()
    mode = app.locator(".practice-mode")
    expect(mode).to_have_text("Tablature synthétisée")
    app.locator(".waveform input").fill("0")
    watch = open_watch(context, app)
    video = watch.locator("#movie_player video")
    start = app.get_by_role("button", name="Lire sur YouTube", exact=True)
    expect(start).to_be_enabled()
    assert video.evaluate("v => v.readyState === 0 && !v.hasAttribute('src')")
    start.click()
    expect(video).to_have_js_property("paused", False)
    expect(mode).to_have_text("Onglet YouTube synchronisé")
    expect(app.locator(".play")).to_have_attribute("aria-label", "Pause")
    app.wait_for_function("Number(document.querySelector('.waveform input').value) > .5")
    watch.close()
    expect(mode).to_have_text("Tablature synthétisée")
    print("Extension OK · démarrage depuis RiffTake sans données vidéo préchargées")


def expect_bar(sheet, seconds):
    bar_seconds = 4 * 60 / SCORE["bpm"]
    expect(sheet).to_have_attribute("data-bar", str(1 + int(seconds / bar_seconds)))


def check_watch_reload(context, app):
    app.reload()
    mode = app.locator(".practice-mode")
    expect(mode).to_have_text("Tablature synthétisée")
    watch = open_watch(context, app)
    expect(mode).to_have_text("Onglet YouTube synchronisé")
    video = watch.locator("#movie_player video")
    position = app.locator(".waveform input")
    sheet = watch.locator("#riffline-sheet[data-ready=true]")

    def expect_sheet_at(seconds):
        expect(sheet).to_be_visible()
        expect(sheet).to_have_attribute("data-pitch", "true")
        assert sheet.evaluate("""panel => panel.getBoundingClientRect().top >=
            document.querySelector('#movie_player').getBoundingClientRect().bottom""")
        expect_bar(sheet, seconds)

    watch.wait_for_function("document.querySelector('video').readyState >= 1")
    position.fill("7")
    expect(video).to_have_js_property("currentTime", 7)
    expect_sheet_at(7)
    watch.reload()
    video.evaluate("v => v.play()")
    play = app.locator(".play")
    expect(play).to_have_attribute("aria-label", "Pause")
    play.click()
    expect(video).to_have_js_property("paused", True)
    video.evaluate("v => v.currentTime = 19")
    expect(position).to_have_value("19")
    expect_sheet_at(19)
    expect(mode).to_have_text("Onglet YouTube synchronisé")
    assert parse_qs(urlsplit(watch.url).query)["v"] == [VIDEO]
    assert set(context.pages) == {app, watch}
    watch.evaluate("""() => {
        history.pushState({}, '', '/watch?v=MQPW9yAhIjc')
        document.dispatchEvent(new Event('yt-navigate-finish', {bubbles: true}))
    }""")
    expect(watch.locator("#riffline-sheet")).to_have_count(0)
    expect(mode).to_have_text("Tablature synthétisée")
    watch.close()
    print("Extension OK · suivi des mesures sous la vidéo, rechargement et changement de vidéo")


def check_two_windows(context, app):
    app.reload()
    mode = app.locator(".practice-mode")
    expect(mode).to_have_text("Tablature synthétisée")
    worker = context.service_workers[0]

    def windows():
        return worker.evaluate("""async () => (await chrome.windows.getAll({populate: true}))
            .map(({left, top, width, height, tabs}) =>
                ({left, top, width, height, tabs: tabs.map(t => t.id), active: tabs.find(t => t.active).id}))
            .sort((a, b) => a.left - b.left)""")

    original, = windows()
    split = app.get_by_role("button", name="Deux fenêtres", exact=True)
    restore = app.get_by_role("button", name="Réunir les onglets", exact=True)
    position = app.locator(".waveform input")
    position.fill("7")
    with context.expect_page() as opened:
        split.click()
    watch = opened.value
    expect(restore).to_be_visible()
    expect(mode).to_have_text("Onglet YouTube synchronisé")
    video = watch.locator("#movie_player video")
    expect(video).to_have_js_property("currentTime", 7)
    expect(watch.locator("#riffline-sheet")).to_be_hidden()
    left, right = windows()
    assert left["left"] + left["width"] == right["left"]
    assert left["top"] == right["top"] and left["height"] == right["height"]
    assert left["width"] < right["width"]
    assert right["tabs"] == original["tabs"] and len(left["tabs"]) == 1
    expect(app.locator(".pitch-plot")).to_be_visible()
    app.wait_for_function("""() => document.body.scrollWidth <= innerWidth &&
        document.querySelector('.pitch-plot').getBoundingClientRect().top >= 0 &&
        document.querySelector('.sheet').getBoundingClientRect().bottom <= innerHeight""")
    video.evaluate("v => v.currentTime = 19")
    expect(position).to_have_value("19")
    watch.reload()
    expect(video).to_have_js_property("currentTime", 19)
    expect(restore).to_be_visible()
    expect(watch.locator("#riffline-sheet")).to_be_hidden()
    restore.click()
    expect(split).to_be_visible()
    expect(watch.locator("#riffline-sheet[data-ready=true]")).to_be_visible()
    expect(position).to_have_value("19")
    merged, = windows()
    assert merged == {**original, "tabs": original["tabs"] + left["tabs"]}, (merged, original)
    split.click()
    expect(restore).to_be_visible()
    assert set(context.pages) == {app, watch}
    watch.close()
    expect(mode).to_have_text("Tablature synthétisée")
    expect(split).to_be_visible()
    assert windows() == [original]
    print("Extension OK · deux fenêtres, synchronisation, réunion des onglets et fermeture")


def expect_side_by_side(app, left, right):
    app.wait_for_function("""selectors => {
        const [l, r] = selectors.map(s => document.querySelector(s)?.getBoundingClientRect())
        return l?.width && r?.width && l.right <= r.left && l.bottom > r.top && r.bottom > l.top
    }""", arg=[left, right])


def click_sheet_button(context, app, label):
    button = app.get_by_role("button", name=label, exact=True)
    if button.count():
        return button.click()
    # Chrome exposes the closed shadow root to accessibility tools. Use the
    # button's actual coordinates for a trusted click, independent of its CSS.
    session = context.new_cdp_session(app)
    try:
        nodes = session.send("Accessibility.getFullAXTree")["nodes"]
        node = next(n for n in nodes if n["role"]["value"] == "button" and n["name"]["value"] == label)
        params = {"backendNodeId": node["backendDOMNodeId"]}
        session.send("DOM.scrollIntoViewIfNeeded", params)
        box = session.send("DOM.getBoxModel", params)["model"]["border"]
    finally:
        session.detach()
    app.mouse.click((box[0] + box[4]) / 2, (box[1] + box[5]) / 2)


def expect_lyrics(page, text, active=None):
    # Inspect the closed shadow tree through accessibility, without copying
    # the transcript into attributes on the YouTube document.
    session = page.context.new_cdp_session(page)
    try:
        deadline = monotonic() + 5
        while True:
            nodes = session.send("Accessibility.getFullAXTree")["nodes"]
            group = next((n for n in nodes if n["role"]["value"] == "group" and
                          n["name"]["value"] == "Paroles"), None)
            buttons = [n for n in nodes if group and n.get("parentId") == group["nodeId"] and
                       n["role"]["value"] == "button"]
            names, marked = [], []
            for button in buttons:
                names.append(button["name"]["value"])
                attrs = session.send("DOM.describeNode", {"backendNodeId": button["backendDOMNodeId"]})["node"]["attributes"]
                if dict(zip(attrs[::2], attrs[1::2])).get("aria-current") == "true":
                    marked.append(names[-1])
            actual = (" ".join(names), marked)
            expected = (text, [active] if active else [])
            if actual == expected or monotonic() >= deadline:
                assert actual == expected, (actual, expected)
                return
            page.wait_for_timeout(50)
    finally:
        session.detach()


def check_lyrics(context, app):
    phrase = "Sur le fil"
    plain = "Le <i>jour</i>"
    lines = [
        {"start": 7, "end": 9, "text": phrase, "words": [
            {"start": 7, "end": 7.5, "text": "Sur"},
            {"start": 7.5, "end": 8, "text": "le"},
            {"start": 8.25, "end": 9, "text": "fil"},
        ]},
        {"start": 12, "end": 13, "text": plain},
    ]
    job = APP + "/api/jobs/isolated"
    app.route(job + "/lyrics", lambda r: r.fulfill(json={
        "status": "done", "result": {"language": "fr", "lines": lines}}))
    app.goto(f"{APP}/?v={VIDEO}&piste=guitar&decalage=0&t=5")
    toggle = app.get_by_role("button", name="Paroles", exact=True)
    mode = app.locator(".practice-mode")
    expect(mode).to_have_text("Tablature synthétisée")
    watch = open_watch(context, app)
    video = watch.locator("#movie_player video")
    expect(watch.locator("#riffline-sheet[data-ready=true]")).to_be_visible()
    expect_lyrics(watch, "")
    toggle.click()
    watch.bring_to_front()
    upcoming = "Paroles à 00:07 · " + phrase
    expect_lyrics(watch, upcoming)
    click_sheet_button(context, watch, upcoming)
    expect(video).to_have_js_property("currentTime", 7)
    expect_lyrics(watch, phrase, "Sur")
    click_sheet_button(context, watch, "le")
    expect_lyrics(watch, phrase, "le")
    click_sheet_button(context, watch, "Retarder la tablature de 50 ms")
    expect(video).to_have_js_property("currentTime", 7.5)
    expect_lyrics(watch, phrase, "Sur")
    click_sheet_button(context, watch, "fil")
    expect(video).to_have_js_property("currentTime", 8.3)
    expect_lyrics(watch, phrase, "fil")
    video.evaluate("v => v.currentTime = 8.1")
    expect_lyrics(watch, phrase)
    video.evaluate("v => v.currentTime = 10")
    expect_lyrics(watch, "Paroles à 00:12 · " + plain)
    video.evaluate("v => v.currentTime = 12.2")
    expect_lyrics(watch, plain, plain)
    video.evaluate("v => v.currentTime = 13.05")
    expect_lyrics(watch, "")
    video.evaluate("v => { v.currentTime = 7.4; v.playbackRate = 0.5; return v.play() }")
    expect_lyrics(watch, phrase, "le")
    video.evaluate("v => v.pause()")
    video.evaluate("v => v.currentTime = 7.52")
    expect_lyrics(watch, phrase, "Sur")
    toggle.click()
    expect_lyrics(watch, "")
    watch.close()
    expect(mode).to_have_text("Tablature synthétisée")

    toggle.click()
    expect(app.locator(".lyrics-line [aria-current=true]")).to_have_text("Sur")
    app.get_by_role("button", name="Vue fractionnée", exact=True).click()
    app.wait_for_url(f"https://www.youtube.com/watch?v={VIDEO}*")
    expect_lyrics(app, phrase, "Sur")
    app.reload()
    expect_lyrics(app, phrase, "Sur")
    click_sheet_button(context, app, "le")
    expect_lyrics(app, phrase, "le")
    with app.expect_request(lambda r: r.is_navigation_request() and r.url.startswith(APP + "/")) as back:
        click_sheet_button(context, app, "Retour à RiffTake")
    assert parse_qs(urlsplit(back.value.url).query)["paroles"] == ["1"]
    app.wait_for_url(f"{APP}/*")
    expect(toggle).to_have_attribute("aria-pressed", "true")
    expect(app.locator(".lyrics-line [aria-current=true]")).to_have_text("le")
    app.unroute(job + "/lyrics")
    print("Extension OK · paroles, mots, silences, décalage, navigation et retour")


@contextmanager
def sheet_dom(page):
    session = page.context.new_cdp_session(page)
    try:
        doc = session.send("DOM.getDocument")["root"]["nodeId"]
        host = session.send("DOM.querySelector", {"nodeId": doc, "selector": "#riffline-sheet"})["nodeId"]
        root = session.send("DOM.describeNode", {"nodeId": host, "pierce": True})["node"]["shadowRoots"][0]

        def find(selector):
            return session.send("DOM.querySelectorAll", {"nodeId": root["nodeId"], "selector": selector})["nodeIds"]

        def text(node):
            return session.send("DOM.describeNode", {"nodeId": node, "depth": 1})["node"]["children"][0]["nodeValue"]

        def box(node):
            return session.send("DOM.getBoxModel", {"nodeId": node})["model"]["border"]

        yield find, text, box
    finally:
        session.detach()


def expect_strings(page, labels):
    expect(page.locator("#riffline-sheet[data-ready=true]")).to_have_css("--strings", str(len(labels)))
    with sheet_dom(page) as (find, text, box):
        lines = find(".staff:first-child .line")
        assert [text(line) for line in lines] == labels
        if len(labels) == 4:
            assert text(find(".part")[0]) == "Basse"
        # The cursor must cover the real strings only, including after switching
        # from a six-string guitar to a four-string bass without reloading.
        cursor = box(find(".cursor")[0])
        spacing = box(lines[1])[1] - box(lines[0])[1]
        assert abs(cursor[5] - cursor[1] - spacing * len(labels)) < 1


def expect_piano(page, keys):
    expect(page.locator("#riffline-sheet[data-ready=true]")).to_have_css("--strings", "0")
    with sheet_dom(page) as (find, text, box):
        assert text(find(".part")[0]) == "Piano"
        assert not find(".line")
        active = {text(node) for node in find(".piano-note.hit span")}
        assert active == keys, (active, keys)
        if keys == {"Do4", "Mi4"}:
            low, high = map(box, find(".piano-note.hit"))
            assert low[1] > high[1] and low[2] - low[0] > high[2] - high[0]


def check_instruments(context, app):
    endpoint = APP + "/api/jobs/isolated/lyrics"
    lines = [{"start": 6.5, "end": 7, "text": "Une"}, {"start": 7, "end": 7.5, "text": "Note"}]
    app.route(endpoint, lambda r: r.fulfill(json={"status": "done", "result": {"language": "fr", "lines": lines}}))
    app.goto(f"{APP}/?v={VIDEO}&piste=guitar&decalage=50&t=6.75&paroles=1")
    part = app.get_by_label("Piste de tablature")
    expect(app.locator(".lyrics-line [aria-current=true]")).to_have_text("Une")
    watch = open_watch(context, app)
    guitar, bass = list("eBGDAE"), list("GDAE")
    # Chrome can attach the sheet before the video has metadata. Wait for
    # the initial seek before measuring a cursor hidden during the lead-in.
    expect(watch.locator("video")).to_have_js_property("currentTime", 6.75)
    expect_lyrics(watch, "Une", "Une")
    expect_strings(watch, guitar)
    part.select_option("bass")
    watch.bring_to_front()
    expect_strings(watch, bass)
    expect(watch.locator("#riffline-sheet")).to_have_attribute("data-pitch-note", "28")
    expect_lyrics(watch, "Une", "Une")
    click_sheet_button(context, watch, "Corde 4, case 3")
    expect(watch.locator("video")).to_have_js_property("currentTime", 7.05)
    expect_lyrics(watch, "Note", "Note")
    watch.reload()
    expect_lyrics(watch, "Note", "Note")
    expect_strings(watch, bass)
    expect(watch.locator("#riffline-sheet")).to_have_attribute("data-pitch-note", "31")
    part.select_option("piano")
    expect_piano(watch, {"Do4", "Sol4"})
    click_sheet_button(context, watch, "Mi4")
    expect_lyrics(watch, "Une", "Une")
    expect_piano(watch, {"Do4", "Mi4"})
    # The low C sustains across a bar line; the two shorter notes do not.
    watch.locator("video").evaluate("v => v.currentTime = 8.05")
    expect_bar(watch.locator("#riffline-sheet"), 8)
    expect_piano(watch, {"Do4"})
    click_sheet_button(context, watch, "Sol4")
    expect(watch.locator("video")).to_have_js_property("currentTime", 7.05)
    expect_lyrics(watch, "Note", "Note")
    part.select_option("guitar")
    expect_strings(watch, guitar)
    part.select_option("bass")
    expect_strings(watch, bass)
    watch.close()
    expect(app.locator(".practice-mode")).to_have_text("Tablature synthétisée")
    app.get_by_role("button", name="Vue fractionnée", exact=True).click()
    app.wait_for_url(f"https://www.youtube.com/watch?v={VIDEO}*")
    expect_lyrics(app, "Note", "Note")
    expect_strings(app, bass)
    click_sheet_button(context, app, "Corde 4, case 0")
    expect(app.locator("video")).to_have_js_property("currentTime", 6.55)
    expect(app.locator("#riffline-sheet")).to_have_attribute("data-pitch-note", "28")
    expect_lyrics(app, "Une", "Une")
    click_sheet_button(context, app, "Retour à RiffTake")
    app.wait_for_url(f"{APP}/*")
    assert parse_qs(urlsplit(app.url).query)["piste"] == ["bass"]
    expect(part).to_have_value("bass")
    expect(app.locator(".lyrics-line [aria-current=true]")).to_have_text("Une")
    expect(app.locator(".pitch-cursor b")).to_have_attribute("data-midi", "28")
    part.select_option("piano")
    app.get_by_role("button", name="Vue fractionnée", exact=True).click()
    app.wait_for_url(f"https://www.youtube.com/watch?v={VIDEO}*")
    expect_lyrics(app, "Une", "Une")
    expect_piano(app, {"Do4", "Mi4"})
    click_sheet_button(context, app, "Sol4")
    expect_lyrics(app, "Note", "Note")
    expect_piano(app, {"Do4", "Sol4"})
    click_sheet_button(context, app, "Retour à RiffTake")
    app.wait_for_url(f"{APP}/*")
    assert parse_qs(urlsplit(app.url).query)["piste"] == ["piano"]
    expect(part).to_have_value("piano")
    expect(app.locator(".lyrics-line [aria-current=true]")).to_have_text("Note")
    app.unroute(endpoint)
    print("Extension OK · guitare, basse, piano polyphonique, synchronisation et retour")


def check_offsets(context, app):
    app.reload()
    mode = app.locator(".practice-mode")
    expect(mode).to_have_text("Tablature synthétisée")
    watch = open_watch(context, app)
    expect(mode).to_have_text("Onglet YouTube synchronisé")
    video = watch.locator("#movie_player video")
    sheet = watch.locator("#riffline-sheet[data-ready=true]")
    controls = app.locator(".tab-offset button")
    value = controls.nth(1)
    expect(value).to_have_text("0 ms")
    # Just into the fourth bar. Delaying the score moves back across
    # that line to a different pitch sample, without moving the video.
    at = round(3 * 240 / SCORE["bpm"] + .02, 2)
    app.locator(".waveform input").fill(str(at))
    expect(video).to_have_js_property("currentTime", at)

    def expect_offset(ms):
        expect(value).to_have_text(f"{ms:+d} ms" if ms else "0 ms")
        expect(sheet).to_have_attribute("data-offset", str(ms))
        expect(video).to_have_js_property("currentTime", at)
        t = at - ms / 1000
        expect_bar(sheet, t)
        pitch = SCORE["pitch"]
        sample = pitch["values"][round(t / pitch["step"])]
        assert sample
        expect(sheet).to_have_attribute("data-pitch-note", f"{sample / 10:g}")

    expect_offset(0)
    app.evaluate("""() => {
        window.sent = []
        addEventListener('message', ({data}) => {
            if (data?.source === 'riffline') sent.push(data.type)
        })
    }""")
    controls.nth(2).click()
    expect_offset(50)
    watch.bring_to_front()
    click_sheet_button(context, watch, "Retarder la tablature de 50 ms")
    expect_offset(100)
    sent = app.evaluate("window.sent")
    assert "offset" in sent and "score" not in sent, sent
    watch.reload()
    expect_offset(100)
    click_sheet_button(context, watch, "Réinitialiser le décalage")
    expect_offset(0)
    video.evaluate("v => v.play()")
    click_sheet_button(context, watch, "Avancer la tablature de 50 ms")
    expect(value).to_have_text("-50 ms")
    expect(video).to_have_js_property("paused", False)
    watch.wait_for_function("t => document.querySelector('video').currentTime > t + .1", arg=at)
    value.click()
    expect(sheet).to_have_attribute("data-offset", "0")
    expect(video).to_have_js_property("paused", False)
    watch.close()
    expect(mode).to_have_text("Tablature synthétisée")
    print("Extension OK · décalage bidirectionnel à la volée, hauteur, mesure et reconnexion")


def check_one_tab(context, app):
    app.reload()
    mode = app.locator(".practice-mode")
    expect(mode).to_have_text("Tablature synthétisée")
    app.locator(".waveform input").fill("7")
    controls = app.locator(".tab-offset button")
    controls.nth(0).click()
    app.get_by_role("button", name="Vue fractionnée", exact=True).click()
    app.wait_for_url(f"https://www.youtube.com/watch?v={VIDEO}*")
    video = app.locator("#movie_player video")
    sheet = app.locator("#riffline-sheet[data-ready=true]")
    expect(sheet).to_be_visible()
    expect(sheet).to_have_attribute("data-pitch", "true")
    expect_side_by_side(app, "#movie_player", "#riffline-sheet")
    assert context.pages == [app]
    expect(video).to_have_js_property("currentTime", 7)
    expect(sheet).to_have_attribute("data-offset", "-50")
    expect_bar(sheet, 7)
    video.evaluate("v => v.currentTime = 19")
    expect_bar(sheet, 19)
    click_sheet_button(context, app, "Avancer la tablature de 50 ms")
    expect(sheet).to_have_attribute("data-offset", "-100")
    app.reload()
    expect(sheet).to_be_visible()
    expect_side_by_side(app, "#movie_player", "#riffline-sheet")
    expect(sheet).to_have_attribute("data-offset", "-100")
    expect_bar(sheet, 19)
    video.evaluate("v => v.currentTime = 12")
    expect_bar(sheet, 12)
    assert context.pages == [app]
    with app.expect_request(lambda r: r.is_navigation_request() and r.url.startswith(APP + "/")) as back:
        click_sheet_button(context, app, "Retour à RiffTake")
    query = parse_qs(urlsplit(back.value.url).query)
    assert query["decalage"] == ["-100"] and "paroles" not in query
    app.wait_for_url(f"{APP}/*")
    expect(mode).to_have_text("Tablature synthétisée")
    expect(app.locator(".waveform input")).to_have_value("12")
    expect(controls.nth(1)).to_have_text("-100 ms")
    controls.nth(1).click()
    expect(controls.nth(1)).to_have_text("0 ms")
    assert context.pages == [app]
    print("Extension OK · un seul onglet YouTube, mesures synchronisées, rechargement et retour")


def check_missing_bridge(context, app):
    # Simulate arriving on a document where the extension cannot run.
    # The user must be able to recover on the same tab, even after timeout.
    app.reload()
    mode = app.locator(".practice-mode")
    expect(mode).to_have_text("Tablature synthétisée")
    watch = open_watch(context, app)
    expect(mode).to_have_text("Onglet YouTube synchronisé")
    url = watch.url
    context.route("https://www.youtube.com/consent", lambda route: route.fulfill(
        content_type="text/html", body="<p>Consent</p>"), times=1)
    watch.goto("https://www.youtube.com/consent")
    retry = app.get_by_role("button", name="Reconnecter", exact=True)
    expect(retry).to_be_visible(timeout=15000)
    expect(app.locator(".practice [role=status]")).to_contain_text("chrome://extensions")
    retry.click()
    watch.goto(url)
    expect(mode).to_have_text("Onglet YouTube synchronisé")
    expect(watch.locator("#riffline-sheet[data-ready=true]")).to_be_visible()
    assert set(context.pages) == {app, watch}
    watch.close()
    expect(mode).to_have_text("Tablature synthétisée")
    print("Extension OK · diagnostic de liaison et reconnexion au même onglet")


def check_video_positions(app):
    # Keep the audible bend from the isolated track. The visual analysis
    # supplies a different fingering and must not replace the solo notes.
    notes = [{"time": .3, "duration": .6, "midi": 72, "velocity": .8,
              "technique": "bend", "targetMidi": 73, "confidence": .89,
              "bendStartTime": .36, "bendEndTime": .44, "releaseStartTime": .5, "releaseEndTime": .59}]
    notes.extend({"time": t, "duration": .4, "midi": m, "velocity": .8}
                 for t, m in [(1.2, 74), (2.1, 76), (3.2, 72)])
    solo = {**SCORE, "waveform": [1], "notes": notes}
    video = {**SCORE, "positions": [{"time": .35, "confidence": .97, "points": [[13, 1, .95]]}]}
    def jobs(route):
        if route.request.url.endswith('/isolated'):
            return route.fallback()
        if route.request.method == 'POST':
            data = route.request.post_data_json
            job = "video" if data["visual"] else "solo" if data["isolate"] else "demo"
            return route.fulfill(json={"id": job})
        result = {"video": video, "solo": solo, "demo": SCORE}[route.request.url.split('/')[-1]]
        route.fulfill(json={"status": "done", "result": result})

    pattern = APP + "/api/jobs"
    app.route(pattern, jobs)
    app.route(pattern + "/*", jobs)
    app.goto(f"{APP}/?v={VIDEO}&piste=lead&t=0.32")
    toggle = app.get_by_role("button", name="Cases vidéo")
    expect(toggle).to_have_attribute("aria-pressed", "false")
    expect(app.locator(".gesture[data-release=true]")).to_have_text("½")
    first = app.locator(".fret").first
    expect(first).to_have_text("8")
    toggle.click()
    expect(toggle).to_have_attribute("aria-pressed", "true")
    expect(app.get_by_label("Piste de tablature")).to_have_value("lead")
    expect(first).to_have_attribute("data-tab", "13b14r13")
    expect(first).to_have_attribute("data-estimate", "image")
    expect(app.locator(".waveform input")).to_have_value("0.32")
    app.get_by_title('Corriger une note').click()
    first.click()
    app.get_by_label('Geste à').select_option('bend')
    app.get_by_text('Appliquer', exact=True).click()
    expect(first).to_have_attribute("data-tab", "13b")
    toggle.click()
    # A correction made with the guide active stays on the original attack.
    expect(first).to_have_attribute("data-tab", "13b")
    first.click()
    app.get_by_role('dialog').get_by_text('Réinitialiser', exact=True).click()
    expect(first).to_have_attribute("data-tab", "8b9r8")
    expect(first).to_have_text("8")

    # Coming back from the dock must restore both the guide and the new offset.
    toggle.click()
    expect(first).to_have_attribute("data-tab", "13b14r13")
    app.get_by_role("button", name="Vue fractionnée", exact=True).click()
    app.wait_for_url(f"https://www.youtube.com/watch?v={VIDEO}*")
    expect(app.locator("#riffline-sheet[data-ready=true]")).to_be_visible()
    click_sheet_button(app.context, app, "Retarder la tablature de 50 ms")
    click_sheet_button(app.context, app, "Retour à RiffTake")
    app.wait_for_url(f"{APP}/*")
    assert parse_qs(urlsplit(app.url).query)["cases"] == ["video"]
    expect(toggle).to_have_attribute("aria-pressed", "true")
    expect(first).to_have_attribute("data-tab", "13b14r13")
    expect(app.locator(".tab-offset button").nth(1)).to_have_text("+50 ms")
    app.unroute(pattern, jobs)
    app.unroute(pattern + "/*", jobs)
    print("Repères vidéo, bend relâché, cases audio et retour avec décalage et cases vidéo OK")


def check_embedded(context, app):
    app.route("https://www.youtube.com/iframe_api", lambda route: route.fulfill(
        content_type="application/javascript", body=WORKING_IFRAME_API))
    app.reload()
    iframe = app.locator(".embed iframe")
    embedded = app.frame_locator(".embed iframe").locator("video")
    position = app.locator(".waveform input")
    expect(iframe).to_be_visible()
    position.fill("8")
    expect(embedded).to_have_js_property("currentTime", 8)
    original = iframe.element_handle()
    app.get_by_role("button", name="Vue fractionnée", exact=True).click()
    expect(app.locator(".workspace.in-tab")).to_be_visible()
    expect_side_by_side(app, ".embed iframe", ".tablature")
    assert context.pages == [app]
    assert iframe.evaluate("(frame, original) => frame === original", original)
    expect(embedded).to_have_js_property("currentTime", 8)
    app.get_by_role("button", name="Vue classique", exact=True).click()
    expect(app.locator(".workspace.in-tab")).to_have_count(0)
    assert iframe.evaluate("(frame, original) => frame === original", original)
    expect(embedded).to_have_js_property("currentTime", 8)
    watch = open_watch(context, app)
    expect(app.locator(".practice-mode")).to_have_text("Onglet YouTube synchronisé")
    expect(iframe).to_have_count(0)
    video = watch.locator("#movie_player video")
    expect(video).to_have_js_property("currentTime", 8)
    video.evaluate("v => v.currentTime = 22")
    expect(position).to_have_value("22")
    app.get_by_role("button", name="Dissocier", exact=True).click()
    expect(iframe).to_be_visible()
    expect(embedded).to_have_js_property("currentTime", 22)
    expect(app.locator("[data-riffline-open]")).to_be_visible()
    app.locator(".play").click()
    expect(app.locator(".play")).to_have_attribute("aria-label", "Pause")
    app.wait_for_function("Number(document.querySelector('.waveform input').value) > 22.25")
    expect(video).to_have_js_property("paused", True)
    watch.close()
    app.unroute("https://www.youtube.com/iframe_api")
    print("Extension OK · lecteur intégré, liaison, dissociation et reprise au bon minutage")


with TemporaryDirectory() as profile, TemporaryDirectory() as unpacked, sync_playwright() as pw:
    extension = ROOT / "extension"
    if "ZIP" in os.environ:
        extension = Path(unpacked)
        with zipfile.ZipFile(os.environ["ZIP"]) as archive:
            archive.extractall(extension)
    google = "google-chrome" in os.environ["CHROMIUM"]
    flags = (["--enable-unsafe-extension-debugging"] if google else
             [f"--disable-extensions-except={extension}", f"--load-extension={extension}"])
    context = pw.chromium.launch_persistent_context(profile, headless=True, no_viewport=True,
        executable_path=os.environ["CHROMIUM"], ignore_default_args=["--disable-extensions"], args=[
            *flags,
            "--window-size=1240,740", "--screen-info={1366x768}",
            "--no-proxy-server", f"--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE {urlsplit(APP).hostname}",
        ])
    context.set_default_timeout(10000)
    try:
        if google:
            context.browser.new_browser_cdp_session().send("Extensions.loadUnpacked", {"path": str(extension)})
        context.route("**/*", fixture)
        app = context.pages[0]
        # Old links should select the separated guitar track.
        app.goto(f"{APP}/?v={VIDEO}&piste=mix")
        expect(app.get_by_label("Piste de tablature")).to_have_value("guitar")
        expect(app.get_by_label("Piste de tablature").locator('option[value="mix"]')).to_have_count(0)
        expect(app.locator("html")).to_have_attribute("data-riffline-version", "1.6.1")
        expect(app.locator(".install-extension")).to_have_count(0)
        check_blocked(context, app)
        check_deferred_play(context, app)
        check_watch_reload(context, app)
        check_offsets(context, app)
        check_two_windows(context, app)
        check_missing_bridge(context, app)
        check_one_tab(context, app)
        check_embedded(context, app)
        check_video_positions(app)
        check_lyrics(context, app)
        check_instruments(context, app)
    finally:
        context.close()
