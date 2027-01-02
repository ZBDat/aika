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
    page.get_by_title("展开目录").click()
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


def test_graph_lights_and_local_exploration(reader):
    page = reader
    page.once("dialog", lambda dialog: dialog.accept())
    page.locator(".example").click()
    page.locator(".wiki").first.wait_for()
    page.evaluate("""() => {
        window.graph = () => document.querySelector(".graph-canvas")._cyreg.cy
        window.positions = () => Object.fromEntries(
            graph().nodes().map(n => [n.id(), {...n.position()}]))
    }""")
    page.wait_for_function("graph().nodes().length === 9 && !graph().animated()")
    page.get_by_title("收藏笔记").click()
    page.get_by_title("返回星图").click()
    page.mouse.move(5, 120)
    page.get_by_title("适应画布").click()
    page.mouse.move(5, 120)
    page.locator(".halo").first.wait_for()
    assert page.locator(".sidebar").is_hidden()
    assert page.locator(".halo").count() == 2
    assert page.locator(".halo").first.evaluate("el => getComputedStyle(el).animationName") == "none"
    page.emulate_media(reduced_motion="no-preference")
    page.wait_for_function("""getComputedStyle(document.querySelector('.halo')).animationName
        === 'halo-breath'""")
    start = page.evaluate("positions()")
    x, y, path = page.evaluate("""() => {
        const g=graph(), n=g.nodes('.gold').first(), p=n.renderedPosition()
        const box=g.container().getBoundingClientRect()
        return [box.x+p.x,box.y+p.y,n.id()]
    }""")
    page.mouse.move(x, y)
    focus = page.locator(".halo.steady")
    playwright.expect(focus).to_have_attribute("data-id", path)
    assert focus.evaluate("el => getComputedStyle(el).animationName") == "none"
    page.mouse.click(x, y)
    page.mouse.move(5, 120)
    playwright.expect(focus).to_have_attribute("data-id", path)
    page.locator(".node-actions").get_by_text("探索").click()
    page.wait_for_function("graph().nodes().length < 9 && graph().nodes().length > 0")
    playwright.expect(focus).to_have_attribute("data-id", path)
    page.get_by_title("返回全图").click()
    page.wait_for_function("graph().nodes().length === 9")
    assert page.evaluate("positions()") == start
    page.mouse.click(x, y)
    page.locator(".node-actions").get_by_text("阅读").click()
    page.locator(".wiki").first.wait_for()
    playwright.expect(page.locator(".graph")).to_have_class("graph still")
    page.get_by_title("返回星图").click()
    page.get_by_title("暂停动效").click()
    playwright.expect(page.locator(".graph")).to_have_class("graph still")
    assert page.evaluate("positions()") == start


def test_hollow_nodes_and_mobile_controls(reader):
    page = reader
    base = page.url.rstrip("/")
    notes = {
        "root": "type: moc\nstatus: complete",
        "paper": "type: source",
        "connection": "type: concept\ntopic: [数学, 投资]",
        "next": "type: future\nstatus: future",
    }
    for name, metadata in notes.items():
        links = "[[paper]] [[connection]] [[next]] [[unknown]]" if name == "root" else ""
        result = page.request.put(
            f"{base}/api/notes/{name}.md",
            data={"content": f"---\ntitle: {name}\n{metadata}\n---\n{links}\n"},
        )
        assert result.ok
    page.set_viewport_size({"width": 360, "height": 740})
    page.reload()
    page.locator(".graph-canvas").wait_for()
    page.evaluate("window.graph = () => document.querySelector('.graph-canvas')._cyreg.cy")
    page.wait_for_function("document.querySelector('.graph-canvas')._cyreg?.cy?.nodes().length === 3")
    assert sorted(page.evaluate("graph().nodes('.hollow').map(n => n.data('label'))")) == [
        "connection", "paper"
    ]
    page.get_by_title("显示未来节点和待补链接").click()
    page.wait_for_function("graph().nodes('.hollow').length === 4")
    assert page.evaluate("graph().nodes().every(n => n.style('shape') === 'ellipse')")
    page.get_by_title("适应画布").click()
    assert page.evaluate("parseFloat(graph().nodes('.gold').first().renderedStyle('font-size'))") >= 11
    bar = page.locator(".wander").bounding_box()
    assert bar["x"] + bar["width"] <= page.locator(".zoom").bounding_box()["x"]
