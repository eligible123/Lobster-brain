import ctypes
import json
import os
import platform
import socket
import subprocess
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
import uuid
import webbrowser
from ctypes import wintypes
from pathlib import Path

SERVER_URL = os.environ.get("SERVER_URL", "http://127.0.0.1:18080").rstrip("/")
POLL_INTERVAL = float(os.environ.get("POLL_INTERVAL", "2"))
AGENT_ID = os.environ.get("AGENT_ID") or f"windows-agent-{socket.gethostname()}-{uuid.uuid4().hex[:6]}"
MACHINE_NAME = os.environ.get("MACHINE_NAME") or f"{socket.gethostname()} ({platform.platform()})"
TENCENT_DEMO_MODE = os.environ.get("TENCENT_DEMO_MODE", "0") == "1"

IS_WINDOWS = os.name == "nt"
if IS_WINDOWS:
    USER32 = ctypes.windll.user32
    SW_RESTORE = 9

    class RECT(ctypes.Structure):
        _fields_ = [("left", ctypes.c_long), ("top", ctypes.c_long), ("right", ctypes.c_long), ("bottom", ctypes.c_long)]


def request(method, path, payload=None, timeout=10):
    url = f"{SERVER_URL}{path}"
    data = None
    headers = {"Content-Type": "application/json; charset=utf-8"}
    if payload is not None:
        data = json.dumps(payload, ensure_ascii=False).encode("utf-8")
    req = urllib.request.Request(url, data=data, headers=headers, method=method)
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        body = resp.read().decode("utf-8")
        return json.loads(body) if body else {}


def report(task_id, status, current_step, detail=None, result=None, error_code=None, event="AGENT_REPORT"):
    payload = {
        "taskId": task_id,
        "status": status,
        "currentStep": current_step,
        "detail": detail or current_step,
        "result": result,
        "errorCode": error_code,
        "event": event,
        "agentId": AGENT_ID,
        "machineName": MACHINE_NAME,
    }
    return request("POST", "/task/report", payload)


def run_powershell_json(script):
    if not IS_WINDOWS:
        return []
    completed = subprocess.run(
        ["powershell", "-NoProfile", "-Command", script],
        capture_output=True,
        text=True,
        encoding="utf-8",
        errors="replace",
        timeout=8,
    )
    output = completed.stdout.strip()
    if not output:
        return []
    try:
        data = json.loads(output)
    except json.JSONDecodeError:
        return []
    if isinstance(data, dict):
        return [data]
    return data or []


def get_wemeet_processes():
    script = """
$OutputEncoding = [Console]::OutputEncoding = [System.Text.Encoding]::UTF8
Get-Process -Name wemeetapp -ErrorAction SilentlyContinue |
  Select-Object Id,Path,MainWindowHandle,MainWindowTitle |
  ConvertTo-Json -Compress
"""
    return run_powershell_json(script)


def find_tencent_meeting_exe():
    env_path = os.environ.get("TENCENT_MEETING_EXE")
    if env_path and Path(env_path).exists():
        return env_path

    for proc in get_wemeet_processes():
        path = proc.get("Path")
        if path and Path(path).exists():
            return path

    user_profile = Path(os.environ.get("USERPROFILE", ""))
    candidates = [
        Path("D:/Tencent/WeMeet/wemeetapp.exe"),
        Path("C:/Program Files/Tencent/WeMeet/wemeetapp.exe"),
        Path("C:/Program Files (x86)/Tencent/WeMeet/wemeetapp.exe"),
        user_profile / "AppData/Roaming/Tencent/WeMeet/wemeetapp.exe",
        user_profile / "AppData/Local/Tencent/WeMeet/wemeetapp.exe",
    ]
    for item in candidates:
        if item.exists():
            return str(item)
    return None


def get_window_text(hwnd):
    length = USER32.GetWindowTextLengthW(hwnd)
    buffer = ctypes.create_unicode_buffer(length + 1)
    USER32.GetWindowTextW(hwnd, buffer, length + 1)
    return buffer.value


def rect_from_hwnd(hwnd):
    rect = RECT()
    if not USER32.GetWindowRect(hwnd, ctypes.byref(rect)):
        return None
    width = rect.right - rect.left
    height = rect.bottom - rect.top
    if width <= 0 or height <= 0:
        return None
    return {"left": rect.left, "top": rect.top, "right": rect.right, "bottom": rect.bottom, "width": width, "height": height}


