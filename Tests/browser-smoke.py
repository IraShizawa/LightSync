"""End-to-end browser test of LightSync's own local test server.

Requires Python Playwright and a Chromium or Chrome executable. No external site,
credentials, device emulation claims, or screen-to-screen timing measurements.
"""
import json
import os
import re
import shutil
import subprocess
from pathlib import Path

from playwright.sync_api import sync_playwright, expect

ROOT = Path(__file__).resolve().parents[1]


def main():
    with subprocess.Popen(
        ["node", "Server/main.ts"], cwd=ROOT, env={**os.environ, "PORT": "0"},
        stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True
    ) as server:
        try:
            url = key = code = None
            for line in server.stdout:
                match = re.search(r"サーバーURL: (http://127\.0\.0\.1:\d+)", line)
                if match:
                    url = match[1]
                match = re.search(r"Studioキー（主催者専用）: (\S+)", line)
                if match:
                    key = match[1]
                match = re.search(r"イベントコード（観客用・6桁）: (\d{6})", line)
                if match:
                    code = match[1]
                if url and key and code:
                    break
            assert url and key and code, "Local test server startup failed"
            with sync_playwright() as p:
                executable = os.environ.get("LIGHTSYNC_CHROME") or shutil.which("google-chrome")
                browser = p.chromium.launch(executable_path=executable, headless=True)
                test(browser, url, key, code)
                browser.close()
        finally:
            server.terminate()
            server.wait(timeout=5)


