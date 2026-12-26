"""Run from the repository root after npm run build with Python Playwright and Chromium.

Set CHROME_PATH to use an installed Chrome. No running server, API key or user profile.
"""
import json
import mimetypes
import os
import re
from pathlib import Path
from urllib.parse import urlsplit

from playwright.sync_api import expect, sync_playwright

ORIGIN = "https://proofdeck.test"
DIST = Path("site-dist").resolve()
config = json.loads(Path("vercel.json").read_text(encoding="utf-8"))
routes = {rule["source"]: rule["destination"] for rule in config["rewrites"]}
routes["/"] = "/index.html"
headers = {item["key"]: item["value"] for item in config["headers"][0]["headers"]}
for suffix in [".js", ".mjs"]:
    mimetypes.add_type("text/javascript", suffix)
mimetypes.add_type("text/css", ".css")
errors = []


def serve(route):
    request = route.request
    path = urlsplit(request.url).path
    target = (DIST / routes.get(path, path).lstrip("/")).resolve()
    if (request.method != "GET" or not request.url.startswith(ORIGIN + "/")
            or not target.is_relative_to(DIST) or not target.is_file()):
        errors.append((request.method, path))
        route.abort()
        return
    route.fulfill(path=target, headers=headers,
                  content_type=mimetypes.guess_type(target)[0] or "application/octet-stream")


def layout(page):
    assert page.evaluate("document.documentElement.scrollWidth <= innerWidth + 1"), page.url
    expect(page.locator('main [role="alert"]:visible')).to_have_count(0)


def run_case(browser, zh, width):
    context = browser.new_context(viewport={"width": width, "height": 844},
                                  locale="zh-HK" if zh else "en-GB",
                                  reduced_motion="reduce" if width < 500 else "no-preference")
    context.route("**/*", serve)
    page = context.new_page()
    page.on("pageerror", lambda exc: errors.append(str(exc)))
    page.set_default_timeout(10000)
    lang = "zh" if zh else "en"
    case = "cn" if zh else "uk"
    company = "Chengchuan" if zh else "Brackenfield"
    page.goto(ORIGIN + "/")
    expect(page.locator(".site-case")).to_be_visible()
    expect(page.locator(".triage-row")).to_contain_text(company)
    expect(page.locator(".triage-row input[type=checkbox]")).to_have_count(0)
    layout(page)
    page.locator(".site-actions button").click()
    dd = page.locator(".review-check")
    ic = page.locator(".memo-finding")
    expect(dd).to_be_visible()
    expect(dd).to_contain_text("300,000" if zh else "£300k")
    page.locator(".proof-to-memo:visible").first.click()
    expect(ic).to_be_visible()
    page.locator(".jump-proof:visible").first.click()
    expect(dd).to_be_visible()
    for key in ("4", "3") * 5:
        page.keyboard.press(key)
        expect(page.locator(".deal-nav [aria-current=page]")).to_have_attribute("aria-keyshortcuts", key)
        expect(ic if key == "4" else dd).to_be_visible()
        expect(dd if key == "4" else ic).to_be_hidden()
    page.locator('.deal-nav [aria-keyshortcuts="4"]').click()
    page.locator(".site-language").click()
    expect(ic).to_be_visible()
    expect(page.locator("html")).to_have_attribute("lang", "en" if zh else "zh-CN")
    assert "sample=" + case in page.url and "tab=ic" in page.url
    expect(page.locator(".workspace")).to_contain_text(company)
    layout(page)
    page.locator(".site-language").click()
    for key, selector in [("1", ".brief-next"), ("2", ".source-toolbar")]:
        page.locator(f'.deal-nav [aria-keyshortcuts="{key}"]').click()
        expect(page.locator(selector).first).to_be_visible()
        layout(page)
    page.locator("button.ws-analyze").click()
    page.locator(".copilot-chip:visible").first.click()
    page.locator(".analyst-source").first.click()
    expect(page.locator(".evidence-dialog a").first).to_have_attribute("href", re.compile("/cases/" + company))
    page.keyboard.press("Escape")
    page.goto(ORIGIN + "/demo")
    page.locator(".desk-return").click()
    expect(page.locator(".site-case")).to_be_visible()
    page.reload()
    expect(page.locator(".site-case")).to_be_visible()

    page.goto(ORIGIN + "/review?lang=" + lang)
    layout(page)
    if width < 500:
        page.locator(".pf-try").click()
    else:
        page.locator("input[type=file]").set_input_files(
            [Path("examples") / f"{company}-{kind}.pdf" for kind in ["Seed", "Finance"]])
    question = page.locator("article textarea")
    expect(question).to_be_visible(timeout=20000)
    for value in ("1,200,000", "900,000"):
        expect(page.locator("article").first).to_contain_text(value)
    question.fill("Reconcile signed orders")
    page.locator("article button").first.click()
    page.locator(".pf-memo textarea").fill("核对后再上会")
    page.locator(".site-language").click()
    expect(page.locator(".pf-memo textarea")).to_have_value("核对后再上会")
    with page.expect_download() as transfer:
        page.locator(".pf-memo button").click()
    exported = transfer.value.path().read_text(encoding="utf-8")
    for text in ("Reconcile signed orders", "核对后再上会", company + "-Finance.pdf", company + "-Seed.pdf"):
        assert text in exported, text
    layout(page)
    context.close()
    print("PASS", case, width, flush=True)


def failures(browser):
    context = browser.new_context()
    context.route("**/*", serve)
    page = context.new_page()
    page.route("**/assets/ValuationPanel-*.js", lambda route: route.abort())
    page.goto(ORIGIN + "/cn?tab=valuation")
    expect(page.locator('[role="alert"] button').first).to_be_visible()
    page.locator('.deal-nav [aria-keyshortcuts="3"]').click()
    expect(page.locator(".review-check")).to_be_visible()
    page.goto(ORIGIN + "/review?lang=en")
    page.route("**/cases/*-Finance.pdf", lambda route: route.abort(), times=1)
    page.locator(".pf-try").click()
    expect(page.locator("p[role=alert]")).to_be_visible()
    expect(page.locator(".pf-files")).to_have_count(0)
    page.locator(".pf-try").click()
    expect(page.locator("article textarea")).to_be_visible(timeout=20000)
    context.close()
    print("PASS interrupted tool load and sample download recovery", flush=True)


if __name__ == "__main__":
    with sync_playwright() as playwright:
        chrome = playwright.chromium.launch(executable_path=os.getenv("CHROME_PATH"), headless=True)
        for chinese in (True, False):
            for size in (390, 1440):
                run_case(chrome, chinese, size)
        failures(chrome)
        chrome.close()
    assert not errors, errors
