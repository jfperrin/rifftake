"""Application déjà démarrée. --mixer teste le mixage du WebM séparé, --youtube teste le lecteur en ligne."""
import json
import os
import sys
import zipfile
from pathlib import Path
from urllib.parse import urlsplit

from playwright.sync_api import expect, sync_playwright


def position(page):
    return float(page.get_by_label("Position de lecture").input_value())


def check_sync_help(page):
    button = page.get_by_role("button", name="Synchroniser YouTube", exact=True)
    expect(button).to_be_visible()
    assert button.bounding_box()["y"] < page.locator("h1").bounding_box()["y"]
    button.click()
    dialog = page.get_by_role("dialog", name="Synchroniser YouTube")
    expect(dialog).to_contain_text("Extension RiffTake non détectée")
    expect(dialog).to_contain_text("chrome://extensions")
    for browser in ["Chrome", "Firefox"]:
        with page.expect_download() as download:
            dialog.get_by_role("link", name=f"Télécharger l’extension pour {browser} (ZIP)").click()
        assert download.value.suggested_filename == f"RiffTake-{browser}.zip"
        with zipfile.ZipFile(download.value.path()) as archive:
            assert archive.testzip() is None
            assert "manifest.json" in archive.namelist()
            assert "score.js" in archive.namelist()
    assert dialog.evaluate("e => e.scrollWidth <= e.clientWidth")
    page.keyboard.press("Escape")
    expect(dialog).not_to_be_visible()


def check_chords(page):
    menu = page.get_by_label("Aller à un accord")
    menu.select_option(label="00:36 · Dm")
    current = page.locator('.chord[aria-current=true]')
    expect(current).to_have_text("Dm")
    assert abs(position(page) - 36.34) < .02
    page.get_by_role("button", name="Fmaj7", exact=True).click()
    expect(current).to_have_text("Fmaj7")
    assert abs(position(page) - 35.94) < .02
    assert current.evaluate("""el => {
        const label = el.getBoundingClientRect()
        const fret = el.closest(".measure").querySelector(".struck").getBoundingClientRect()
        return label.bottom < fret.top && Math.abs(label.x + label.width / 2 - fret.x - fret.width / 2) < 4
    }""")
    with page.expect_download() as download:
        page.locator(".export").click()
    assert "Fmaj7" in download.value.path().read_text()
    print("Accords, alignement, navigation et export OK")


def check_pitch_alignment(page):
    # Read both cursor positions in a single animation frame, including
    # during playback. A staff border may shift a cursor by one CSS pixel.
    assert page.evaluate("""() => {
        const plot = document.querySelector('.pitch-plot').getBoundingClientRect()
        const staff = document.querySelector('.bars').getBoundingClientRect()
        const a = document.querySelector('.pitch-cursor').getBoundingClientRect()
        const b = document.querySelector('.measure.active .cursor').getBoundingClientRect()
        return Math.abs(a.x - b.x) < 1.2 && Math.abs(plot.x - staff.x) < 1 &&
            Math.abs(plot.width - staff.width) < 1 && plot.bottom <= staff.top
    }""")


def check_pitch(page):
    toggle = page.get_by_role('button', name='Courbe de hauteur')
    plot = page.locator('.pitch-plot')
    expect(toggle).to_have_attribute('aria-expanded', 'true')
    expect(page.locator('.pitch-cursor b')).to_have_attribute('data-midi', '74.9')
    expect(page.locator('.pitch-reading')).to_contain_text('00:22,83')
    check_pitch_alignment(page)
    toggle.click()
    expect(plot).not_to_be_visible()
    expect(toggle).to_have_attribute('aria-expanded', 'false')
    toggle.click()
    expect(plot).to_be_visible()
    check_pitch_alignment(page)
    # The first fret of bar 9 is positioned non-linearly to avoid collisions.
    # Seeking directly above it should still land at the same instant.
    fret = page.locator('.measure[data-bar="9"] .fret').first.bounding_box()
    area = plot.bounding_box()
    x = fret['x'] + fret['width'] / 2
    y = area['y'] + area['height'] / 2
    page.mouse.move(x, y)
    expect(page.locator('.pitch-hover')).to_be_visible()
    assert abs(position(page) - 22.83) < .02
    page.mouse.click(x, y)
    page.mouse.move(0, 0)
    assert abs(position(page) - 22.17) < .03, position(page)
    check_pitch_alignment(page)
    page.get_by_label('Position de lecture').fill('22.83')
    print("Courbe de hauteur, affichage, survol, recherche et alignement OK")


