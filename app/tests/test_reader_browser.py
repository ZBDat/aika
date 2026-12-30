"""Optional end-to-end checks against an isolated vault and the built web app."""
import os
import socket
import threading
import time
from pathlib import Path

import pytest
import uvicorn

from aikg.main import create_app

playwright = pytest.importorskip("playwright.sync_api")


@pytest.fixture
def reader(settings):
    dist = Path(__file__).resolve().parents[2] / "web" / "dist"
    settings.web_dist = Path(os.environ.get("TEST_WEB_DIST", dist))
    if not (settings.web_dist / "index.html").is_file():
        pytest.skip("Build web/dist before running browser tests")
    settings.llm_enabled = False
    settings.admin_password_hash = ""
    server = uvicorn.Server(uvicorn.Config(create_app(settings), log_level="error"))
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        thread = threading.Thread(target=server.run, kwargs={"sockets": [sock]}, daemon=True)
        thread.start()
        try:
            deadline = time.monotonic() + 10
            while not server.started:
                assert thread.is_alive() and time.monotonic() < deadline
                time.sleep(0.05)
            with playwright.sync_playwright() as pw:
                browser = pw.chromium.launch(executable_path=os.getenv("CHROMIUM_PATH"))
                page = browser.new_page(reduced_motion="reduce")
                errors = []
                page.on("pageerror", lambda error: errors.append(str(error)))
                page.set_default_timeout(10000)
                page.goto(f"http://127.0.0.1:{sock.getsockname()[1]}/")
                page.locator('input[type="password"]').fill(settings.admin_password)
                page.locator('button[type="submit"]').click()
                page.locator(".example").wait_for()
                yield page
                browser.close()
                assert not errors
        finally:
            server.should_exit = True
            thread.join(timeout=5)


def test_follow_and_return(reader):
    page = reader
    page.once("dialog", lambda dialog: dialog.accept())
    page.locator(".example").click()
    page.locator(".wiki").first.click()
    playwright.expect(page.locator(".page h2").first).to_have_text("反太阳点")
    page.get_by_text("寻径", exact=True).click()
    page.locator(".row").filter(has_text="色散").click()
    playwright.expect(page.locator(".route")).to_contain_text("一滴水里的旅程")
    page.locator(".waypoint").click()
    page.get_by_title("结束寻径").click()
    page.get_by_title("返回星图").click()
    page.get_by_title("最近读过的笔记还有哪些分支？").click()
    playwright.expect(page.locator(".continuations")).to_contain_text("看不见的圆锥")
    page.locator(".resume").click()
    playwright.expect(page.locator(".page h2").first).to_contain_text("同一道彩虹")
    page.locator(".row").filter(has_text="为什么彩虹").click()
    page.locator(".wiki").filter(has_text="完整的圆虹").click()
    playwright.expect(page.locator("div.future")).to_contain_text("如果站得足够高")


def test_stable_node_positions(reader):
    page = reader
    page.once("dialog", lambda dialog: dialog.accept())
    page.locator(".example").click()
    page.locator(".wiki").first.wait_for()
    # Cytoscape renders to canvas. Read the model coordinates, independent of
    # viewport changes and without adding an extra production debugging API.
    page.evaluate("""() => {
        window.graph = () => document.querySelector(".graph-canvas")._cyreg.cy
        window.coords = () => Object.fromEntries(
            graph().nodes().map(n => [n.id(), {...n.position()}]))
    }""")
    page.wait_for_function("""() => {
        const g = graph(), n = g.nodes(".focused").first()
        if (g.nodes().length !== 9 || !n.length || g.animated()) return false
        const p = n.renderedPosition()
        return Math.hypot(p.x-g.width()/2, p.y-g.height()/2) < 1
    }""")
    origin = page.evaluate("coords()")
    x, y = page.evaluate("""() => {
        const g = graph(), box = g.container().getBoundingClientRect()
        return [box.x+g.width()/2, box.y+g.height()/2]
    }""")
    for _ in range(12):
        page.mouse.click(x, y)
    assert page.evaluate("coords()") == origin
    playwright.expect(page.locator(".page h2").first).to_contain_text("同一道彩虹")


def test_mobile_outline_and_focus(reader):
    page = reader
    text = "# 观察\n\n" + "\n\n".join(
        f"## 小节 {i}\n\n" + "沿着光路，看看下一滴雨里的景象。" * 45
        for i in range(8)
    )
    base = page.url.rstrip("/")
    result = page.request.put(f"{base}/api/notes/long.md", data={"content": text})
    assert result.ok
    page.reload()
    page.locator(".row").filter(has_text="观察").click()
    page.set_viewport_size({"width": 320, "height": 680})
    page.get_by_title("文章目录").click()
    page.locator(".sections").get_by_text("小节 4", exact=True).click()
    page.get_by_title("专注阅读").click()
    pane = page.locator(".note-pane")
    page.get_by_title("退出专注").wait_for()
    size = pane.evaluate("e => [e.scrollWidth, e.clientWidth, e.clientHeight, innerHeight]")
    assert size[0] == size[1] and size[2] == size[3], size
    heading = page.locator(".body h2").nth(4)
    assert 40 < heading.bounding_box()["y"] < 160
    page.get_by_title("更多操作").click()
    playwright.expect(page.locator(".tools")).to_be_in_viewport()
    page.get_by_title("更多操作").click()
    playwright.expect(heading).to_be_in_viewport()
