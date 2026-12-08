"""Read-only pagination check against synthetic --many fixture."""

import sys
from urllib.parse import urlsplit

from playwright.sync_api import expect, sync_playwright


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
        ensure(
            page.request.get(url + "/__team_qa_fixture").json()
            == {"fixture": "team-executive-qa", "projectMode": False}
        )
        page.route(
            "**/api/**",
            lambda r: r.continue_() if r.request.method in ("GET", "HEAD", "OPTIONS") else r.abort(),
        )
        page.goto(url + "/team", wait_until="domcontentloaded")
        for name, selector in [
            ("Tasks", ".tc-followup-list > li"),
            ("Decisions", ".tc-executive .tc-section ul > li"),
        ]:
            page.locator(".tc-nav").get_by_role("button", name=name, exact=True).click()
            rows = page.locator(selector)
            expect(rows).to_have_count(20)
            first = rows.all_text_contents()
            page.locator(".tc-executive").get_by_role("button", name="Next", exact=True).click()
            expect(rows).to_have_count(4)
            page.locator(".tc-executive").get_by_role("button", name="Previous", exact=True).click()
            expect(rows).to_have_count(20)
            ensure(rows.all_text_contents() == first)
        print("EXECUTIVE FOLLOW-UP AND CONFLICT PAGINATION PASS")
        b.close()


if __name__ == "__main__":
    main()