def check_offset(page):
    head = page.get_by_label('Position de lecture')
    earlier = page.get_by_label('Avancer la tablature de 50 ms')
    later = page.get_by_label('Retarder la tablature de 50 ms')
    reset = page.get_by_title('Réinitialiser le décalage')
    later.click()
    expect(reset).to_have_text('+50 ms')
    expect(page.locator('.pitch-reading')).to_contain_text('00:22,78')
    assert abs(position(page) - 22.83) < .02
    check_pitch_alignment(page)
    page.locator('.measure[data-bar="9"] .fret').first.click()
    assert abs(position(page) - 22.22) < .02
    page.keyboard.press('Shift+ArrowLeft')
    earlier.click()
    expect(reset).to_have_text('-50 ms')
    page.locator('.config').click()
    expect(page.get_by_label('Décalage des notes (ms)')).to_have_value('-50')
    page.keyboard.press('Escape')
    page.locator('.play').click()
    page.wait_for_function("() => document.querySelector('video').currentTime > 22.35")
    page.evaluate("""() => {
        const video = document.querySelector('video')
        for (const event of ['pause', 'seeking']) video.addEventListener(event, () => video.dataset.interrupted = event)
    }""")
    earlier.click()
    expect(reset).to_have_text('-100 ms')
    check_pitch_alignment(page)
    reset.click()
    expect(reset).to_have_text('0 ms')
    assert page.locator('video').evaluate('v => !v.paused && !v.dataset.interrupted')
    page.locator('.play').click()
    head.fill('22.83')
    print("Décalage pendant la lecture, navigation et remise à zéro OK")


def check_player(page):
    video = page.locator("video")
    head = page.get_by_label("Position de lecture")
    start = position(page)
    page.locator(".play").click()
    expect(page.locator(".play")).to_have_attribute("aria-label", "Pause")
    page.wait_for_function("(t) => document.querySelector('video').currentTime > t + .45", arg=start)
    check_pitch_alignment(page)
    page.locator(".play").click()
    assert abs(position(page) - video.evaluate("el => el.currentTime")) < .15
    page.get_by_label("Vitesse de lecture").select_option("0.5")
    assert video.evaluate("el => el.playbackRate") == 0.5
    page.locator('.measure[data-bar="9"] .fret').first.click()
    page.get_by_title("Mesure suivante (→)").click()
    expect(page.locator(".measure.active")).to_have_attribute("data-bar", "10")
    page.get_by_title("Mesure précédente (←)").click()
    expect(page.locator(".measure.active")).to_have_attribute("data-bar", "9")
    page.locator('.active .fret').first.click()
    expect(page.locator('.active .struck').first).to_be_visible()
    assert abs(position(page) - 22.17) < .02
    page.locator(".loop").click()
    page.locator('.active .fret').last.click()
    page.locator(".loop").click()
    expect(page.locator(".loop")).to_have_text("A – B")
    assert abs(position(page) - 22.17) < .02
    page.locator(".play").click()
    page.wait_for_function("() => document.querySelector('video').currentTime > 22.55")
    check_pitch_alignment(page)
    page.wait_for_function("() => document.querySelector('video').currentTime < 22.35", timeout=2500)
    page.locator(".play").click()
    page.locator(".loop").click()
    expect(page.locator(".loop")).to_have_text("Boucle")
    head.press('Home')
    expect(page.locator('.times span').first).to_have_text("00:00")
    page.get_by_title('Zoom avant').click()
    expect(page.locator('.zoom .mono')).to_have_text("125%")
    page.get_by_title('Page suivante').click()
    assert position(page) > 2
    page.get_by_role('switch').click()
    frozen = page.locator('.pages span').inner_text()
    page.get_by_title('Page suivante').click()
    assert page.locator('.pages span').inner_text() != frozen
    expect(page.locator('.pitch-cursor')).to_have_count(0)
    page.get_by_role('switch').click()
    assert page.locator('.pages span').inner_text() == frozen, (frozen, page.locator('.pages span').inner_text(), position(page))
    check_pitch_alignment(page)
    page.locator('.config').click()
    page.get_by_role('combobox', name='Accordage').select_option('1')
    page.get_by_label('Capodastre').select_option('2')
    page.get_by_label('Tempo (BPM)').fill('115')
    page.get_by_label('Décalage des notes (ms)').fill('-200')
    page.get_by_text('Appliquer').click()
    expect(page.get_by_title('Réinitialiser le décalage')).to_have_text('-200 ms')
    expect(page.locator('.config')).to_have_text("Drop D · Capo 2")
    expect(page.locator('.strings span').last).to_have_text('D')
    with page.expect_download() as download:
        page.locator('.export').click()
    assert "115 BPM" in download.value.path().read_text()
    print("Lecture, recherche, vitesse, boucle, navigation, réglages et export OK")


