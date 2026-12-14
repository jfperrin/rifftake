"""Lancer sur l’application déjà démarrée. Ajouter --youtube pour le test en ligne."""
import os
import sys
from pathlib import Path

from playwright.sync_api import expect, sync_playwright


def position(page):
    return float(page.get_by_label("Position de lecture").input_value())


def check_player(page):
    video = page.locator("video")
    head = page.get_by_label("Position de lecture")
    start = position(page)
    page.locator(".play").click()
    expect(page.locator(".play")).to_have_attribute("aria-label", "Pause")
    page.wait_for_function("(t) => document.querySelector('video').currentTime > t + .45", arg=start)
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
    page.get_by_role('switch').click()
    assert page.locator('.pages span').inner_text() == frozen, (frozen, page.locator('.pages span').inner_text(), position(page))
    page.locator('.config').click()
    page.get_by_role('combobox', name='Accordage').select_option('1')
    page.get_by_label('Capodastre').select_option('2')
    page.get_by_label('Tempo (BPM)').fill('115')
    page.get_by_label('Décalage des notes (ms)').fill('-200')
    page.get_by_text('Appliquer').click()
    expect(page.locator('.config')).to_have_text("Drop D · Capo 2")
    expect(page.locator('.strings span').last).to_have_text('D')
    with page.expect_download() as download:
        page.locator('.export').click()
    assert "115 BPM" in download.value.path().read_text()
    print("Lecture, recherche, vitesse, boucle, navigation, réglages et export OK")


def check_import(page):
    page.get_by_label("Lien YouTube").fill('lien invalide')
    page.get_by_text("Transcrire", exact=True).click()
    expect(page.get_by_role("alert")).to_contain_text("lien YouTube valide")
    page.get_by_title('Effacer').click()
    page.locator('input[type=file]').set_input_files(Path(__file__).parents[1] / 'public/shimmer.webm')
    page.wait_for_selector("h1:text-is('shimmer')", timeout=30000)
    expect(page.locator('.fret').first).to_be_visible()
    expect(page.locator('.times span').first).to_have_text("00:00")
    page.locator(".play").click()
    page.wait_for_function("() => document.querySelector('video').currentTime > .6")
    page.locator(".play").click()
    print("Erreur de saisie et transcription d’un vrai fichier WebM OK")


def check_youtube(page):
    page.get_by_label('Lien YouTube').fill('https://youtu.be/MQPW9yAhIjc')
    page.get_by_text('Transcrire', exact=True).click()
    expect(page.locator('.embed iframe')).to_be_visible(timeout=145000)
    expect(page.locator('.play')).to_be_enabled(timeout=20000)
    expect(page.locator('.fret').first).to_be_visible()
    page.locator('.play').click()
    page.wait_for_function("() => Number(document.querySelector('.waveform input').value) > 1", timeout=25000)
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
    page.goto(os.getenv("RIFFLINE_URL", "http://127.0.0.1:5173/"), wait_until="networkidle")
    check_player(page)
    check_import(page)
    if "--youtube" in sys.argv:
        check_youtube(page)
    page.locator('.brand').click()
    for w in [1440, 1024, 900, 768, 600, 390, 360, 320]:
        page.set_viewport_size({"width": w, "height": 844})
        page.wait_for_timeout(100)
        assert page.evaluate("document.body.scrollWidth <= innerWidth"), w
        assert page.locator('.measure.active').is_visible()
        assert page.locator('.strings span').count() == 6
    page.locator('.config').click()
    assert page.locator('dialog').evaluate("e => e.scrollWidth <= e.clientWidth")
    page.keyboard.press('Escape')
    page.get_by_title('Aide et raccourcis').click()
    expect(page.get_by_role('dialog')).to_be_visible()
    page.keyboard.press('Escape')
    expect(page.get_by_role('dialog')).not_to_be_visible()
    browser.close()
    assert not errors, errors
    print("Largeurs de 320 à 1440 px, aide et absence d’erreurs JS OK")