def get_tencent_windows():
    if not IS_WINDOWS:
        return []
    pids = {int(p.get("Id")) for p in get_wemeet_processes() if p.get("Id") is not None}
    windows = []

    def enum_proc(hwnd, _):
        try:
            pid = wintypes.DWORD()
            USER32.GetWindowThreadProcessId(hwnd, ctypes.byref(pid))
            title = get_window_text(hwnd)
            visible = bool(USER32.IsWindowVisible(hwnd))
            rect = rect_from_hwnd(hwnd)
            is_target_pid = int(pid.value) in pids
            is_target_title = any(token in title for token in ("腾讯会议", "加入会议", "Tencent Meeting", "VooV Meeting", "WeMeet"))
            if visible and rect and rect["width"] > 250 and rect["height"] > 220 and (is_target_pid or is_target_title):
                windows.append({"hwnd": hwnd, "pid": int(pid.value), "title": title, "rect": rect})
        except Exception:
            pass
        return True

    enum_type = ctypes.WINFUNCTYPE(wintypes.BOOL, wintypes.HWND, wintypes.LPARAM)
    USER32.EnumWindows(enum_type(enum_proc), 0)
    return windows


def pick_window(preferred_titles=None):
    preferred_titles = preferred_titles or []
    windows = get_tencent_windows()
    if not windows:
        return None
    for title in preferred_titles:
        for win in windows:
            if title in win["title"]:
                return win
    for win in windows:
        if win["title"] == "腾讯会议":
            return win
    return max(windows, key=lambda item: item["rect"]["width"] * item["rect"]["height"])


def activate_window(win):
    if not win:
        return None
    hwnd = int(win["hwnd"])
    USER32.ShowWindow(hwnd, SW_RESTORE)
    USER32.SetForegroundWindow(hwnd)
    time.sleep(0.6)
    refreshed = rect_from_hwnd(hwnd)
    if refreshed:
        win["rect"] = refreshed
    return win