def wait_for_guitars(page):
    # A quiet introduction can produce no frets or pitch samples. Wait for
    # actual separation and the six guitar strings, independently of content.
    page.locator(".channels, .notice.error, .mixer [role=alert]").first.wait_for(timeout=240000)
    failures = page.locator(".notice.error, .mixer [role=alert]").all_inner_texts()
    assert not failures, failures
    expect(page.get_by_label("Piste de tablature")).to_have_value("guitar")
    expect(page.locator(".strings span")).to_have_count(6)


def check_import(page):
    page.get_by_label("Lien YouTube").fill('lien invalide')
    page.get_by_text("Transcrire", exact=True).click()
    expect(page.get_by_role("alert")).to_contain_text("lien YouTube valide")
    page.get_by_title('Effacer').click()
    page.locator('input[type=file]').set_input_files(Path(__file__).parents[1] / 'public/shimmer.webm')
    page.wait_for_selector("h1:text-is('shimmer')", timeout=240000)
    wait_for_guitars(page)
    expect(page.locator('.times span').first).to_have_text("00:00")
    page.locator(".play").click()
    page.wait_for_function("() => document.querySelector('video').currentTime > .6")
    page.locator(".play").click()
    print("Erreur de saisie et transcription d’un vrai fichier WebM OK")


