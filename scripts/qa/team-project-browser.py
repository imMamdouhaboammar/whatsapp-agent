"""Read-only QA against synthetic, owner-scoped project fixture."""

import sys
from urllib.parse import parse_qsl, urlencode, urlsplit, urlunsplit

from playwright.sync_api import expect, sync_playwright

PROJECT_SECTION = ".tc-project-section"
TASK_CREATED_EVENT = "task.created"


def ensure(condition: object, detail: object = "assertion failed") -> None:
    if not condition:
        raise AssertionError(detail)


def main() -> None:
    url = sys.argv[1].rstrip("/")
    parsed = urlsplit(url)
    ensure(
        parsed.scheme == "http" and parsed.hostname == "127.0.0.1" and parsed.port != 3000,
        f"Invalid QA URL: {url}",
    )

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
        page.route(
            "**/api/**",
            lambda r: r.continue_() if r.request.method in ("GET", "HEAD", "OPTIONS") else r.abort(),
        )
        page.goto(url + "/team", wait_until="domcontentloaded")
        page.locator(".tc-nav").get_by_role("button", name="Tasks", exact=True).click()
        picker = page.get_by_label("Choose a project")
        expect(picker).to_be_visible()
        picker.select_option(index=1)
        rows = page.locator(f"{PROJECT_SECTION} tbody tr")
        expect(rows).to_have_count(20)
        page.get_by_role("button", name="Overdue", exact=True).click()
        expect(page.get_by_text("No matching tasks.")).to_be_visible()
        page.get_by_role("button", name="Unknown", exact=True).click()
        expect(rows).to_have_count(20)
        page.get_by_role("button", name="Blocked", exact=True).click()
        expect(page.get_by_text("No matching tasks.")).to_be_visible()
        page.locator(PROJECT_SECTION).get_by_role("button", name="All", exact=True).click()
        page.route(
            "**/api/team-coordinator/v1/tasks/*?*",
            lambda r: r.fulfill(status=503, json={"error": "QA unavailable"}),
        )
        rows.first.get_by_role("button").click()
        expect(page.get_by_text("Task details unavailable.", exact=False)).to_be_visible()
        page.unroute("**/api/team-coordinator/v1/tasks/*?*")
        page.get_by_role("button", name="Retry details").click()
        expect(page.get_by_text("Recorded Evidence", exact=True)).to_be_visible()
        expect(page.get_by_text(TASK_CREATED_EVENT, exact=False)).to_be_visible()
        page.locator(PROJECT_SECTION).get_by_role("button", name="Close", exact=True).click()
        expect(page.get_by_text("Recorded Evidence", exact=True)).to_have_count(0)
        page.locator(PROJECT_SECTION).get_by_role("button", name="Next task page", exact=True).click()
        expect(rows).to_have_count(1)
        page.locator(PROJECT_SECTION).get_by_role("button", name="First task page", exact=True).click()
        expect(rows).to_have_count(20)

        # Exercise real cursor navigation with a one-event page size to force pagination.
        def limit_timeline(route) -> None:
            parts = urlsplit(route.request.url)
            q = dict(parse_qsl(parts.query))
            q["limit"] = "1"
            route.continue_(
                url=urlunsplit((parts.scheme, parts.netloc, parts.path, urlencode(q), parts.fragment))
            )

        page.route("**/api/team-coordinator/v1/tasks/*/timeline?*", limit_timeline)
        assigned = rows.filter(has_text="assigned")
        if assigned.count() == 0:
            page.locator(PROJECT_SECTION).get_by_role("button", name="Next task page", exact=True).click()
            expect(rows).to_have_count(1)
        assigned.first.get_by_role("button").click()
        expect(page.get_by_text(TASK_CREATED_EVENT, exact=False)).to_be_visible()
        page.get_by_role("button", name="Next timeline page").click()
        expect(page.get_by_text("task.assigned", exact=False)).to_be_visible()
        expect(page.get_by_text("Timeline page 2", exact=True)).to_be_visible()
        page.get_by_role("button", name="First timeline page").click()
        expect(page.get_by_text(TASK_CREATED_EVENT, exact=False)).to_be_visible()
        page.unroute("**/api/team-coordinator/v1/tasks/*/timeline?*")
        print("TIMELINE CURSOR PASS")

        page.locator(".tc-nav").get_by_role("button", name="Reports", exact=True).click()
        expect(page.get_by_text("Evidence Digest", exact=True)).to_be_visible()
        page.get_by_role("button", name="Next report page", exact=True).click()
        expect(page.get_by_text("Page 2", exact=True)).to_be_visible()
        page.get_by_role("button", name="First report page", exact=True).click()
        expect(page.get_by_text("Page 1", exact=True)).to_be_visible()
        print("PROJECT PAGINATION AND DETAIL PASS")
        b.close()


if __name__ == "__main__":
    main()
