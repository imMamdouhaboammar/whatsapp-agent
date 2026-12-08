"""Run against the isolated fixture (not the live WhatsApp application)."""

import json
import os
import sys
import tempfile
from urllib.parse import urlsplit

from playwright.sync_api import expect, sync_playwright

TC_SUMMARY = ".tc-summary"
CEO_PHONE_LABEL = "CEO WhatsApp Number (with country code)"
NUDGE_CADENCE_LABEL = "Nudge Cadence (mins)"
SAVE_SCHEDULE_BTN = "Save Schedule"
SETTINGS_SAVED = "Settings saved."
ADD_MEMBER_BTN = "Add Member"


def ensure(condition: object, detail: object = "assertion failed") -> None:
    if not condition:
        raise AssertionError(detail)


def tab(page, name: str) -> None:
    page.locator(".tc-nav").get_by_role("button", name=name, exact=True).click()


def confirm(button, page, accept: bool = True) -> None:
    page.once("dialog", lambda d: d.accept() if accept else d.dismiss())
    button.click()


def success(page, text: str) -> None:
    expect(page.locator(".tc-executive").get_by_text(text, exact=True)).to_be_visible()


def verify_responsive_matrix(page, out_dir: str) -> None:
    script = (
        "e=>({overflow:document.documentElement.scrollWidth>innerWidth||e.scrollWidth>e.clientWidth+1,"
        "short:[...e.querySelectorAll('button,input:not([type=checkbox]),select')]"
        ".filter(b=>b.getBoundingClientRect().width&&b.getBoundingClientRect().height<43).length,"
        "unlabelled:[...e.querySelectorAll('input,select,textarea')]"
        ".filter(b=>b.getBoundingClientRect().width&&!b.labels.length&&!b.getAttribute('aria-label')).length,"
        "nav:[...e.querySelectorAll('.tc-nav button')].map(b=>{"
        "let t=[...b.childNodes].find(n=>n.nodeType===3&&n.textContent.trim());"
        "let r=document.createRange();r.selectNodeContents(t);"
        "return {lines:r.getClientRects().length,clipped:b.scrollWidth>b.clientWidth+1}})})"
    )
    for w, h in [(1440, 900), (390, 844), (320, 700)]:
        page.set_viewport_size({"width": w, "height": h})
        for lang in ["en", "ar"]:
            page.locator(".wa-language-switch button").nth(0 if lang == "ar" else 1).click()
            for i in range(6):
                page.locator(".tc-nav button").nth(i).click()
                result = page.locator(".tc-page").evaluate(script)
                print("MATRIX", w, lang, i, json.dumps(result), flush=True)
                ensure(
                    not result["overflow"]
                    and not result["short"]
                    and not result["unlabelled"]
                    and all(x["lines"] == 1 and not x["clipped"] for x in result["nav"]),
                    result,
                )
                if w != 320:
                    page.screenshot(
                        path=os.path.join(out_dir, f"wa-team-fixture-{w}-{lang}-{i}.jpg"),
                        quality=50,
                    )


def verify_settings_and_schedule(page, snapshot) -> None:
    tab(page, "Settings")
    page.get_by_label(CEO_PHONE_LABEL).fill("bad123")
    expect(page.get_by_role("button", name="Save Number")).to_be_disabled()
    page.get_by_label(CEO_PHONE_LABEL).fill("+12025550102")
    page.get_by_label(NUDGE_CADENCE_LABEL).fill("5, bad")
    expect(page.get_by_role("button", name=SAVE_SCHEDULE_BTN)).to_be_disabled()
    confirm(page.get_by_role("button", name="Direct Execute"), page, False)
    ensure(snapshot()["executionMode"] == "approval")
    confirm(page.get_by_role("button", name="Direct Execute"), page)
    success(page, SETTINGS_SAVED)
    ensure(snapshot()["executionMode"] == "direct")
    expect(page.get_by_label(CEO_PHONE_LABEL)).to_have_value("+12025550102")
    expect(page.get_by_label(NUDGE_CADENCE_LABEL)).to_have_value("5, bad")
    page.get_by_role("button", name="Approval Mode (Draft)").click()
    success(page, SETTINGS_SAVED)
    ensure(snapshot()["executionMode"] == "approval")
    page.get_by_role("button", name="Save Number").click()
    success(page, SETTINGS_SAVED)
    ensure(snapshot()["ceoPhone"] == "12025550102")
    page.get_by_label(NUDGE_CADENCE_LABEL).fill("30, 60")
    page.get_by_label("Daily Digest Times").fill("09:30, 17:00")
    page.get_by_label("Quiet hours start").fill("22")
    page.get_by_label("Quiet hours end").fill("8")
    page.get_by_label("Auto-Initiate Follow-Up").check()
    confirm(page.get_by_role("button", name=SAVE_SCHEDULE_BTN), page, False)
    ensure(not snapshot()["autoFollowUpEnabled"])
    confirm(page.get_by_role("button", name=SAVE_SCHEDULE_BTN), page)
    success(page, SETTINGS_SAVED)
    snap = snapshot()
    ensure(
        snap["nudgeIntervalsMinutes"] == [30, 60]
        and snap["digestTimes"] == ["09:30", "17:00"]
        and snap["autoFollowUpEnabled"]
    )