def check_mixer(page):
    expect(page.get_by_label("Piste de tablature")).to_have_value("guitar")
    expect(page.locator(".expand-mix")).to_have_attribute("aria-expanded", "true")
    channels = page.get_by_role("group", name="Mixeur six pistes")
    expect(channels.locator(".instrument")).to_have_text(
        ["Guitare", "Voix", "Basse", "Batterie", "Piano", "Autres"])
    expect(channels.locator(".stem-wave input")).to_have_count(6)
    expect(page.locator("audio")).to_have_count(6)
    mute = page.get_by_title("Couper les guitares")
    expect(mute).to_be_enabled(timeout=20000)

    def original():
        page.wait_for_function("""() => !document.querySelector('video').muted &&
            [...document.querySelectorAll('audio')].every(e => e.paused)""")

    def mix(gains, playing=False):
        # Verify the actual sound sources, including muted channels kept in
        # sync for instant solo changes. Levels are relative to master volume.
        page.wait_for_function("""([gains, playing]) => {
            const video = document.querySelector('video')
            const tracks = [...document.querySelectorAll('audio')]
            return video.muted && video.paused !== playing && tracks.length === 6 &&
                tracks.every(e => {
                    const key = e.src.split('/').pop().split('.')[0]
                    return !e.error && e.paused !== playing && e.playbackRate === video.playbackRate &&
                        Math.abs(e.volume - video.volume * (gains[key] ?? 0)) < .001 &&
                        Math.abs(e.currentTime - video.currentTime) < .16
                })
        }""", arg=[gains, playing])

    original()
    mute.click()
    mix({"vocals": 1, "bass": 1, "drums": 1, "piano": 1, "other": 1})
    page.get_by_title("Écouter uniquement les guitares").click()
    mix({"guitar": 1})
    page.get_by_title("Écouter uniquement la basse").click()
    mix({"guitar": 1, "bass": 1})
    page.get_by_label("Volume · Basse").fill("40")
    levels = {"guitar": 1, "bass": .4}
    mix(levels)
    page.locator(".play").click()
    page.wait_for_function("() => document.querySelector('video').currentTime > 1.5")
    mix(levels, playing=True)
    page.get_by_label("Position sur la piste Batterie").fill("22")
    page.wait_for_function("() => document.querySelector('video').currentTime > 22.4")
    mix(levels, playing=True)
    page.get_by_label("Vitesse de lecture").select_option("0.5")
    mix(levels, playing=True)
    expand = page.locator(".expand-mix")
    expand.click()
    expect(channels).not_to_be_visible()
    expect(page.get_by_text("Isoler", exact=True)).to_be_visible()
    mix(levels, playing=True)
    expand.click()
    expect(channels).to_be_visible()
    expect(channels.locator(".solo[aria-pressed=true]")).to_have_count(2)
    expect(page.get_by_label("Volume · Basse")).to_have_value("40")
    page.locator(".play").click()
    mix(levels)
    page.get_by_title("Réinitialiser le mix").click()
    original()
    expect(page.get_by_label("Volume · Basse")).to_have_value("100")
    expect(channels.locator("[aria-pressed=true]")).to_have_count(0)
    print("Mixeur six pistes, mute, solos, gain, synchronisation, repli et retour au son original OK")