def launch_tencent_meeting():
    existing = pick_window(["腾讯会议", "加入会议", "Tencent Meeting", "VooV Meeting"])
    if existing:
        activate_window(existing)
        return "running-window", existing.get("title") or "wemeetapp"

    exe = find_tencent_meeting_exe()
    if exe:
        subprocess.Popen([exe], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        deadline = time.time() + 10
        while time.time() < deadline:
            win = pick_window(["腾讯会议", "Tencent Meeting", "VooV Meeting"])
            if win:
                activate_window(win)
                return "exe", exe
            time.sleep(0.8)
        return "process", exe

    if IS_WINDOWS:
        try:
            os.startfile("wemeet://")
            time.sleep(3)
            win = pick_window(["腾讯会议", "Tencent Meeting", "VooV Meeting"])
            if win:
                activate_window(win)
            return "protocol", "wemeet://"
        except OSError:
            pass
    return None, None


def clipboard_paste(text):
    try:
        import pyperclip
        pyperclip.copy(str(text))
        import pyautogui
        pyautogui.hotkey("ctrl", "v")
        return True
    except Exception:
        return False


def click_ratio(win, x_ratio, y_ratio):
    import pyautogui
    rect = win["rect"]
    x = rect["left"] + int(rect["width"] * x_ratio)
    y = rect["top"] + int(rect["height"] * y_ratio)
    pyautogui.click(x, y)
    return x, y


def close_join_dialog_if_open():
    win = pick_window(["加入会议"])
    if not win or "加入会议" not in win.get("title", ""):
        return
    activate_window(win)
    click_ratio(win, 0.965, 0.02)
    time.sleep(0.5)


def try_uiautomation_join(meeting_id):
    try:
        import uiautomation as auto
    except ImportError:
        return False, "uiautomation 未安装"

    window = None
    for name in ("腾讯会议", "Tencent Meeting", "VooV Meeting"):
        candidate = auto.WindowControl(searchDepth=1, Name=name)
        if candidate.Exists(1, 0):
            window = candidate
            break
    if not window:
        return False, "未找到腾讯会议主窗口"

    window.SetActive()
    join_button = None
    for text in ("加入会议", "Join", "Join Meeting"):
        btn = window.ButtonControl(searchDepth=8, Name=text)
        if btn.Exists(1, 0):
            join_button = btn
            break
    if not join_button:
        return False, "未找到加入会议按钮"
    join_button.Click()
    time.sleep(1)

    edit = window.EditControl(searchDepth=10)
    if not edit.Exists(3, 0):
        return False, "未找到会议号输入框"
    edit.Click()
    edit.SendKeys("{Ctrl}a")
    edit.SendKeys(str(meeting_id))
    time.sleep(0.5)

    final_button = None
    for text in ("加入会议", "加入", "Join"):
        btn = window.ButtonControl(searchDepth=10, Name=text)
        if btn.Exists(1, 0):
            final_button = btn
            break
    if not final_button:
        return False, "未找到最终加入按钮"
    final_button.Click()
    return True, "已输入会议号并点击加入会议"


def try_pyautogui_join(meeting_id):
    try:
        import pyautogui
    except ImportError:
        return False, "pyautogui 未安装"

    close_join_dialog_if_open()
    main = pick_window(["腾讯会议", "Tencent Meeting", "VooV Meeting"])
    if not main:
        return False, "未找到腾讯会议主窗口"
    activate_window(main)
    click_ratio(main, 0.19, 0.34)
    time.sleep(1.2)

    dialog = pick_window(["加入会议"])
    if not dialog:
        dialog = pick_window(["腾讯会议"])
    if not dialog:
        return False, "未找到加入会议窗口"
    activate_window(dialog)

    click_ratio(dialog, 0.50, 0.145)
    pyautogui.hotkey("ctrl", "a")
    if not clipboard_paste(meeting_id):
        pyautogui.write(str(meeting_id), interval=0.02)
    time.sleep(0.5)
    click_ratio(dialog, 0.50, 0.93)
    return True, "已通过键鼠自动化输入会议号并点击加入会议"


def try_uiautomation_create_meeting():
    try:
        import uiautomation as auto
    except ImportError:
        return False, "uiautomation 未安装", None

    window = None
    for name in ("腾讯会议", "Tencent Meeting", "VooV Meeting"):
        candidate = auto.WindowControl(searchDepth=1, Name=name)
        if candidate.Exists(1, 0):
            window = candidate
            break
    if not window:
        return False, "未找到腾讯会议主窗口", None
    window.SetActive()
    quick_button = None
    for text in ("快速会议", "New Meeting", "Quick Meeting"):
        btn = window.ButtonControl(searchDepth=8, Name=text)
        if btn.Exists(1, 0):
            quick_button = btn
            break
    if not quick_button:
        return False, "未找到快速会议按钮", None
    quick_button.Click()
    time.sleep(3)
    return True, "已点击快速会议", f"demo-{int(time.time())}"


def try_pyautogui_create_meeting():
    try:
        import pyautogui  # noqa: F401
    except ImportError:
        return False, "pyautogui 未安装", None

    close_join_dialog_if_open()
    main = pick_window(["腾讯会议", "Tencent Meeting", "VooV Meeting"])
    if not main:
        return False, "未找到腾讯会议主窗口", None
    activate_window(main)
    click_ratio(main, 0.34, 0.34)
    time.sleep(3)
    return True, "已通过键鼠自动化点击快速会议", f"demo-{int(time.time())}"


def execute_search_movie(task):
    task_id = task["taskId"]
    params = task.get("params", {})
    keyword = params.get("keyword") or "热门电影"
    url = params.get("url") or f"https://search.bilibili.com/all?keyword={urllib.parse.quote(keyword)}"
    report(task_id, "RUNNING", "打开浏览器搜索页", f"准备打开搜索结果页 {url}", event="OPEN_BROWSER_SEARCH")
    opened = webbrowser.open(url, new=2)
    if not opened:
        report(task_id, "FAILED", "浏览器打开失败", "webbrowser.open 返回 False", error_code="BROWSER_OPEN_FAILED", event="BROWSER_OPEN_FAILED")
        return
    report(task_id, "SUCCESS", "已打开热门电影搜索结果", "热门电影搜索结果页已打开", result={"status": "success", "message": "已打开热门电影搜索结果", "url": url}, event="TASK_SUCCESS")


def execute_join_meeting(task):
    task_id = task["taskId"]
    meeting_id = str(task.get("params", {}).get("meetingId") or "")
    if TENCENT_DEMO_MODE:
        report(task_id, "RUNNING", "启动腾讯会议", "演示模式：模拟启动腾讯会议", event="START_TENCENT_MEETING")
        time.sleep(1)
        report(task_id, "RUNNING", "输入会议号", f"演示模式：输入会议号 {meeting_id}", event="INPUT_MEETING_ID")
        time.sleep(1)
        report(task_id, "SUCCESS", "已加入腾讯会议", "演示模式：加入会议完成", result={"status": "success", "meetingId": meeting_id, "message": "已加入腾讯会议", "demoMode": True}, event="TASK_SUCCESS")
        return

    report(task_id, "RUNNING", "启动或唤起腾讯会议", "检测运行中的 wemeetapp 并唤起主窗口", event="START_TENCENT_MEETING")
    launch_type, launch_target = launch_tencent_meeting()
    if not launch_type:
        report(task_id, "FAILED", "腾讯会议未启动", "未找到腾讯会议客户端、运行进程或 wemeet:// 协议", error_code="APP_NOT_FOUND", event="APP_NOT_FOUND")
        return

    report(task_id, "RUNNING", "定位加入会议入口", f"腾讯会议已就绪：{launch_type} {launch_target}", event="FIND_JOIN_BUTTON")
    ok, detail = try_uiautomation_join(meeting_id)
    if not ok:
        report(task_id, "RUNNING", "控件定位失败，切换键鼠兜底", detail, event="UIA_FALLBACK")
        ok, detail = try_pyautogui_join(meeting_id)
    if not ok:
        report(task_id, "FAILED", "UI元素定位失败", detail, error_code="ELEMENT_NOT_FOUND", event="ELEMENT_NOT_FOUND")
        return

    report(task_id, "SUCCESS", "已提交加入腾讯会议", detail, result={"status": "success", "meetingId": meeting_id, "message": "已提交加入腾讯会议"}, event="TASK_SUCCESS")


def execute_create_meeting(task):
    task_id = task["taskId"]
    if TENCENT_DEMO_MODE:
        meeting_id = str(int(time.time()))[-8:]
        report(task_id, "RUNNING", "启动腾讯会议", "演示模式：模拟启动腾讯会议", event="START_TENCENT_MEETING")
        time.sleep(1)
        report(task_id, "RUNNING", "点击快速会议", "演示模式：点击快速会议", event="CLICK_QUICK_MEETING")
        time.sleep(1)
        report(task_id, "SUCCESS", "已创建腾讯会议", "演示模式：创建会议完成", result={"meetingId": meeting_id, "status": "success", "demoMode": True}, event="TASK_SUCCESS")
        return

    report(task_id, "RUNNING", "启动或唤起腾讯会议", "检测运行中的 wemeetapp 并唤起主窗口", event="START_TENCENT_MEETING")
    launch_type, launch_target = launch_tencent_meeting()
    if not launch_type:
        report(task_id, "FAILED", "腾讯会议未启动", "未找到腾讯会议客户端、运行进程或 wemeet:// 协议", error_code="APP_NOT_FOUND", event="APP_NOT_FOUND")
        return

    report(task_id, "RUNNING", "点击快速会议", f"腾讯会议已就绪：{launch_type} {launch_target}", event="CLICK_QUICK_MEETING")
    ok, detail, meeting_id = try_uiautomation_create_meeting()
    if not ok:
        report(task_id, "RUNNING", "控件定位失败，切换键鼠兜底", detail, event="UIA_FALLBACK")
        ok, detail, meeting_id = try_pyautogui_create_meeting()
    if not ok:
        report(task_id, "FAILED", "UI元素定位失败", detail, error_code="ELEMENT_NOT_FOUND", event="ELEMENT_NOT_FOUND")
        return

    report(task_id, "SUCCESS", "已创建腾讯会议", detail, result={"meetingId": meeting_id, "status": "success"}, event="TASK_SUCCESS")


def execute_task(task):
    task_type = task.get("taskType")
    if task_type == "SEARCH_MOVIE":
        execute_search_movie(task)
    elif task_type == "JOIN_MEETING":
        execute_join_meeting(task)
    elif task_type == "CREATE_MEETING":
        execute_create_meeting(task)
    else:
        report(task["taskId"], "FAILED", "未知任务类型", f"Agent 不支持 {task_type}", error_code="UNSUPPORTED_TASK_TYPE", event="UNSUPPORTED_TASK_TYPE")


def main():
    print(f"Agent started. id={AGENT_ID} server={SERVER_URL} demoTencent={TENCENT_DEMO_MODE}", flush=True)
    failures = 0
    while True:
        try:
            query = urllib.parse.urlencode({"agentId": AGENT_ID, "machineName": MACHINE_NAME})
            data = request("GET", f"/task/pull?{query}", timeout=10)
            failures = 0
            task = data.get("task")
            if task:
                print(f"Pulled task {task['taskId']} {task['taskType']}", flush=True)
                execute_task(task)
            else:
                time.sleep(POLL_INTERVAL)
        except (urllib.error.URLError, TimeoutError) as error:
            failures += 1
            print(f"Backend unavailable ({failures}): {error}", flush=True)
            time.sleep(min(10, POLL_INTERVAL * failures))
        except KeyboardInterrupt:
            print("Agent stopped.", flush=True)
            sys.exit(0)
        except Exception as error:
            print(f"Agent error: {error}", flush=True)
            time.sleep(POLL_INTERVAL)


if __name__ == "__main__":
    main()