def test(browser, url, key, code):
    errors = []
    studio_context = browser.new_context(viewport={"width": 1440, "height": 900})
    guest_context = browser.new_context(viewport={"width": 390, "height": 844}, is_mobile=True, has_touch=True)
    studio = studio_context.new_page()
    guest = guest_context.new_page()
    for page in (studio, guest):
        page.on("pageerror", lambda exc: errors.append(str(exc)))
        page.set_default_timeout(7000)

    studio.goto(url + "/studio.html")
    expect(studio.locator("#song-name")).to_have_value("サンプル曲")
    studio.locator("#event-name").fill("学生ライブ")
    studio.locator("#event-name").press("Tab")
    studio.locator("#song-name").fill("1曲目")
    studio.locator("#song-name").press("Tab")
    studio.locator("#play").click()
    expect(studio.locator("#preview-A")).not_to_have_css("background-color", "rgb(0, 0, 0)")
    studio.locator("#stop").click()
    expect(studio.locator("#preview-A")).to_have_css("background-color", "rgb(0, 0, 0)")
    studio.locator("#new-song").click()
    studio.locator("#song-name").fill("2曲目")
    studio.locator("#song-name").press("Tab")
    # Tap a tempo, preview a proposed value, and apply only on explicit confirmation.
    studio.locator("#bpm").fill("100")
    studio.locator("#bpm").press("Tab")
    expect(studio.locator("#tap-apply")).to_be_disabled()
    for i in range(4):
        studio.locator("#tap-tempo").click()
        if i < 3:
            studio.wait_for_timeout(500)
    expect(studio.locator("#tap-apply")).to_be_enabled()
    expect(studio.locator("#bpm")).to_have_value("100")
    measured = int(re.search(r"約 (\d+) BPM", studio.locator("#tap-result").inner_text())[1])
    assert 40 <= measured <= 240
    studio.locator("#tap-apply").click()
    expect(studio.locator("#bpm")).to_have_value(str(measured))
    expect(studio.locator("#tap-apply")).to_be_disabled()
    if measured != 100:
        studio.locator("#undo").click()
        expect(studio.locator("#bpm")).to_have_value("100")
    studio.locator("#bpm").fill("120")
    studio.locator("#bpm").press("Tab")
    # Author a single cue, drag it, resize, and undo/redo before using a worked example.
    studio.locator("#new-cue").click()
    expect(studio.locator("[data-cue]")).to_have_count(1)
    expect(studio.locator("#preview-A")).not_to_have_css("background-color", "rgb(0, 0, 0)")
    cue = studio.locator("[data-cue]").first
    cue.scroll_into_view_if_needed()
    box = cue.bounding_box()
    studio.mouse.move(box["x"] + 20, box["y"] + 20)
    studio.mouse.down()
    studio.mouse.move(box["x"] + 76, box["y"] + 20, steps=6)
    studio.mouse.up()
    expect(studio.locator("#cue-beat")).to_have_value("2")
    box = cue.bounding_box()
    studio.mouse.move(box["x"] + box["width"] - 5, box["y"] + 20)
    studio.mouse.down()
    studio.mouse.move(box["x"] + box["width"] + 23, box["y"] + 20, steps=5)
    studio.mouse.up()
    expect(studio.locator("#cue-length")).to_have_value("9")
    studio.locator("#undo").click()
    cue.click()
    expect(studio.locator("#cue-length")).to_have_value("8")
    studio.locator("#redo").click()
    cue.click()
    expect(studio.locator("#cue-length")).to_have_value("9")
    # Same two colors, two speeds; isolated replay begins at the cue start.
    studio.locator("#effect").select_option("gradient")
    expect(studio.locator("#color-label")).to_have_text("始まりの色")
    expect(studio.locator("#secondary-field")).to_be_visible()
    colors = [studio.locator("#" + name).input_value() for name in ("color", "secondary")]
    studio.locator("#cue-length").fill("4")
    studio.locator("#cue-length").press("Tab")
    expect(studio.locator("#replay-summary")).to_contain_text("4拍 = 2.00秒")
    studio.locator("#replay-cue").click()
    expect(studio.locator("#replay-cue")).to_have_text("選んだ演出を停止")
    studio.wait_for_function("Number(document.querySelector('#seek').value) >= 3")
    expect(studio.locator("#preview-A")).not_to_have_css("background-color", "rgb(0, 0, 0)")
    expect(studio.locator("#replay-cue")).to_have_text("選んだ演出を最初から試す")
    expect(studio.locator("#preview-A")).to_have_css("background-color", "rgb(0, 0, 0)")
    studio.locator("#cue-length").fill("8")
    studio.locator("#cue-length").press("Tab")
    expect(studio.locator("#replay-summary")).to_contain_text("8拍 = 4.00秒")
    assert colors == [studio.locator("#" + name).input_value() for name in ("color", "secondary")]
    studio.locator("#replay-cue").click()
    studio.wait_for_function("Number(document.querySelector('#seek').value) >= 6")
    expect(studio.locator("#replay-cue")).to_have_text("選んだ演出を停止")
    studio.locator("#replay-cue").click()
    expect(studio.locator("#preview-A")).to_have_css("background-color", "rgb(0, 0, 0)")
    studio.locator("#undo").click()
    expect(studio.locator("#cue-length")).to_have_value("4")
    studio.locator("#redo").click()
    expect(studio.locator("#cue-length")).to_have_value("8")
    studio.locator("#remove-cue").click()
    expect(studio.locator("[data-cue]")).to_have_count(0)
    studio.locator("#template").select_option("chorus")
    studio.locator("#insert-template").click()
    expect(studio.locator("[data-cue]")).to_have_count(2)
    if os.environ.get("LIGHTSYNC_EDITOR_SCREENSHOT"):
        studio.locator("#effect").select_option("gradient")
        studio.evaluate("window.scrollTo(0, 0)")
        studio.evaluate("document.fonts.ready")
        assert studio.locator("#preview-title").bounding_box()["y"] < 900, "Preview must be visible with the editor"
        color_box = studio.locator("#color").bounding_box()
        assert color_box["y"] + color_box["height"] <= 900, "Color control must be visible in the 1440x900 editor"
        secondary_box = studio.locator("#secondary").bounding_box()
        assert secondary_box["y"] + secondary_box["height"] <= 900, "Both gradient colors must be visible"
        studio.screenshot(path=os.environ["LIGHTSYNC_EDITOR_SCREENSHOT"], full_page=False, animations="disabled")
        studio.locator("#undo").click()
        expect(studio.locator("#effect")).to_have_value("wave")
    studio.reload()
    expect(studio.locator("#event-name")).to_have_value("学生ライブ")
    expect(studio.locator("#song-name")).to_have_value("2曲目")
    expect(studio.locator("[data-cue]")).to_have_count(2)
    # Download/restore the real portable show file; invalid and cancelled
    # imports must leave the existing show intact.
    with studio.expect_download() as result:
        studio.locator("#export").click()
    download = result.value
    assert download.suggested_filename == "lightsync-studio.json"
    exported = download.path().read_bytes()
    plan = json.loads(exported)
    assert set(plan) == {"version", "events", "activeEventId"}
    assert plan["version"] == 1 and len(exported) <= 4_000_000
    assert [s["name"] for s in plan["events"][0]["songs"]] == ["1曲目", "2曲目"]
    assert key.encode() not in exported
    def import_file(payload):
        studio.locator("#import-file").set_input_files({
            "name": "lightsync-studio.json", "mimeType": "application/json", "buffer": payload
        })
    studio.locator("#event-name").fill("別の公演")
    studio.locator("#event-name").press("Tab")
    invalid = json.loads(exported)
    invalid["events"][0]["songs"][0]["cues"][0]["target"] = "Z"
    import_file(json.dumps(invalid).encode())
    expect(studio.locator("#error")).to_be_visible()
    expect(studio.locator("#event-name")).to_have_value("別の公演")
    studio.once("dialog", lambda dialog: dialog.dismiss())
    import_file(exported)
    expect(studio.locator("#event-name")).to_have_value("別の公演")
    studio.once("dialog", lambda dialog: dialog.accept())
    import_file(exported)
    expect(studio.locator("#event-name")).to_have_value("学生ライブ")
    expect(studio.locator("#song-name")).to_have_value("2曲目")
    studio.reload()
    expect(studio.locator("#event-name")).to_have_value("学生ライブ")
    expect(studio.locator("[data-cue]")).to_have_count(2)
    studio.locator("#studio-key").fill(key)
    studio.locator("#live-connect").click()
    expect(studio.locator("#live-panel")).to_be_visible()
    studio.locator("#invite-group").select_option("B")
    invite = studio.locator("#invite-link").get_attribute("href")
    assert invite == f"{url}/?code={code}&group=B"
    expect(studio.locator("#invite-img")).to_be_visible()
    studio.wait_for_function("document.querySelector('#invite-img').complete && document.querySelector('#invite-img').naturalWidth > 0")
    guest.goto(invite)
    expect(guest.locator("#code")).to_have_value(code)
    expect(guest.locator("#group")).to_have_value("B")
    guest.get_by_role("button", name="参加する").click()
    expect(studio.locator("#live-state")).to_contain_text("客席 1 台")
    expect(studio.locator("#live-state")).to_contain_text("B 1")
    expect(guest.locator("#lamp")).to_have_class(re.compile(r"\bdark\b"))
    # A local cue replay must not send a light command to a connected guest.
    studio.locator("[data-cue]").first.click()
    studio.locator("#replay-cue").click()
    expect(studio.locator("#preview-B")).not_to_have_css("background-color", "rgb(0, 0, 0)")
    expect(guest.locator("#lamp")).to_have_class(re.compile(r"\bdark\b"))
    expect(studio.locator("#live-state")).to_contain_text("待機中")
    studio.locator("#replay-cue").click()
    studio.locator("#live-play").click()
    expect(studio.locator("#live-playing")).to_contain_text("2曲目")
    expect(guest.locator("body")).to_have_class(re.compile(r"\blit\b"))
    guest.locator("#light-view").click()
    expect(guest.locator("body")).to_have_class(re.compile(r"\blight-view\b"))
    expect(guest.locator("#light-view")).to_have_attribute("aria-pressed", "true")
    expect(guest.locator("#level")).to_be_hidden()
    expect(guest.locator("#mute")).to_be_visible()
    assert guest.locator("#lamp").bounding_box()["height"] >= 800
    guest.locator("#mute").click()
    expect(guest.locator("#lamp")).to_have_css("background-color", "rgb(0, 0, 0)")
    expect(guest.locator("#light-view")).to_have_text("操作を表示")
    guest.locator("#mute").click()
    expect(guest.locator("body")).to_have_class(re.compile(r"\blit\b"))
    guest.keyboard.press("Escape")
    expect(guest.locator("#level")).to_be_visible()
    expect(guest.locator("#light-view")).to_have_attribute("aria-pressed", "false")
    # The selected next song is not the currently running song.
    studio.locator("#live-previous").click()
    expect(studio.locator("#live-program")).to_contain_text("1曲目")
    expect(studio.locator("#live-playing")).to_contain_text("2曲目")
    guest.locator("#mute").click()
    expect(guest.locator("#lamp")).to_have_class(re.compile(r"\bdark\b"))
    guest.locator("#mute").click()
    expect(guest.locator("body")).to_have_class(re.compile(r"\blit\b"))
    guest.locator("#light-view").click()
    expect(guest.locator("#light-view")).to_have_attribute("aria-pressed", "true")
    studio.locator("#quick-blackout").click()
    expect(guest.locator("#light-view")).to_have_attribute("aria-pressed", "false")
    expect(guest.locator("#level")).to_be_visible()
    expect(guest.locator("#lamp")).to_have_class(re.compile(r"\bdark\b"))
    expect(studio.locator("#live-play")).to_be_disabled()
    expect(studio.locator("#live-manual")).to_be_disabled()
    studio.locator("#live-arm").click()
    expect(studio.locator("#live-state")).to_contain_text("待機中")
    expect(guest.locator("#lamp")).to_have_class(re.compile(r"\bdark\b"))
    studio.locator("#live-manual").click()
    expect(guest.locator("body")).to_have_class(re.compile(r"\blit\b"))
    # A separate real browser guest uses a real server connection through Playwright's
    # message route. Drop only server-to-guest messages, not Studio or the server.
    probe_context = browser.new_context(viewport={"width": 390, "height": 844}, is_mobile=True, has_touch=True)
    outage = {"blocked": False, "attempts": 0}
    def route_probe(client):
        outage["attempts"] += 1
        upstream = client.connect_to_server()
        def forward(message):
            if not outage["blocked"]:
                client.send(message)
        upstream.on_message(forward)
    probe_context.route_web_socket("**/live", route_probe)
    probe = probe_context.new_page()
    probe.set_default_timeout(7000)
    probe.on("pageerror", lambda exc: errors.append(str(exc)))
    probe.goto(invite)
    probe.get_by_role("button", name="参加する").click()
    expect(probe.locator("body")).to_have_class(re.compile(r"\blit\b"))
    probe.locator("#light-view").click()
    expect(probe.locator("#light-view")).to_have_attribute("aria-pressed", "true")
    outage["blocked"] = True
    expect(probe.locator("#lamp")).to_have_class(re.compile(r"\bdark\b"), timeout=2500)
    expect(probe.locator("#light-view")).to_have_attribute("aria-pressed", "false")
    # The first retry waits 600–1000ms after freshness expires. Stay blocked until
    # the second socket is observed, proving it did not reuse the old snapshot.
    for _ in range(50):
        if outage["attempts"] >= 2:
            break
        probe.wait_for_timeout(100)
    assert outage["attempts"] >= 2, "Audience did not automatically reconnect"
    expect(probe.locator("#lamp")).to_have_class(re.compile(r"\bdark\b"))
    expect(guest.locator("body")).to_have_class(re.compile(r"\blit\b"))
    outage["blocked"] = False
    expect(probe.locator("body")).to_have_class(re.compile(r"\blit\b"))
    probe_context.close()
    expect(studio.locator("#live-state")).to_contain_text("客席 1 台")
    guest.locator("#exit").click()
    expect(studio.locator("#live-state")).to_contain_text("客席 0 台")
    guest.get_by_role("button", name="参加する").click()
    expect(guest.locator("body")).to_have_class(re.compile(r"\blit\b"))
    guest.locator("#light-view").click()
    expect(guest.locator("#light-view")).to_have_attribute("aria-pressed", "true")
    studio.locator("#live-disconnect").click()
    expect(guest.locator("#lamp")).to_have_class(re.compile(r"\bdark\b"))
    expect(guest.locator("#light-view")).to_have_attribute("aria-pressed", "false")
    expect(guest.locator("#exit")).to_be_visible()
    expect(guest.locator("#light-view")).to_be_disabled()
    assert not errors, f"Browser script errors: {errors}"
    # This checks CSS viewport overflow, not UI quality on physical devices.
    for page in (studio, guest):
        assert page.evaluate("document.documentElement.scrollWidth <= innerWidth + 1"), "Horizontal page overflow"
    print("PASS: real Chromium authoring, offline preview, persistence, JSON export/import and rejection, group QR/link, scheduled light, setlist separation, mute, emergency latch, stale-state blackout plus automatic reconnect, and disconnect.")
    guest_context.close()
    studio_context.close()


if __name__ == "__main__":
    main()