def check_lyrics(page):
    # Use the local practice clock and a simulated YouTube rejection. Neither
    # downloading a song nor running separation/recognition is necessary.
    root = Path(__file__).resolve().parents[1] / "src"
    score = json.loads((root / "demo.json").read_text())
    score["notes"] = json.loads((root / "demo-notes.json").read_text())
    score["pitch"] = json.loads((root / "demo-pitch.json").read_text())
    isolated = {**score, "bass": {
        "notes": [{"time": 4, "duration": 1, "midi": 28, "velocity": .9}],
        "pitch": {"step": .01, "values": [0] * 400 + [280] * 100 + [0] * 4300},
    }, "piano": {"notes": [
        {"time": 4, "duration": 1, "midi": midi, "velocity": .8} for midi in (60, 64, 67)
    ]}}
    lyrics = {"language": "fr", "lines": [
        {"start": 4, "end": 5.5, "text": "Ici ensemble", "words": [
            {"start": 4, "end": 4.5, "text": "Ici"},
            {"start": 4.5, "end": 5.5, "text": "ensemble"},
        ]},
        {"start": 12, "end": 13, "text": "Demain"},
    ]}
    app = (os.getenv("RIFFTAKE_URL") or os.getenv("RIFFLINE_URL", "http://127.0.0.1:5173/")).rstrip("/")
    jobs = []
    requests = []
    separating = {"processed": 10, "total": 48}

    def fixture(route):
        req = route.request
        if req.url == "https://www.youtube.com/iframe_api":
            return route.fulfill(content_type="application/javascript", body="""
                window.YT = {Player: class {
                    constructor(node, {events}) { setTimeout(() => events.onError({data: 150}), 0) }
                    destroy() {}
                }}
                window.onYouTubeIframeAPIReady()
            """)
        if not req.url.startswith(app + "/"):
            return route.abort()
        path = urlsplit(req.url).path
        if path == "/api/jobs" and req.method == "POST":
            job = "test-isolated" if req.post_data_json["isolate"] else "test-mix"
            jobs.append(job)
            return route.fulfill(status=202, json={"id": job})
        if path == "/api/jobs/test-mix" and req.method == "GET":
            return route.fulfill(json={"status": "done", "result": score})
        if path == "/api/jobs/test-isolated" and req.method == "GET":
            if separating:
                return route.fulfill(json={"status": "separating", "progress": separating})
            return route.fulfill(json={"status": "done", "result": isolated})
        if path == "/api/jobs/test-isolated/review" and req.method == "POST":
            return route.fulfill(json={
                "reference": "fixture", "token": "preview", "direct": True, "local": True, "frames": [],
                "audio": "data:audio/wav;base64,UklGRi4AAABXQVZFZm10IBAAAAABAAEAwF0AAIC7AAACABAAZGF0YQoAAAAAAAAAAAAAAAAA",
            })
        if path == "/api/jobs/test-isolated/review/preview/astra" and req.method == "POST":
            return route.fulfill(status=429, json={"detail": "Quota de test atteint."})
        if path == "/api/jobs/test-isolated/lyrics":
            requests.append((req.method, req.post_data_json))
            if req.method == "POST":
                return route.fulfill(status=202, json={"status": "queued"})
            if req.method == "GET":
                return route.fulfill(json={"status": "done", "result": lyrics})
        if path.startswith("/api/"):
            return route.abort()
        return route.continue_()

    page.route("**/*", fixture)
    page.set_viewport_size({"width": 1366, "height": 768})
    # Legacy links must open the isolated guitars, without briefly showing
    # the unseparated mix while the six tracks are being prepared.
    with page.expect_response("**/api/jobs/test-isolated"):
        page.goto(f"{app}/?v=lyricsTEST1&piste=mix&t=4.53")
    expect(page.locator(".tablature .fret, .tablature .pitch-plot")).to_have_count(0)
    meter = page.get_by_role("progressbar")
    expect(meter).to_have_attribute("value", "10")
    expect(meter).to_have_attribute("max", "48")
    expect(page.locator(".separation-status")).to_contain_text("00:10 / 00:48")
    separating = {"processed": 48, "total": 48, "encoded": 2}
    expect(meter).to_have_accessible_name("Encodage audio")
    expect(meter).to_have_attribute("value", "2")
    expect(meter).to_have_attribute("max", "7")
    separating = None
    expect(page.locator(".practice-mode")).to_be_visible()
    part = page.get_by_label("Piste de tablature")
    expect(part).to_have_value("guitar")
    options = part.locator("option").evaluate_all("items => items.map(o => o.value)")
    assert set(options) == {"guitar", "lead", "bass", "piano", "visual"}, options
    expect(page.locator(".strings span")).to_have_count(6)
    part.select_option("lead")
    expect(page.locator(".passages")).to_be_visible()
    review = page.get_by_role("button", name="Affiner avec Astra")
    expect(review).to_be_visible()
    part.select_option("bass")
    expect(page.locator(".strings span")).to_have_text(["G", "D", "A", "E"])
    expect(review).to_have_count(0)
    expect(page.locator(".fret")).to_have_text("0")
    expect(page.locator(".pitch-cursor b")).to_have_attribute("data-midi", "28")
    part.select_option("piano")
    keys = page.locator(".piano-roll .piano-note")
    expect(keys).to_have_count(3)
    expect(review).to_have_count(0)
    # A triad has three different pitch rows but one shared attack.
    assert keys.evaluate_all("""keys => {
        const rects = keys.map(key => key.getBoundingClientRect())
        return new Set(rects.map(r => r.y)).size === 3 && new Set(rects.map(r => r.x)).size === 1
    }""")
    part.select_option("guitar")
    expect(page.locator(".piano-roll")).to_have_count(0)
    expect(page.locator(".strings span")).to_have_count(6)
    assert abs(position(page) - 4.53) < .01
    print("Ancien lien mix, attente de séparation, guitares, basse et piano polyphonique OK")
    toggle = page.get_by_role("button", name="Paroles", exact=True)
    expect(toggle).to_have_attribute("aria-pressed", "false")
    assert not requests
    toggle.click()
    expect(toggle).to_have_attribute("aria-pressed", "true")
    line = page.locator(".lyrics-line")
    word = line.locator("[aria-current=true]")
    expect(word).to_have_text("ensemble")
    assert jobs == ["test-mix", "test-isolated"], jobs
    assert requests == [("POST", {}), ("GET", None)], requests

    # At 4.53 s a +50 ms delay moves the score back over the word boundary.
    page.get_by_label("Retarder la tablature de 50 ms").click()
    expect(word).to_have_text("Ici")
    assert abs(position(page) - 4.53) < .01
    line.get_by_text("ensemble", exact=True).click()
    assert abs(position(page) - 4.55) < .01
    expect(word).to_have_text("ensemble")
    page.get_by_label("Position de lecture").fill("7")
    expect(word).to_have_count(0)
    expect(line).to_contain_text("Demain")
    line.get_by_role("button").click()
    assert abs(position(page) - 12.05) < .01
    # A line without individual word times stays active for its whole duration.
    expect(word).to_have_text("Demain")
    toggle.click()
    expect(toggle).to_have_attribute("aria-pressed", "false")
    expect(line).not_to_be_visible()
    toggle.click()
    expect(word).to_have_text("Demain")
    assert requests == [("POST", {}), ("GET", None)], requests
    print("Paroles, suivi des mots, décalage, silence, navigation et masquage OK")

    # A simulated quota failure still permits a manual comparison. Changes
    # must stay in the preview until accepted and be reversible afterwards.
    page.get_by_label("Position de lecture").fill("4.53")
    first = page.locator('[data-bar="2"] .fret').first
    expect(first).to_have_attribute("data-tab", "11")
    review.click()
    dialog = page.get_by_role("dialog", name="Affiner avec Astra")
    expect(dialog.get_by_label("Mesure à vérifier")).to_have_value("2")
    dialog.get_by_text("Préparer l’extrait").click()
    dialog.get_by_text("Envoyer à Astra · API payante").click()
    expect(dialog.get_by_text("Quota de test atteint.")).to_be_visible()
    expect(dialog.get_by_role("link", name="Télécharger la mesure 2")).to_be_visible()
    answer = dialog.get_by_label("Réponse JSON de ChatGPT")
    compare = dialog.get_by_text("Comparer les notes")
    apply = dialog.get_by_text("Appliquer la correction")
    answer.fill(json.dumps({"reference": "stale", "summary": "", "changes": []}))
    compare.click()
    expect(dialog.get_by_text("Cette réponse ne correspond pas à la mesure sélectionnée.")).to_be_visible()
    expect(apply).to_have_count(0)
    answer.fill(json.dumps({"reference": "fixture", "summary": "Bend détecté.", "changes": [
        {"note": 1, "string": 4, "fret": 11, "gesture": "bend", "semitones": 2, "reason": "Montée continue."},
    ]}))
    compare.click()
    expect(dialog.get_by_text("Bend détecté.")).to_be_visible()
    expect(first).to_have_attribute("data-tab", "11")
    apply.click()
    expect(first).to_have_attribute("data-tab", "11b")
    page.get_by_text("Annuler les corrections").click()
    expect(first).to_have_attribute("data-tab", "11")
    print("Astra hors ligne, repli ZIP, validation de la mesure, correction et annulation OK")

    # Pasting a link shared by another tester must keep the current server.
    page.get_by_label("Lien YouTube").fill("http://rifftake.local:5173/?v=yTcsgxU9jsA&piste=bass&t=4.2")
    with page.expect_request(lambda r: r.url == app + "/api/jobs" and r.method == "POST") as imported:
        page.get_by_text("Transcrire", exact=True).click()
    assert imported.value.post_data_json["videoId"] == "yTcsgxU9jsA"
    expect(page.locator(".strings span")).to_have_text(["G", "D", "A", "E"])
    assert page.url.startswith(app + "/?v=yTcsgxU9jsA&")
    assert abs(position(page) - 4.2) < .01
    assert jobs == ["test-mix", "test-isolated"] * 2
    page.unroute("**/*", fixture)
    print("Import d’une adresse RiffTake avec piste et minutage OK")


