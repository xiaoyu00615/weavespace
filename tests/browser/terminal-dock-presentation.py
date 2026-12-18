"""Actual bundled Shell, demo workbench, no Host or fake terminal output."""
import os
import sys
from playwright.sync_api import expect, sync_playwright

url = sys.argv[1]
with sync_playwright() as pw:
    browser = pw.chromium.launch(executable_path=os.getenv("WS_TEST_CHROMIUM"))
    page = browser.new_page(viewport={"width": 1280, "height": 780})
    failures, terminal_requests = [], []
    page.on("pageerror", lambda e: failures.append(str(e)))
    page.on("request", lambda req: terminal_requests.append(req.url)
            if "/api/" in req.url and "terminal" in req.url else None)
    page.goto(url)
    tab = page.get_by_role("tab", name="终端", exact=True)
    dock = page.get_by_role("region", name="终端面板")
    toggle = page.locator('[data-plugin="weavespace.terminal"]')

    def show_plugins():
        page.locator("#workbench-nav-plugins").click()
        expect(page.locator('[data-plugin-select="weavespace.terminal"]')).to_be_visible()
        page.locator('[data-plugin-select="weavespace.terminal"]').click()
        expect(toggle).to_be_visible()

    def expand():
        closed = page.get_by_role("button", name="展开底部面板", exact=True)
        if closed.is_visible():
            closed.click()

    expand()
    expect(page.get_by_role("tab", name="工作区状态", exact=True)).to_be_visible()
    expect(tab).to_have_count(0)
    show_plugins()
    expect(toggle).to_have_attribute("data-active", "false")
    toggle.click()
    expect(toggle).to_have_attribute("data-active", "true")
    expect(dock).to_have_count(0)
    page.get_by_role("button", name="返回项目", exact=True).click()
    expand()
    tab.click()
    expect(dock).to_have_attribute("data-terminal-state", "not-connected")
    expect(dock.get_by_role("combobox", name="Shell 类型")).to_be_disabled()
    expect(dock.get_by_role("button", name="新建终端会话")).to_be_disabled()
    expect(dock.get_by_text("不能运行命令", exact=False)).to_be_visible()
    expect(dock.get_by_role("textbox")).to_have_count(0)

    separator = page.get_by_role("separator", name="调整底部面板高度")
    before = int(separator.get_attribute("aria-valuenow"))
    separator.press("ArrowUp")
    expect(separator).to_have_attribute("aria-valuenow", str(before + 10))
    page.get_by_role("button", name="收起底部面板", exact=True).click()
    expect(dock).to_have_count(0)
    expand()
    expect(dock).to_be_visible()
    page.reload()
    expand()
    expect(tab).to_have_attribute("aria-selected", "true")
    expect(dock).to_be_visible()

    show_plugins()
    toggle.click()
    expect(toggle).to_have_attribute("data-active", "false")
    page.get_by_role("button", name="返回项目", exact=True).click()
    expand()
    expect(tab).to_have_count(0)
    expect(page.get_by_role("tab", name="工作区状态", exact=True)).to_be_visible()
    assert not failures, failures
    assert not terminal_requests, terminal_requests
    browser.close()
print("PASS: actual Dock default-off / opt-in / unavailable controls / Dock resize and collapse / reload / deactivation / no Terminal requests")
