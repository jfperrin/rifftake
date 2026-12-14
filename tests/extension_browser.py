"""Test the unpacked extension against a local Riffline and a simulated YouTube tab.
Set CHROMIUM to the full Chromium binary, not chrome-headless-shell.
"""
import json
import os
import zipfile
from pathlib import Path
from tempfile import TemporaryDirectory
from urllib.parse import parse_qs, urlsplit

from playwright.sync_api import expect, sync_playwright

ROOT = Path(__file__).resolve().parents[1]
APP = os.getenv("RIFFLINE_URL", "http://127.0.0.1:5173")
VIDEO = "6iJ-4WolLD0"
SCORE = json.loads((ROOT / "src/demo.json").read_text())
SCORE["notes"] = json.loads((ROOT / "src/demo-notes.json").read_text())
SCORE["pitch"] = json.loads((ROOT / "src/demo-pitch.json").read_text())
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
            return route.fulfill(json={"status": "separating"})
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
    print("Extension OK · démarrage depuis Riffline sans données vidéo préchargées")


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
    app.wait_for_function("""() => document.body.scrollWidth <= innerWidth &&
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


def click_return(context, app):
    label = "Retour à Riffline"
    button = app.get_by_role("button", name=label, exact=True)
    if button.count():
        return button.click()
    # Chrome exposes the closed shadow root to accessibility tools. Use the
    # button's actual coordinates for a trusted click, independent of its CSS.
    session = context.new_cdp_session(app)
    try:
        nodes = session.send("Accessibility.getFullAXTree")["nodes"]
        back = next(n for n in nodes if n["role"]["value"] == "button" and n["name"]["value"] == label)
        params = {"backendNodeId": back["backendDOMNodeId"]}
        box = session.send("DOM.getBoxModel", params)["model"]["border"]
    finally:
        session.detach()
    app.mouse.click((box[0] + box[4]) / 2, (box[1] + box[5]) / 2)


def check_one_tab(context, app):
    app.reload()
    mode = app.locator(".practice-mode")
    expect(mode).to_have_text("Tablature synthétisée")
    app.locator(".waveform input").fill("7")
    app.get_by_role("button", name="Vue fractionnée", exact=True).click()
    app.wait_for_url(f"https://www.youtube.com/watch?v={VIDEO}*")
    video = app.locator("#movie_player video")
    sheet = app.locator("#riffline-sheet[data-ready=true]")
    expect(sheet).to_be_visible()
    expect(sheet).to_have_attribute("data-pitch", "true")
    expect_side_by_side(app, "#movie_player", "#riffline-sheet")
    assert context.pages == [app]
    expect(video).to_have_js_property("currentTime", 7)
    expect_bar(sheet, 7)
    video.evaluate("v => v.currentTime = 19")
    expect_bar(sheet, 19)
    app.reload()
    expect(sheet).to_be_visible()
    expect_side_by_side(app, "#movie_player", "#riffline-sheet")
    expect_bar(sheet, 19)
    video.evaluate("v => v.currentTime = 12")
    expect_bar(sheet, 12)
    assert context.pages == [app]
    click_return(context, app)
    app.wait_for_url(f"{APP}/*")
    expect(mode).to_have_text("Tablature synthétisée")
    expect(app.locator(".waveform input")).to_have_value("12")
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
    app.unroute(pattern, jobs)
    app.unroute(pattern + "/*", jobs)
    print("Repères vidéo, conservation du solo, bend relâché et retour aux cases audio OK")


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
        app.goto(f"{APP}/?v={VIDEO}&piste=mix")
        expect(app.locator("html")).to_have_attribute("data-riffline-version", "1.3.0")
        expect(app.locator(".install-extension")).to_have_count(0)
        check_blocked(context, app)
        check_deferred_play(context, app)
        check_watch_reload(context, app)
        check_two_windows(context, app)
        check_missing_bridge(context, app)
        check_one_tab(context, app)
        check_embedded(context, app)
        check_video_positions(app)
    finally:
        context.close()