def check_youtube(page):
    page.get_by_label('Lien YouTube').fill('https://youtu.be/MQPW9yAhIjc')
    page.get_by_text('Transcrire', exact=True).click()
    expect(page.locator('.embed iframe')).to_be_visible(timeout=240000)
    wait_for_guitars(page)
    expect(page.locator('.play')).to_be_enabled(timeout=20000)
    check_sync_help(page)
    page.locator('.play').click()
    page.wait_for_function("() => Number(document.querySelector('.waveform input').value) > 1", timeout=25000)
    before = position(page)
    page.get_by_role('button', name='Vue fractionnée', exact=True).click()
    expect(page.locator('.workspace.in-tab')).to_be_visible()
    assert len(page.context.pages) == 1
    page.wait_for_function("t => Number(document.querySelector('.waveform input').value) > t + .5", arg=before)
    assert page.evaluate("""() => document.querySelector('.embed iframe').getBoundingClientRect().right <=
        document.querySelector('.tablature').getBoundingClientRect().left""")
    page.get_by_role('button', name='Vue classique', exact=True).click()
    page.locator('.play').click()
    page.get_by_title('Page suivante').click()
    page.wait_for_timeout(1300)
    assert position(page) > 6
    expect(page.locator('.measure.active')).not_to_have_attribute('data-bar', '1')
    print("Vidéo YouTube, lecture et déplacement OK")


