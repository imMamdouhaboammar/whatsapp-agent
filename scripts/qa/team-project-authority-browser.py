"""Mutations only against the authenticated, disposable project fixture."""

import os
import sys
import tempfile
from urllib.parse import urlsplit

from playwright.sync_api import expect, sync_playwright


def ensure(condition: object, detail: object = "assertion failed") -> None:
    if not condition:
        raise AssertionError(detail)


def confirm(page, button, accept: bool = True) -> None:
    page.once("dialog", lambda d: d.accept() if accept else d.dismiss())
    button.click()


def verify_responsive_overflow(page, out_dir: str) -> None:
    for width in [1440, 390, 320]:
        page.set_viewport_size({"width": width, "height": 900 if width == 1440 else 740})
        for lang in ["en", "ar"]:
            page.locator(".wa-language-switch button").nth(0 if lang == "ar" else 1).click()
            for i in range(6):
                page.locator(".tc-nav button").nth(i).click()
                page.wait_for_timeout(150)
                result = page.locator(".tc-page").evaluate(
                    'e=>({overflow:document.documentElement.scrollWidth>innerWidth||e.scrollWidth>e.clientWidth+1,active:e.querySelector("[aria-current=page]")?.textContent})'
                )
                print("MATRIX", width, lang, i, result, flush=True)
                ensure(not result["overflow"], result)
            page.screenshot(
                path=os.path.join(out_dir, f"wa-team-authority-{width}-{lang}.jpg"),
                quality=50,
            )


def main() -> None:
    url = sys.argv[1].rstrip("/")
    parsed = urlsplit(url)
    ensure(
        parsed.scheme == "http" and parsed.hostname == "127.0.0.1" and parsed.port != 3000,
        f"Invalid QA URL: {url}",
    )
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
            == {"fixture": "team-executive-qa", "projectMode": True}
        )
        ensure(
            page.request.post(
                url + "/api/auth/session",
                headers={"Origin": url},
                data={"token": "local-team-qa-only"},
            ).ok
        )
        allowed = (
            "/api/team-coordinator/v1/approvals/",
            "/api/team-coordinator/v1/objectives/propose",
            "/api/team-coordinator/v1/libraries/",
            "/api/team-coordinator/v1/enrollment-requests",
        )
        page.route(
            "**/api/**",
            lambda r: (
                r.continue_()
                if r.request.method in ("GET", "HEAD", "OPTIONS")
                or any(r.request.url.startswith(url + x) for x in allowed)
                else r.abort()
            ),
        )
        page.goto(url + "/team", wait_until="domcontentloaded")
        project = page.locator(".tc-project-section")
        picker = page.get_by_label("Choose a project")
        expect(picker).to_be_visible()
        picker.select_option(index=1)

        def tab(name: str) -> None:
            page.locator(".tc-nav").get_by_role("button", name=name, exact=True).click()

        def receipts() -> dict[str, object]:
            return page.request.get(url + "/__team_qa_receipts").json()

        baseline = receipts()["outbox"]
        page.get_by_label("Project brief").fill("QA brief for review")
        page.get_by_role("button", name="Create draft").click()
        expect(page.get_by_text("QA draft review", exact=True)).to_be_visible()
        ensure(receipts()["outbox"] == baseline)

        tab("Team")
        expect(project.get_by_text("Active enrollment", exact=True)).to_be_visible()
        project.get_by_label("Enrollment name").fill("QA Pending person")
        project.get_by_label("Enrollment phone").fill("+12025550109")
        project.get_by_label("Enrollment role").fill("QA reviewer")
        project.get_by_role("button", name="Create enrollment request").click()
        expect(project.get_by_text("Pending consent", exact=True)).to_be_visible()
        confirm(page, project.get_by_role("button", name="Cancel request", exact=True))
        expect(project.get_by_text("Canceled", exact=True)).to_be_visible()
        expect(project.get_by_text("Active enrollment", exact=True)).to_be_visible()

        tab("Decisions")
        expect(project.get_by_text("QA approval 0", exact=True)).to_be_visible()
        expect(project.get_by_text("QA approval 1", exact=True)).to_be_visible()
        rows = project.locator("li").filter(has_text="QA approval")
        confirm(page, rows.first.get_by_role("button", name="Approve", exact=True), False)
        ensure(all(x["resolution"] is None for x in receipts()["approvals"]))
        confirm(page, rows.first.get_by_role("button", name="Approve", exact=True))
        expect(rows).to_have_count(1)
        confirm(page, rows.first.get_by_role("button", name="Reject", exact=True))
        expect(project.get_by_text("No pending approvals.", exact=True)).to_be_visible()
        ensure(sorted(x["resolution"] for x in receipts()["approvals"]) == ["approved", "rejected"])
        ensure(receipts()["outbox"] == baseline)

        tab("Settings")
        expect(project.get_by_text("QA memory rule", exact=True)).to_be_visible()
        confirm(page, project.get_by_role("button", name="Revoke", exact=True))
        expect(project.get_by_text("No active memory records.", exact=True)).to_be_visible()
        project.get_by_role("button", name="Playbooks", exact=True).click()
        expect(project.get_by_text("qa-playbook", exact=True)).to_be_visible()
        confirm(page, project.get_by_role("button", name="Revoke", exact=True))
        expect(project.get_by_text("No published playbooks yet.", exact=True)).to_be_visible()
        project.get_by_role("button", name="Rooms", exact=True).click()
        expect(project.get_by_text("120363000000001@g.us", exact=False)).to_be_visible()
        confirm(page, project.get_by_role("button", name="Reverify", exact=True))
        expect(project.get_by_text("Change recorded.", exact=True)).to_be_visible()
        confirm(page, project.get_by_role("button", name="Revoke", exact=True))
        expect(project.get_by_text("revoked", exact=False)).to_be_visible()
        expect(project.get_by_role("button", name="Revoke", exact=True)).to_be_disabled()
        print("PROJECT DRAFT, ENROLLMENT METADATA, APPROVAL/REJECTION, MEMORY, PLAYBOOK AND ROOM FIXTURE PASS")

        verify_responsive_overflow(page, out_dir)
        b.close()


if __name__ == "__main__":
    main()
