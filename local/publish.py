"""Publishing = commit every saved change in the project and push it to GitHub.
GitHub Actions then builds data/catalog.json and deploys the public site."""

from __future__ import annotations

import re
import subprocess
import threading
from pathlib import Path
from typing import Any

from .store import ROOT, event_files

LOCK = threading.Lock()


class PublishError(RuntimeError):
    """Publish failure; the message is shown to the user."""


def git(arguments: list[str], root: Path, timeout: int = 60) -> subprocess.CompletedProcess[str]:
    try:
        return subprocess.run(
            ["git", *arguments], cwd=root, capture_output=True, text=True,
            encoding="utf-8", errors="replace", timeout=timeout, check=False,
        )
    except FileNotFoundError as error:
        raise PublishError("Gitが見つかりません。Gitをインストールしてください。") from error
    except subprocess.TimeoutExpired as error:
        raise PublishError(f"git {arguments[0]} が時間内に終わりませんでした。") from error


def message(result: subprocess.CompletedProcess[str]) -> str:
    lines = (result.stderr or result.stdout or "").strip().splitlines()
    return lines[-1][:300] if lines else f"exit code {result.returncode}"


def status(root: Path = ROOT) -> dict[str, Any]:
    """What the admin page shows next to the publish button."""
    inside = git(["rev-parse", "--show-toplevel"], root)
    if inside.returncode != 0 or Path(inside.stdout.strip()).resolve() != root.resolve():
        return {"ready": False, "problem": "このフォルダはGitHubのリポジトリと結びついていません。"}
    if git(["remote", "get-url", "origin"], root).returncode != 0:
        return {"ready": False, "problem": "GitHubのリポジトリ（origin）が設定されていません。"}
    name = git(["config", "user.name"], root).stdout.strip()
    email = git(["config", "user.email"], root).stdout.strip()
    if not name or not email:
        return {"ready": False, "problem": "Gitのuser.nameとuser.emailが設定されていません。"}
    branch = git(["branch", "--show-current"], root).stdout.strip()
    lines = git(["status", "--porcelain", "--branch"], root).stdout.splitlines()
    ahead = re.search(r"ahead (\d+)", lines[0]) if lines and lines[0].startswith("## ") else None
    return {
        "ready": bool(branch),
        "problem": "" if branch else "現在のブランチを取得できません。",
        "branch": branch,
        "changedFiles": len([line for line in lines if not line.startswith("## ")]),
        "unpushedCommits": int(ahead.group(1)) if ahead else 0,
    }


def publish(root: Path = ROOT) -> dict[str, Any]:
    current = status(root)
    if not current["ready"]:
        raise PublishError(current["problem"])
    with LOCK:
        if git(["add", "--all"], root).returncode != 0:
            raise PublishError("変更をGitに追加できませんでした。")
        committed = git(["diff", "--cached", "--quiet"], root).returncode == 1
        if committed:
            result = git(["commit", "-m", f"Update setlist data ({len(event_files(root))} events)"], root)
            if result.returncode != 0:
                raise PublishError(f"commitに失敗しました: {message(result)}")
        has_upstream = git(["rev-parse", "--abbrev-ref", "@{u}"], root).returncode == 0
        if has_upstream:
            fetched = git(["fetch", "origin"], root, timeout=180)
            if fetched.returncode != 0:
                raise PublishError(f"GitHubの最新状態を取得できませんでした（commitは手元に残っています）: {message(fetched)}")
            rebased = git(["rebase", "@{u}"], root, timeout=180)
            if rebased.returncode != 0:
                git(["rebase", "--abort"], root)
                raise PublishError(f"GitHub側の変更と自動でまとめられませんでした（commitは手元に残っています）: {message(rebased)}")
        pushed = git(["push"] if has_upstream else ["push", "--set-upstream", "origin", current["branch"]], root, timeout=180)
        if pushed.returncode != 0:
            raise PublishError(f"pushに失敗しました。もう一度「GitHubに公開」を押すと再試行します: {message(pushed)}")
        revision = git(["rev-parse", "--short", "HEAD"], root).stdout.strip()
    return {"committed": committed, "revision": revision}
