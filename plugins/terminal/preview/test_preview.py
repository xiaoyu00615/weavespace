import os
from pathlib import Path
from playwright.sync_api import sync_playwright, expect
import sys
url = sys.argv[1] if len(sys.argv) > 1 else Path(__file__).with_name("index.html").as_uri()
with sync_playwright() as p:
    browser = p.chromium.launch(executable_path=os.environ.get("WS_PREVIEW_CHROMIUM"))
    page = browser.new_page(viewport={"width":1280,"height":760})
    errors, requests = [], []
    page.on("pageerror", lambda e: errors.append(str(e)))
    page.on("request", lambda r: requests.append(r.url))
    page.goto(url)
    expect(page.get_by_role("button",name="PowerShell 1")).to_have_attribute("aria-pressed", "true")
    expect(page.get_by_role("log")).to_contain_text("README.md")
    if len(sys.argv)>2: page.screenshot(path=sys.argv[2])
    page.get_by_role("combobox",name="新建会话类型").select_option("CMD")
    page.get_by_role("button",name="新建模拟会话").click()
    expect(page.get_by_role("button",name="CMD 3")).to_have_attribute("aria-pressed", "true")
    input_ = page.get_by_role("textbox",name="模拟输入")
    input_.fill("whoami")
    input_.press("Enter")
    expect(page.get_by_role("log")).to_contain_text("demo-user（模拟）")
    input_.fill("draft")
    page.get_by_role("button",name="PowerShell 1").click()
    expect(page.get_by_role("log")).not_to_contain_text("demo-user（模拟）")
    page.get_by_role("button",name="CMD 3").click()
    expect(input_).to_have_value("draft")
    input_.fill("<img src=https://example.invalid/bad>")
    input_.press("Enter")
    expect(page.get_by_role("log")).to_contain_text("预览不运行这条输入")
    assert page.get_by_role("log").locator("img").count() == 0
    page.get_by_role("button",name="终端", exact=True).click()
    expect(input_).to_be_hidden()
    page.get_by_role("button",name="终端", exact=True).click()
    expect(page.get_by_role("log")).to_contain_text("demo-user")
    separator = page.get_by_role("separator")
    before = int(separator.get_attribute("aria-valuenow"))
    separator.press("ArrowUp")
    assert int(separator.get_attribute("aria-valuenow")) == before + 20
    bounds = separator.bounding_box()
    page.mouse.move(bounds["x"]+bounds["width"]/2,bounds["y"]+4)
    page.mouse.down(); page.mouse.move(bounds["x"]+bounds["width"]/2,bounds["y"]-35,steps=4); page.mouse.up()
    assert int(separator.get_attribute("aria-valuenow")) > before + 20
    page.get_by_role("button",name="结束当前模拟会话").click()
    expect(page.get_by_role("button",name="CMD 3")).to_have_count(0)
    page.get_by_role("button",name="结束当前模拟会话").click()
    page.get_by_role("button",name="结束当前模拟会话").click()
    expect(page.locator("#empty")).to_be_visible()
    page.get_by_role("button",name="新建模拟会话").click()
    expect(input_).to_be_visible()
    page.set_viewport_size({"width":390,"height":680})
    assert page.evaluate("document.documentElement.scrollWidth") == 390
    expect(page.get_by_role("button",name="新建模拟会话")).to_be_visible()
    assert not errors, errors
    assert not any(r.startswith("https://") for r in requests), requests
    browser.close()
print("PASS: profiles, isolated drafts/output, inert input, collapse/restore, keyboard/pointer resize, close/empty/reopen, 390px, no external requests")