with sync_playwright() as pw:
    browser = pw.chromium.launch(headless=True, executable_path=os.getenv("CHROMIUM"))
    page = browser.new_page(viewport={"width": 1366, "height": 768})
    errors = []
    page.set_default_timeout(5000)
    page.on("pageerror", lambda exc: errors.append(str(exc)))
    page.goto(os.getenv("RIFFTAKE_URL") or os.getenv("RIFFLINE_URL", "http://127.0.0.1:5173/"), wait_until="networkidle")
    check_pitch(page)
    check_offset(page)
    check_player(page)
    check_import(page)
    if "--mixer" in sys.argv:
        check_mixer(page)
    if "--youtube" in sys.argv:
        check_youtube(page)
    page.locator('.brand').click()
    check_chords(page)
    for w in [1440, 1024, 900, 768, 600, 390, 360, 320]:
        page.set_viewport_size({"width": w, "height": 844})
        page.wait_for_timeout(100)
        assert page.evaluate("document.body.scrollWidth <= innerWidth"), w
        assert page.locator('.pitch-head').evaluate('el => el.scrollWidth <= el.clientWidth'), w
        check_pitch_alignment(page)
        assert page.locator('.measure.active').is_visible()
        assert page.locator('.strings span').count() == 6
        expect(page.get_by_role("button", name="Synchroniser YouTube")).to_be_visible()
    check_sync_help(page)
    page.locator('.config').click()
    assert page.locator('dialog').evaluate("e => e.scrollWidth <= e.clientWidth")
    page.keyboard.press('Escape')
    page.get_by_title('Aide et raccourcis').click()
    expect(page.get_by_role('dialog')).to_be_visible()
    page.keyboard.press('Escape')
    expect(page.get_by_role('dialog')).not_to_be_visible()
    check_lyrics(page)
    browser.close()
    assert not errors, errors
    print("Largeurs de 320 à 1440 px, aide et absence d’erreurs JS OK")
