"""Real Chromium + production composition with only the external WhatsApp socket mocked."""

import os
import re
import sys
from urllib.parse import urlsplit

from playwright.sync_api import expect, sync_playwright

QA_PROJECT = "QA authorization"
OBJECTIVE_SCOPE = "Objective scope"
AUTH_EDITOR = ".tc-auth-editor"
INSPECT_ELIGIBILITY = "Inspect eligibility"


def ensure(condition: object, detail: object = "assertion failed") -> None:
    if not condition:
        raise AssertionError(detail)


def main() -> None:
    url = sys.argv[1].rstrip("/")
    parsed = urlsplit(url)
    ensure(
        parsed.scheme == "http"
        and parsed.hostname == "127.0.0.1"
        and parsed.port != 3000
        and not parsed.path,
        f"Invalid QA URL: {url}",
    )

    with sync_playwright() as p:
        chrome_path = (
            os.environ.get("CHROME_PATH")
            or "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
        )
        launch_opts: dict[str, object] = {"headless": True}
        if os.path.exists(chrome_path):
            launch_opts["executable_path"] = chrome_path
        browser = p.chromium.launch(**launch_opts)
        page = browser.new_page(viewport={"width": 1440, "height": 900})
        page.set_default_timeout(12000)

        marker = page.request.get(url + "/__team_auth_fixture").json()
        ensure(marker["fixture"] == "tc-auth-browser-qa", marker)
        hdr = {"x-qa-token": marker["token"]}

        def fixture(
            path: str, data: dict[str, object] | None = None
        ) -> dict[str, object]:
            response = page.request.post(
                url + "/__team_auth_fixture/" + path, headers=hdr, data=data
            )
            ensure(response.ok, (path, response.status))
            return response.json()

        base = "/api/team-coordinator/v1/"
        allowed = ["/api/auth/session"] + [
            base + suffix
            for suffix in [
                "host/setup",
                "host/projects",
                "host/transport/bind",
                "host/policy",
                "host/consent/challenge",
                "enrollment-requests",
                "grants",
            ]
        ]

        def route(req_route) -> None:
            path = urlsplit(req_route.request.url).path
            if req_route.request.method in ("GET", "HEAD", "OPTIONS") or (
                req_route.request.method == "POST"
                and (
                    path in allowed
                    or re.fullmatch(base + "grants/[0-9a-f-]+/revoke", path)
                )
            ):
                req_route.continue_()
            else:
                req_route.abort()

        page.route("**/api/**", route)
        errors: list[str] = []
        page.on("pageerror", lambda err: errors.append(str(err)))
        cdp = page.context.new_cdp_session(page)
        cdp.send("Performance.enable")

        def login() -> None:
            page.goto(url + "/team", wait_until="domcontentloaded")
            page.locator("#wa-owner-token").fill(marker["token"])
            page.locator(".wa-owner-submit").click()
            expect(page.locator(".tc-nav")).to_be_visible()
            page.locator(".wa-language-switch button").nth(1).click()

        def confirm(button: str) -> None:
            page.once("dialog", lambda dialog: dialog.accept())
            page.get_by_role("button", name=button, exact=True).click()

        def select_team() -> None:
            picker = page.get_by_label("Choose a project")
            expect(picker.locator("option", has_text=QA_PROJECT)).to_have_count(1)
            picker.select_option(label=QA_PROJECT)
            page.locator(".tc-nav").get_by_role(
                "button", name="Team", exact=True
            ).click()
            expect(page.get_by_label("Enrollment name")).to_be_visible()

        def refresh_grants() -> None:
            page.get_by_role("button", name="Refresh grants", exact=True).click()

        login()
        page.get_by_role("button", name="Set up workspace").click()
        expect(page.get_by_text("Workspace setup saved.", exact=False)).to_be_visible()
        fixture("restart")
        page.context.clear_cookies()
        login()

        page.get_by_label("Project name").fill(QA_PROJECT)
        page.get_by_role("button", name="Create a project").click()
        expect(page.get_by_text("Project created.", exact=True)).to_be_visible()
        select_team()
        fixture("connect")
        refresh_grants()
        confirm("Bind WhatsApp account")
        expect(
            page.get_by_role("button", name="Initialize shadow policy")
        ).to_be_visible()
        confirm("Initialize shadow policy")
        expect(
            page.get_by_text("Shadow grant management ready.", exact=False)
        ).to_be_visible()

        page.get_by_label("Enrollment name").fill("QA member")
        page.get_by_label("Enrollment phone").fill("+12025550123")
        page.get_by_label("Enrollment role").fill("QA")
        page.get_by_role("button", name="Create enrollment request").click()
        expect(page.get_by_text("Pending consent", exact=True)).to_be_visible()

        confirm("Consent challenge")
        expect(
            page.get_by_text("Ask the participant to send TC-ID", exact=False)
        ).to_be_visible()
        fixture("event", {"text": "TC-ID"})
        confirm("Consent challenge")
        command = page.get_by_label("Consent command").input_value()
        ensure(re.fullmatch("TC-CONSENT [0-9a-f]{64} GRANT", command), command)
        fixture("event", {"text": command})
        page.get_by_role("button", name="Refresh requests").click()
        expect(page.get_by_text("Enrolled", exact=True)).to_be_visible()

        objective = str(fixture("objective")["objectiveId"])
        refresh_grants()
        expect(
            page.get_by_label(OBJECTIVE_SCOPE).locator("option", has_text=objective)
        ).to_have_count(1)
        page.get_by_label(OBJECTIVE_SCOPE).select_option(objective)
        page.locator(AUTH_EDITOR).get_by_label("QA member", exact=True).check()
        page.locator(AUTH_EDITOR).get_by_label("ask", exact=True).check()
        page.get_by_label("Purpose", exact=True).fill("qa")
        page.get_by_role("button", name="Create grant", exact=True).click()
        expect(page.get_by_text("Grant created.", exact=True)).to_be_visible()

        card = (
            page.locator(".tc-auth-record")
            .filter(has_text="qa")
            .filter(has=page.get_by_role("button", name=INSPECT_ELIGIBILITY))
        )
        expect(card).to_have_count(1)
        card.get_by_role("button", name=INSPECT_ELIGIBILITY).click()
        expect(
            card.get_by_text("Execution denied: Live effects disabled")
        ).to_be_visible()

        card.get_by_role("button", name="Edit", exact=True).click()
        page.get_by_label("Maximum actions").fill("7")
        page.get_by_role("button", name="Save revision").click()
        expect(page.get_by_text("Grant revised.")).to_be_visible()
        card.get_by_role("button", name="History").click()
        expect(card.get_by_text("Revision history")).to_be_visible()
        expect(card.locator("li")).to_have_count(2)

        data = page.request.get(url + "/__team_auth_fixture/verify", headers=hdr).json()
        fixture("event", {"text": "TC-REVOKE " + data["requests"][0]["enrollment_id"]})
        card.get_by_role("button", name=INSPECT_ELIGIBILITY).click()
        expect(card.get_by_text("Execution denied: Consent revoked")).to_be_visible()

        fixture("restart")
        page.context.clear_cookies()
        login()
        fixture("connect")
        select_team()
        expect(page.get_by_text("Canceled", exact=True)).to_be_visible()
        page.get_by_label(OBJECTIVE_SCOPE).select_option(objective)
        card.get_by_role("button", name=INSPECT_ELIGIBILITY).click()
        expect(card.get_by_text("Execution denied: Consent revoked")).to_be_visible()

        page.once("dialog", lambda dialog: dialog.accept())
        card.get_by_role("button", name="Revoke grant").click()
        expect(page.get_by_text("Grant revoked.", exact=True)).to_be_visible()
        card.get_by_role("button", name=INSPECT_ELIGIBILITY).click()
        expect(card.get_by_text("Execution denied: Grant revoked")).to_be_visible()

        data = page.request.get(url + "/__team_auth_fixture/verify", headers=hdr).json()
        ensure(
            data["evidence"] == {"n": 2}
            and data["sends"] == 0
            and data["outbox"] == {"n": 0}
            and data["enrollments"][-1]["active"] == 0
            and data["grants"][-1] == {"revision": 3, "revoked": True},
            data,
        )
        print("AUTH_LIFECYCLE_BROWSER_PASS", flush=True)

        count = 0
        for lang in ["en", "ar"]:
            if lang == "ar":
                page.locator(".wa-language-switch button").nth(0).click()
            for width in [1920, 1440, 1024, 768, 390, 320]:
                page.set_viewport_size({"width": width, "height": 900})
                editor = page.locator(AUTH_EDITOR)
                expect(editor).to_be_visible()
                ensure(
                    editor.evaluate("(e)=>e.scrollWidth<=e.clientWidth+1"),
                    (lang, width),
                )
                ensure(
                    editor.locator("button:visible").evaluate_all(
                        "(els)=>els.every(e=>e.getBoundingClientRect().height>=44)"
                    ),
                    (lang, width, "target height"),
                )
                count += 1

        print("RESPONSIVE_CASES=" + str(count), flush=True)
        print(
            "CDP_METRICS=" + str(len(cdp.send("Performance.getMetrics")["metrics"])),
            flush=True,
        )
        print("PAGE_ERRORS=" + str(errors), flush=True)
        print("DB_EVIDENCE=" + str(data), flush=True)
        ensure(not errors, errors)
        browser.close()


if __name__ == "__main__":
    main()