def verify_team_roster(page, snapshot) -> None:
    tab(page, "Team")
    page.get_by_label("Member name").fill("QA Added member")
    page.get_by_label("Role", exact=True).fill("Operations")
    page.get_by_label("Member phone").fill("abc12025550103")
    expect(page.get_by_role("button", name=ADD_MEMBER_BTN)).to_be_disabled()
    page.get_by_label("Member phone").fill("+12025550103")
    # A failed mutation must retain the input and never create a member.
    page.route(
        "**/api/team-coordinator/v1/executive/roster",
        lambda r: (
            r.fulfill(status=503, json={"error": "QA roster unavailable"})
            if r.request.method == "PUT"
            else r.continue_()
        ),
    )
    page.get_by_role("button", name=ADD_MEMBER_BTN).click()
    expect(page.get_by_role("alert")).to_have_text("QA roster unavailable")
    expect(page.get_by_label("Member name")).to_have_value("QA Added member")
    ensure(len(snapshot()["roster"]) == 1)
    page.unroute("**/api/team-coordinator/v1/executive/roster")
    page.get_by_role("button", name=ADD_MEMBER_BTN).click()
    success(page, "Team member saved.")
    ensure(len(snapshot()["roster"]) == 2)
    confirm(page.get_by_role("button", name="Remove QA Added member"), page, False)
    ensure(len(snapshot()["roster"]) == 2)
    confirm(page.get_by_role("button", name="Remove QA Added member"), page)
    success(page, "Member removed.")
    ensure(len(snapshot()["roster"]) == 1)


def verify_followups_and_conflicts(page, snapshot) -> None:
    tab(page, "Tasks")
    page.get_by_role("button", name="Snooze 24h").click()
    success(page, "Follow-up snoozed for 24 hours.")
    ensure(snapshot()["activeThreads"][0]["snoozedUntil"] > 0)
    expect(page.get_by_text("Snoozed until", exact=False)).to_be_visible()
    confirm(page.get_by_role("button", name="Done"), page, False)
    ensure(snapshot()["activeThreads"][0]["status"] == "active")
    confirm(page.get_by_role("button", name="Done"), page)
    success(page, "Follow-up completed.")
    ensure(snapshot()["activeThreads"][0]["status"] == "completed")

    tab(page, "Reports")
    expect(page.get_by_text("QA deliverable", exact=True)).to_be_visible()

    tab(page, "Decisions")
    confirm(page.get_by_role("button", name="A: Wait"), page, False)
    ensure(snapshot()["conflicts"][0]["status"] == "open")
    confirm(page.get_by_role("button", name="A: Wait"), page)
    success(page, "Resolution recorded.")
    ensure(snapshot()["conflicts"][0]["resolution"] == "Wait")


def main() -> None:
    url = sys.argv[1].rstrip("/")
    parsed = urlsplit(url)
    ensure(
        parsed.scheme == "http" and parsed.hostname == "127.0.0.1" and parsed.port != 3000,
        f"Invalid QA URL: {url}",
    )
    prefix = url + "/api/team-coordinator/v1/executive"
    out_dir = tempfile.gettempdir()

    with sync_playwright() as p:
        b = p.chromium.launch(
            executable_path="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
            headless=True,
        )
        page = b.new_page(viewport={"width": 1440, "height": 900})
        page.set_default_timeout(8000)
        ensure(
            page.request.get(url + "/__team_qa_fixture").json()
            == {"fixture": "team-executive-qa", "projectMode": False},
            "Refusing to mutate a non-fixture server",
        )
        page.route(
            "**/api/**",
            lambda r: (
                r.continue_()
                if r.request.method in ("GET", "HEAD", "OPTIONS")
                or r.request.url.startswith(prefix + "/")
                else r.abort()
            ),
        )
        page.goto(url + "/team", wait_until="domcontentloaded")
        expect(page.locator(TC_SUMMARY)).to_be_visible()

        def snapshot() -> dict[str, object]:
            return page.request.get(prefix + "/ceo-settings").json()

        verify_responsive_matrix(page, out_dir)
        page.set_viewport_size({"width": 1440, "height": 900})
        page.locator(".wa-language-switch button").nth(1).click()
        tab(page, "Overview")
        page.get_by_role("button", name="Refresh", exact=True).click()
        expect(page.locator(TC_SUMMARY)).to_be_visible()
        page.get_by_role("button", name="Retry access").click()
        expect(page.get_by_text("Project data is unavailable.", exact=False)).to_be_visible()

        verify_settings_and_schedule(page, snapshot)
        verify_team_roster(page, snapshot)
        verify_followups_and_conflicts(page, snapshot)

        tab(page, "Overview")
        expect(page.locator(f"{TC_SUMMARY} strong")).to_have_text(["0", "1", "1", "0"])
        page.route(
            "**/api/team-coordinator/v1/executive/ceo-settings",
            lambda r: r.fulfill(status=503, json={"error": "QA unavailable"}),
        )
        page.get_by_role("button", name="Refresh", exact=True).click()
        expect(page.get_by_text("Could not load executive data.", exact=True)).to_be_visible()
        expect(page.locator(TC_SUMMARY)).to_have_count(0)
        page.unroute("**/api/team-coordinator/v1/executive/ceo-settings")
        page.locator(".tc-executive").get_by_role("button", name="Retry", exact=True).click()
        expect(page.locator(f"{TC_SUMMARY} strong")).to_have_text(["0", "1", "1", "0"])
        page.get_by_role("button", name="Back to chats").click()
        expect(page.locator(".tc-page")).to_have_count(0)
        print("ALL EXECUTIVE FIXTURE INTERACTIONS PASSED", flush=True)
        b.close()


if __name__ == "__main__":
    main()
